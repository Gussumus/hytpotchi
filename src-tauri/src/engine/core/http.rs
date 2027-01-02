//! HTTP-клиент: ретраи, зеркала, проверка хешей и размера, докачка, атомарная запись файлов.
//!
//! Как качается файл (см. также `mirror.rs`, `hedge.rs`, `pace.rs`):
//! - адреса: оригинал + зеркала (зеркала — только если известен хеш файла);
//! - порядок: по «табло здоровья» источников — недавно зависавший уходит в конец;
//! - «тишина» в потоке дольше [`STALL_TIMEOUT`] = зависшее соединение: обрываем и
//!   идём дальше, а не ждём минуту;
//! - мелкие файлы (ресурсы, библиотеки): если первый источник не успел за пару секунд,
//!   параллельно спрашиваем запасной, берём того, кто успел первым и прошёл проверку;
//! - крупные (Java, client.jar, моды): докачка с места обрыва (`Range`), каждая
//!   следующая попытка — у следующего источника и на свежем соединении;
//! - итоги по источникам пишутся в лог (`pace::Span`).

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use futures::StreamExt;
use futures::stream::FuturesUnordered;
use reqwest::{Client, ClientBuilder, Response, StatusCode};
use serde::de::DeserializeOwned;
use sha1::Digest as _;
use tokio::io::AsyncWriteExt;

use super::hedge::{self, Failure};
use super::mirror::{self, Source};
use super::pace::{self, FIRST_BYTE_TIMEOUT, STALL_TIMEOUT};

/// Ожидаемые параметры файла (хеши — hex в нижнем регистре)
#[derive(Debug, Clone, Default)]
pub struct VerifiedDownload {
    pub sha1: Option<String>,
    pub sha256: Option<String>,
    pub sha512: Option<String>,
    pub size: Option<u64>,
}

impl VerifiedDownload {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn with_sha1(mut self, hash: impl Into<String>) -> Self {
        self.sha1 = Some(hash.into().to_lowercase());
        self
    }
    pub fn with_sha256(mut self, hash: impl Into<String>) -> Self {
        self.sha256 = Some(hash.into().to_lowercase());
        self
    }
    pub fn with_sha512(mut self, hash: impl Into<String>) -> Self {
        self.sha512 = Some(hash.into().to_lowercase());
        self
    }
    pub fn with_size(mut self, size: u64) -> Self {
        self.size = Some(size);
        self
    }
    pub fn sha1_opt(mut self, hash: Option<&str>) -> Self {
        self.sha1 = hash.map(str::to_lowercase);
        self
    }
    pub fn size_opt(mut self, size: Option<u64>) -> Self {
        self.size = size;
        self
    }
    /// Есть чем проверить содержимое — только тогда можно брать файл с зеркала
    pub fn has_hash(&self) -> bool {
        self.sha1.is_some() || self.sha256.is_some() || self.sha512.is_some()
    }

    /// Проверить готовые байты
    pub fn check(&self, data: &[u8]) -> Result<()> {
        let mut h = Hashers::new(self);
        h.update(data);
        h.verify(self, data.len() as u64)
    }
}

/// Колбэк прогресса скачивания: (скачано байт, всего байт)
pub type ByteProgress<'a> = &'a (dyn Fn(u64, Option<u64>) + Send + Sync);

/// Файлы не больше этого размера качаются в память с «гонкой» источников
const SMALL_FILE: u64 = 4 * 1024 * 1024;
/// Сколько всего попыток у крупного файла (по кругу по источникам)
const BIG_ATTEMPTS: usize = 6;
/// Крупные файлы — отдельной строкой в логе
const LOG_BIG_FILE: u64 = 2 * 1024 * 1024;

/// Почему не удалось — чтобы решить, повторять ли и как наказать источник
#[derive(Debug, thiserror::Error)]
pub enum NetFault {
    #[error("нет данных {0} с — соединение зависло")]
    Stall(u64),
    #[error("{0}")]
    Corrupt(String),
}

#[derive(Default)]
pub struct LaunchTransfer {
    bytes: std::sync::atomic::AtomicU64,
    // 0 preparing, 1 cancelled, 2 committed to spawning the JVM
    phase: std::sync::atomic::AtomicU8,
}

impl LaunchTransfer {
    pub fn bytes(&self) -> u64 { self.bytes.load(std::sync::atomic::Ordering::Relaxed) }
    fn received(&self, n: usize) { self.bytes.fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed); }
    fn transition(&self, next: u8) -> bool {
        use std::sync::atomic::Ordering::SeqCst;
        self.phase.compare_exchange(0, next, SeqCst, SeqCst).is_ok()
    }
    pub fn cancel(&self) -> bool { self.transition(1) }
    pub fn commit(&self) -> bool { self.transition(2) }
    pub fn cancelled(&self) -> bool { self.phase.load(std::sync::atomic::Ordering::SeqCst) == 1 }
}

#[test]
fn launch_cancel_and_spawn_are_mutually_exclusive() {
    let a = LaunchTransfer::default();
    let b = LaunchTransfer::default();
    a.received(123);
    assert_eq!((a.bytes(), b.bytes()), (123, 0));
    assert!(a.cancel() && !a.commit());
    assert!(b.commit() && !b.cancel());
}

#[derive(Clone)]
pub struct HttpClient {
    pub launch: Option<std::sync::Arc<LaunchTransfer>>,
    pub client: Client,
    /// Без пула соединений: каждый запрос — новое соединение (HTTP/1.1).
    /// Для сервера Hytpotchi на Cloudflare: у части провайдеров без VPN повторно
    /// используемое keep-alive соединение к Cloudflare через пару запросов «замерзает»
    /// (тайм-аут 20 с, потом обрыв), а свежие соединения проходят.
    /// Загрузки тоже переходят на него для источника, который недавно зависал.
    pub oneshot: Client,
    /// Отдельный свежий клиент для SiteLink: первый запрос может ждать пробуждения VPS-кольца
    /// по минутному крону, поэтому чтение ответа допускает до 100 секунд.
    pub long: Client,
    /// Системный прокси (если есть) — его можно временно обойти после сбоя
    proxy: Option<super::proxy::Liveness>,
}

/// На сколько обходить прокси после неудачного запроса через него
const PROXY_PAUSE: Duration = Duration::from_secs(60);

impl HttpClient {
    pub fn new() -> Result<Self> {
        let mut proxy = None;
        let mut route: Option<(super::proxy::Liveness, reqwest::Url)> = None;
        // Системный прокси (VPN-программы) — только пока он принимает соединения, иначе напрямую.
        // Явный .proxy() отключает встроенный автоподхват прокси reqwest, так что решаем сами.
        if let Some(cfg) = super::proxy::detect() {
            let live = super::proxy::Liveness::new(cfg);
            log::info!("Найден прокси {} — используется, пока отвечает", live.url());
            proxy = Some(live.clone());
            let target = reqwest::Url::parse(live.url()).context("Некорректный адрес прокси")?;
            route = Some((live, target));
        }
        if mirror::mirrors_disabled() {
            log::info!("Зеркала загрузок выключены (HYTPOTCHI_NO_MIRRORS)");
        }
        let make = |pooled: bool, read_timeout: Duration| -> Result<Client> {
            let mut builder = ClientBuilder::new();
            builder = match route.clone() {
                Some((live, target)) => builder.proxy(reqwest::Proxy::custom(move |url| {
                    // Свой компьютер — всегда напрямую
                    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
                    (!local && live.alive()).then(|| target.clone())
                })),
                None => builder.no_proxy(),
            };
            builder = if pooled {
                builder.pool_max_idle_per_host(32)
            } else {
                builder.pool_max_idle_per_host(0).http1_only()
            };
            builder
                .connect_timeout(Duration::from_secs(10))
                // Страховка на случай, если запрос идёт мимо наших сторожей «тишины»
                .read_timeout(read_timeout)
                .user_agent(concat!(
                    "Hytpotchi/",
                    env!("CARGO_PKG_VERSION"),
                    " (github.com/hytpotchi/launcher)"
                ))
                .build()
                .context("Не удалось создать HTTP-клиент")
        };
        Ok(Self {
            launch: None,
            client: make(true, Duration::from_secs(30))?,
            oneshot: make(false, Duration::from_secs(30))?,
            long: make(false, Duration::from_secs(100))?,
            proxy,
        })
    }

    /// Запрос не прошёл (обрыв, тайм-аут, застрявший ответ). Если шли через прокси —
    /// на минуту обходим его: следующий повтор пойдёт напрямую.
    pub fn network_failed(&self) {
        if let Some(p) = &self.proxy {
            p.suspend(PROXY_PAUSE);
        }
    }

    /// Клиент для источника: недавно зависал — свежие соединения
    fn client_for(&self, source: &str, retry: bool) -> &Client {
        if retry || hedge::board().prefers_fresh_connections(source, Instant::now()) {
            &self.oneshot
        } else {
            &self.client
        }
    }

    /// GET с проверкой статуса
    pub async fn get(&self, url: &str) -> Result<Response> {
        let response = self
            .client
            .get(url)
            .send()
            .await
            .with_context(|| format!("Нет ответа от {}", host_of(url)))?;
        Ok(response.error_for_status()?)
    }

    pub async fn get_with_headers(&self, url: &str, headers: &[(&str, &str)]) -> Result<Response> {
        let mut request = self.client.get(url);
        for (k, v) in headers {
            request = request.header(*k, *v);
        }
        let response = request
            .send()
            .await
            .with_context(|| format!("Нет ответа от {}", host_of(url)))?;
        Ok(response.error_for_status()?)
    }

    /// GET + JSON с ретраями. Тело читается со сторожем «тишины»; повторы — на свежем
    /// соединении (зависшее keep-alive соединение повторно не используем).
    pub async fn get_json<T: DeserializeOwned>(&self, url: &str) -> Result<T> {
        let source = mirror::origin_name(url);
        let mut last_err = None;
        for attempt in 0..3u64 {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(300 * attempt)).await;
            }
            let client = self.client_for(source, attempt > 0);
            let started = Instant::now();
            match fetch_body(client, url, 0, None).await {
                Ok(body) => match serde_json::from_slice::<T>(&body.data) {
                    Ok(v) => {
                        hedge::board().record_ok(source, Instant::now());
                        if started.elapsed() > Duration::from_secs(5) {
                            log::info!(
                                "Запрос {} занял {:.1} с ({})",
                                short(url),
                                started.elapsed().as_secs_f64(),
                                pace::mb(body.data.len() as u64)
                            );
                        }
                        return Ok(v);
                    }
                    Err(e) => {
                        last_err = Some(anyhow::Error::from(e).context("Некорректный ответ"));
                    }
                },
                Err(e) => {
                    // 4xx повторять бессмысленно
                    if is_client_error(&e) {
                        return Err(e).with_context(|| format!("Не удалось загрузить {url}"));
                    }
                    let kind = classify(&e);
                    log::warn!("Запрос {} (попытка {}): {e:#}", short(url), attempt + 1);
                    hedge::board().record_failure(source, kind, Instant::now());
                    self.network_failed();
                    last_err = Some(e);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Запрос не удался")))
            .with_context(|| format!("Не удалось загрузить {url}"))
    }

    /// Скачать файл с проверкой (зеркала, повторы, запись через `.part`)
    pub async fn download_verified(
        &self,
        url: &str,
        dest: &Path,
        expected: VerifiedDownload,
    ) -> Result<()> {
        self.download_from(&[url.to_string()], dest, &expected, None).await
    }

    /// Файл, у которого несколько ссылок (как у файлов .mrpack): пробуем все
    pub async fn download_any(
        &self,
        urls: &[String],
        dest: &Path,
        expected: VerifiedDownload,
    ) -> Result<()> {
        self.download_from(urls, dest, &expected, None).await
    }

    pub async fn download_with_progress(
        &self,
        url: &str,
        dest: &Path,
        expected: &VerifiedDownload,
        progress: Option<ByteProgress<'_>>,
    ) -> Result<()> {
        self.download_from(&[url.to_string()], dest, expected, progress).await
    }

    pub async fn download_from(
        &self,
        urls: &[String],
        dest: &Path,
        expected: &VerifiedDownload,
        progress: Option<ByteProgress<'_>>,
    ) -> Result<()> {
        self.check_launch()?;
        if urls.is_empty() {
            bail!("Нет ссылки на файл");
        }
        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        let sources = hedge::board().order(
            build_sources(urls, expected, mirror::mirrors_disabled()),
            Instant::now(),
        );
        let small = progress.is_none() && expected.size.is_some_and(|s| s <= SMALL_FILE);
        let result = if small && sources.len() > 1 {
            self.fetch_hedged(&sources, dest, expected).await
        } else {
            self.fetch_resumable(&sources, dest, expected, progress).await
        };
        result.with_context(|| format!("Не удалось скачать {}", urls[0]))
    }

    pub fn check_launch(&self) -> Result<()> {
        anyhow::ensure!(!self.launch.as_ref().is_some_and(|job| job.cancelled()), "Запуск отменён");
        Ok(())
    }

    /// Мелкий файл: первый источник, а если он молчит дольше `hedge_delay` или упал —
    /// параллельно следующий. Кто первым принёс файл с верным хешем — тот и победил.
    async fn fetch_hedged(&self, sources: &[Source], dest: &Path, expected: &VerifiedDownload) -> Result<()> {
        let mut last_err = None;
        for round in 0..2u64 {
            self.check_launch()?;
            if round > 0 {
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
            let started = Instant::now();
            let launch = |i: usize| {
                let src = &sources[i];
                let client = self.client_for(src.name, round > 0);
                async move { (i, fetch_body(client, &src.url, 0, None).await) }
            };
            let mut pending = FuturesUnordered::new();
            pending.push(launch(0));
            let mut next = 1;
            let mut all_client_errors = true;
            let delay = hedge::board().hedge_delay(sources[0].name, Instant::now());
            let mut timer = Box::pin(tokio::time::sleep(delay));
            loop {
                tokio::select! {
                    Some((i, r)) = pending.next() => {
                        let src = &sources[i];
                        let r = r.and_then(|body| {
                            expected.check(&body.data).map_err(|e| anyhow::Error::new(NetFault::Corrupt(format!("{e:#}"))))?;
                            Ok(body)
                        });
                        match r {
                            Ok(body) => {
                                if let Some(job) = &self.launch { job.received(body.data.len()); }
                                write_atomic(dest, &body.data).await?;
                                let now = Instant::now();
                                hedge::board().record_ok(src.name, now);
                                pace::meter().ok(src.name, body.data.len() as u64, started.elapsed(), i > 0 || round > 0);
                                return Ok(());
                            }
                            Err(e) => {
                                self.note_failure(src, &e);
                                all_client_errors &= is_client_error(&e);
                                last_err = Some(e);
                                if next < sources.len() {
                                    pending.push(launch(next));
                                    next += 1;
                                } else if pending.is_empty() {
                                    break;
                                }
                            }
                        }
                    }
                    _ = &mut timer, if next < sources.len() => {
                        pending.push(launch(next));
                        next += 1;
                        timer = Box::pin(tokio::time::sleep(delay));
                    }
                    else => break,
                }
            }
            if all_client_errors {
                break;
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Запрос не удался")))
    }

    /// Крупный файл (или единственный источник): поток в `.part` со сторожем «тишины»,
    /// докачка с места обрыва, следующая попытка — у следующего источника.
    async fn fetch_resumable(
        &self,
        sources: &[Source],
        dest: &Path,
        expected: &VerifiedDownload,
        progress: Option<ByteProgress<'_>>,
    ) -> Result<()> {
        let part = part_path(dest);
        // Остаток прошлой неудачной попытки (в т.ч. прошлого запуска) докачиваем,
        // только если есть чем проверить итог; иначе начинаем заново.
        if !expected.has_hash() {
            let _ = tokio::fs::remove_file(&part).await;
        }
        let started = Instant::now();
        let mut dead = vec![false; sources.len()];
        let mut last_err = None;
        for (n, idx) in hedge::attempt_plan(sources, BIG_ATTEMPTS.max(sources.len())).into_iter().enumerate() {
            if dead.iter().all(|d| *d) {
                break;
            }
            if dead[idx] {
                continue;
            }
            if n > 0 {
                tokio::time::sleep(Duration::from_millis(300 * n.min(5) as u64)).await;
            }
            let src = &sources[idx];
            let client = self.client_for(src.name, n > 0);
            self.check_launch()?;
            let result = stream_to_part(client, &src.url, &part, expected, progress, self.launch.as_deref()).await;
            self.check_launch()?;
            match result {
                Ok(bytes) => {
                    let verdict = verify_file(&part, expected).await;
                    if let Err(e) = verdict {
                        let _ = tokio::fs::remove_file(&part).await;
                        let e = anyhow::Error::new(NetFault::Corrupt(format!("{e:#}")));
                        self.note_failure(src, &e);
                        last_err = Some(e);
                        continue;
                    }
                    tokio::fs::rename(&part, dest).await?;
                    let took = started.elapsed();
                    hedge::board().record_ok(src.name, Instant::now());
                    pace::meter().ok(src.name, bytes, took, n > 0);
                    if bytes >= LOG_BIG_FILE {
                        log::info!(
                            "Скачан {} ({}) с {} за {:.1} с ({}){}",
                            dest.file_name().unwrap_or_default().to_string_lossy(),
                            pace::mb(bytes),
                            src.name,
                            took.as_secs_f64(),
                            pace::speed(bytes, took),
                            if n > 0 { format!(", попыток: {}", n + 1) } else { String::new() }
                        );
                    }
                    return Ok(());
                }
                Err(e) => {
                    self.note_failure(src, &e);
                    if is_client_error(&e) {
                        dead[idx] = true;
                    }
                    last_err = Some(e);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Запрос не удался")))
    }

    fn note_failure(&self, src: &Source, e: &anyhow::Error) {
        let kind = classify(e);
        log::warn!("Загрузка {} с {}: {e:#}", short(&src.url), src.name);
        if is_client_error(e) {
            // 404 на зеркале — не повод наказывать соединение
            pace::meter().error(src.name);
            return;
        }
        match kind {
            Failure::Stall => pace::meter().stall(src.name),
            _ => pace::meter().error(src.name),
        }
        hedge::board().record_failure(src.name, kind, Instant::now());
        self.network_failed();
    }
}

impl Default for HttpClient {
    fn default() -> Self {
        Self::new().expect("HTTP-клиент")
    }
}

/// Список источников: все ссылки по порядку + зеркала к каждой (только для файлов с хешем)
pub fn build_sources(urls: &[String], expected: &VerifiedDownload, no_mirrors: bool) -> Vec<Source> {
    let mut out: Vec<Source> = Vec::new();
    for url in urls {
        let cands = if expected.has_hash() && !no_mirrors {
            mirror::candidates(url)
        } else {
            vec![Source::origin(url)]
        };
        for c in cands {
            if !out.iter().any(|o| o.url == c.url) {
                out.push(c);
            }
        }
    }
    out
}

struct Body {
    data: Vec<u8>,
}

/// Дождаться ответа (не дольше [`FIRST_BYTE_TIMEOUT`]) и проверить статус
async fn send(client: &Client, url: &str, from: u64) -> Result<Response> {
    let mut req = client.get(url);
    if from > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={from}-"));
    }
    let resp = match tokio::time::timeout(FIRST_BYTE_TIMEOUT, req.send()).await {
        Ok(r) => r.with_context(|| format!("Нет ответа от {}", host_of(url)))?,
        Err(_) => return Err(NetFault::Stall(FIRST_BYTE_TIMEOUT.as_secs()).into()),
    };
    if resp.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        return Ok(resp);
    }
    Ok(resp.error_for_status()?)
}

/// Следующий кусок тела; тишина дольше [`STALL_TIMEOUT`] — ошибка «зависло»
async fn next_chunk(resp: &mut Response) -> Result<Option<bytes::Bytes>> {
    match tokio::time::timeout(STALL_TIMEOUT, resp.chunk()).await {
        Ok(r) => Ok(r?),
        Err(_) => Err(NetFault::Stall(STALL_TIMEOUT.as_secs()).into()),
    }
}

/// Тело целиком в память
async fn fetch_body(client: &Client, url: &str, from: u64, limit: Option<u64>) -> Result<Body> {
    let mut resp = send(client, url, from).await?;
    let mut data = Vec::with_capacity(resp.content_length().unwrap_or(0).min(SMALL_FILE) as usize);
    while let Some(chunk) = next_chunk(&mut resp).await? {
        data.extend_from_slice(&chunk);
        if limit.is_some_and(|l| data.len() as u64 > l) {
            return Err(NetFault::Corrupt("Файл больше ожидаемого".into()).into());
        }
    }
    Ok(Body { data })
}

/// Докачать в `.part`. Возвращает итоговый размер файла.
async fn stream_to_part(
    client: &Client,
    url: &str,
    part: &Path,
    expected: &VerifiedDownload,
    progress: Option<ByteProgress<'_>>,
    launch: Option<&LaunchTransfer>,
) -> Result<u64> {
    let mut offset = tokio::fs::metadata(part).await.map(|m| m.len()).unwrap_or(0);
    if expected.size.is_some_and(|s| offset > s) {
        let _ = tokio::fs::remove_file(part).await;
        offset = 0;
    }
    if offset > 0 && expected.size == Some(offset) {
        // Всё уже скачано в прошлый раз — осталось проверить
        return Ok(offset);
    }
    let mut resp = send(client, url, offset).await?;
    let resumed = offset > 0 && resp.status() == StatusCode::PARTIAL_CONTENT;
    if resp.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        // Сервер говорит, что дальше нечего: пусть решит проверка хеша
        return Ok(offset);
    }
    if offset > 0 && !resumed {
        // Сервер не умеет докачку — с нуля
        offset = 0;
    }
    let mut file = if resumed {
        tokio::fs::OpenOptions::new().append(true).open(part).await?
    } else {
        tokio::fs::File::create(part).await?
    };
    let total = expected.size.or(resp.content_length().map(|l| l + offset));
    let mut done = offset;
    if let Some(cb) = progress {
        cb(done, total);
    }
    let result: Result<()> = async {
        while let Some(chunk) = next_chunk(&mut resp).await? {
            if let Some(job) = launch {
                anyhow::ensure!(!job.cancelled(), "Запуск отменён");
                job.received(chunk.len());
            }
            file.write_all(&chunk).await?;
            done += chunk.len() as u64;
            if expected.size.is_some_and(|limit| done > limit) {
                return Err(NetFault::Corrupt("Файл больше ожидаемого".into()).into());
            }
            if let Some(cb) = progress {
                cb(done, total);
            }
        }
        Ok(())
    }
    .await;
    file.flush().await?;
    drop(file);
    if let Err(e) = result {
        if matches!(e.downcast_ref::<NetFault>(), Some(NetFault::Corrupt(_))) {
            let _ = tokio::fs::remove_file(part).await;
        }
        // Иначе .part остаётся — следующая попытка докачает
        return Err(e);
    }
    Ok(done)
}

struct Hashers {
    sha1: Option<sha1::Sha1>,
    sha256: Option<sha2::Sha256>,
    sha512: Option<sha2::Sha512>,
}

impl Hashers {
    fn new(expected: &VerifiedDownload) -> Self {
        Self {
            sha1: expected.sha1.as_ref().map(|_| sha1::Sha1::new()),
            sha256: expected.sha256.as_ref().map(|_| sha2::Sha256::new()),
            sha512: expected.sha512.as_ref().map(|_| sha2::Sha512::new()),
        }
    }

    fn update(&mut self, data: &[u8]) {
        if let Some(h) = &mut self.sha1 {
            h.update(data);
        }
        if let Some(h) = &mut self.sha256 {
            h.update(data);
        }
        if let Some(h) = &mut self.sha512 {
            h.update(data);
        }
    }

    fn verify(self, expected: &VerifiedDownload, size: u64) -> Result<()> {
        if let Some(want) = expected.size {
            if want != size {
                bail!("Размер не совпадает: {size} вместо {want}");
            }
        }
        if let (Some(h), Some(want)) = (self.sha1, &expected.sha1) {
            if hex::encode(h.finalize()) != *want {
                bail!("SHA-1 не совпадает");
            }
        }
        if let (Some(h), Some(want)) = (self.sha256, &expected.sha256) {
            if hex::encode(h.finalize()) != *want {
                bail!("SHA-256 не совпадает");
            }
        }
        if let (Some(h), Some(want)) = (self.sha512, &expected.sha512) {
            if hex::encode(h.finalize()) != *want {
                bail!("SHA-512 не совпадает");
            }
        }
        Ok(())
    }
}

/// Проверить скачанный файл целиком (после докачки хеш считаем по файлу)
async fn verify_file(path: &Path, expected: &VerifiedDownload) -> Result<()> {
    let path = path.to_path_buf();
    let expected = expected.clone();
    tokio::task::spawn_blocking(move || -> Result<()> {
        use std::io::Read;
        let mut file = std::fs::File::open(&path)?;
        let mut h = Hashers::new(&expected);
        let mut buf = vec![0u8; 256 * 1024];
        let mut size = 0u64;
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
            size += n as u64;
        }
        h.verify(&expected, size)
    })
    .await?
}

fn part_path(dest: &Path) -> PathBuf {
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    dest.with_file_name(name)
}

async fn write_atomic(dest: &Path, data: &[u8]) -> Result<()> {
    // Своё имя на каждую запись: два параллельных скачивания одного файла не мешают друг другу
    let mut name = dest.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.part", uuid::Uuid::new_v4().simple()));
    let tmp = dest.with_file_name(name);
    tokio::fs::write(&tmp, data).await?;
    if let Err(e) = tokio::fs::rename(&tmp, dest).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e.into());
    }
    Ok(())
}

fn classify(e: &anyhow::Error) -> Failure {
    match e.downcast_ref::<NetFault>() {
        Some(NetFault::Stall(_)) => Failure::Stall,
        Some(NetFault::Corrupt(_)) => Failure::Corrupt,
        None => {
            let timed_out = e.chain().any(|c| {
                c.downcast_ref::<reqwest::Error>().is_some_and(|r| r.is_timeout())
            });
            if timed_out { Failure::Stall } else { Failure::Error }
        }
    }
}

/// Сбой связи (нет сети, тайм-аут, обрыв), а не ответ сервера вроде «вход отклонён»
pub fn is_network_error(e: &anyhow::Error) -> bool {
    e.chain().any(|c| match c.downcast_ref::<reqwest::Error>() {
        Some(r) => r.status().is_none() && (r.is_connect() || r.is_timeout() || r.is_request() || r.is_body()),
        None => matches!(c.downcast_ref::<NetFault>(), Some(NetFault::Stall(_))),
    })
}

fn host_of(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| url.to_string())
}

/// Короткий адрес для логов: хост + имя файла
fn short(url: &str) -> String {
    let name = url.rsplit('/').next().unwrap_or("");
    format!("{}/…/{}", host_of(url), name.chars().take(60).collect::<String>())
}

fn is_client_error(e: &anyhow::Error) -> bool {
    e.chain().any(|c| {
        c.downcast_ref::<reqwest::Error>()
            .and_then(|e| e.status())
            .is_some_and(|s| s.is_client_error())
    })
}

/// SHA-1 файла (hex)
pub async fn file_sha1(path: &Path) -> Result<String> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let mut file = std::fs::File::open(&path)?;
        let mut hasher = sha1::Sha1::new();
        std::io::copy(&mut file, &mut hasher)?;
        Ok(hex::encode(hasher.finalize()))
    })
    .await?
}

/// Файл уже есть и подходит по размеру (быстрая проверка без хеширования)
pub async fn file_matches_size(path: &Path, size: Option<u64>) -> bool {
    match tokio::fs::metadata(path).await {
        Ok(meta) => meta.is_file() && size.is_none_or(|s| s == meta.len()),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIB: &str = "https://libraries.minecraft.net/com/mojang/brigadier/1.0.18/brigadier-1.0.18.jar";

    #[test]
    fn mirrors_only_for_hashed_files() {
        let no_hash = VerifiedDownload::new().with_size(10);
        assert_eq!(build_sources(&[LIB.into()], &no_hash, false).len(), 1);
        let hashed = VerifiedDownload::new().with_sha1("ab");
        let s = build_sources(&[LIB.into()], &hashed, false);
        assert_eq!(s.len(), 2);
        assert!(s[1].mirror);
        // Выключатель зеркал
        assert_eq!(build_sources(&[LIB.into()], &hashed, true).len(), 1);
    }

    #[test]
    fn several_links_keep_order_and_dedup() {
        let hashed = VerifiedDownload::new().with_sha512("ab");
        let a = "https://cdn.modrinth.com/data/x/a.jar".to_string();
        let b = "https://github.com/x/a.jar".to_string();
        let s = build_sources(&[a.clone(), b.clone(), a.clone()], &hashed, false);
        assert_eq!(s.iter().map(|s| s.url.as_str()).collect::<Vec<_>>(), [a.as_str(), b.as_str()]);
    }

    #[test]
    fn check_catches_bad_content() {
        // sha1("hello")
        let ok = VerifiedDownload::new().with_sha1("aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d").with_size(5);
        assert!(ok.check(b"hello").is_ok());
        assert!(ok.check(b"hellO").is_err());
        assert!(ok.check(b"hello!").is_err());
        let sha512 = VerifiedDownload::new().with_sha512(
            "9b71d224bd62f3785d96d46ad3ea3d73319bfbc2890caadae2dff72519673ca72323c3d99ba5c11d7c7acc6e14b8c5da0c4663475c2e5c3adef46f73bcdec043",
        );
        assert!(sha512.check(b"hello").is_ok());
        assert!(sha512.check(b"bye").is_err());
    }

    #[test]
    fn faults_are_classified() {
        assert_eq!(classify(&NetFault::Stall(8).into()), Failure::Stall);
        assert_eq!(classify(&NetFault::Corrupt("x".into()).into()), Failure::Corrupt);
        assert_eq!(classify(&anyhow::anyhow!("обрыв")), Failure::Error);
        let wrapped = anyhow::Error::new(NetFault::Stall(8)).context("Не удалось скачать");
        assert_eq!(classify(&wrapped), Failure::Stall);
    }

    // ---------- Сквозные проверки на локальном «плохом» сервере ----------

    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::AsyncReadExt;

    /// Как ведёт себя сервер
    #[derive(Clone, Copy)]
    enum Mode {
        /// Отдаёт файл целиком, понимает Range
        Good,
        /// Без Range: отдаёт половину и замолкает. С Range — честно отдаёт остаток.
        FreezeHalfway,
        /// Принимает соединение и молчит
        Silent,
        /// Отдаёт испорченный файл
        Corrupt,
        /// 404
        Missing,
    }

    async fn serve(mode: Mode, body: Arc<Vec<u8>>) -> (String, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                counter.fetch_add(1, Ordering::SeqCst);
                let body = body.clone();
                tokio::spawn(async move {
                    let mut req = Vec::new();
                    let mut buf = [0u8; 1024];
                    while !req.windows(4).any(|w| w == b"\r\n\r\n") {
                        let Ok(n) = sock.read(&mut buf).await else { return };
                        if n == 0 {
                            return;
                        }
                        req.extend_from_slice(&buf[..n]);
                    }
                    let text = String::from_utf8_lossy(&req).to_lowercase();
                    let from: Option<usize> = text
                        .lines()
                        .find_map(|l| l.strip_prefix("range: bytes="))
                        .and_then(|r| r.trim_end_matches('-').trim().trim_end_matches('-').parse().ok());
                    let head = |code: &str, len: usize, extra: &str| {
                        format!("HTTP/1.1 {code}\r\nContent-Length: {len}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n{extra}\r\n")
                    };
                    match (mode, from) {
                        (Mode::Silent, _) => {
                            tokio::time::sleep(Duration::from_secs(30)).await;
                        }
                        (Mode::Missing, _) => {
                            let _ = sock.write_all(head("404 Not Found", 0, "").as_bytes()).await;
                        }
                        (Mode::FreezeHalfway, None) => {
                            let _ = sock.write_all(head("200 OK", body.len(), "").as_bytes()).await;
                            let _ = sock.write_all(&body[..body.len() / 2]).await;
                            let _ = sock.flush().await;
                            tokio::time::sleep(Duration::from_secs(30)).await;
                        }
                        (Mode::Good | Mode::FreezeHalfway, Some(start)) => {
                            let rest = &body[start.min(body.len())..];
                            let range = format!("Content-Range: bytes {start}-{}/{}\r\n", body.len() - 1, body.len());
                            let _ = sock.write_all(head("206 Partial Content", rest.len(), &range).as_bytes()).await;
                            let _ = sock.write_all(rest).await;
                        }
                        (Mode::Good, None) => {
                            let _ = sock.write_all(head("200 OK", body.len(), "").as_bytes()).await;
                            let _ = sock.write_all(&body).await;
                        }
                        (Mode::Corrupt, _) => {
                            let mut bad = body.to_vec();
                            bad[0] ^= 0xff;
                            let _ = sock.write_all(head("200 OK", bad.len(), "").as_bytes()).await;
                            let _ = sock.write_all(&bad).await;
                        }
                    }
                });
            }
        });
        (format!("http://{addr}/file.bin"), hits)
    }

    fn payload(len: usize) -> (Arc<Vec<u8>>, VerifiedDownload) {
        let data: Vec<u8> = (0..len).map(|i| (i * 31 % 251) as u8).collect();
        let sha1 = hex::encode(sha1::Sha1::digest(&data));
        (Arc::new(data.clone()), VerifiedDownload::new().with_sha1(sha1).with_size(len as u64))
    }

    fn src(url: &str, name: &'static str) -> Source {
        Source { url: url.to_string(), name, mirror: false }
    }

    #[tokio::test]
    async fn frozen_stream_resumes_instead_of_waiting() {
        let (body, expected) = payload(300_000);
        let (url, hits) = serve(Mode::FreezeHalfway, body.clone()).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("big.bin");
        let http = HttpClient::new().unwrap();
        let started = Instant::now();
        http.fetch_resumable(&[src(&url, "t-freeze")], &dest, &expected, None).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), *body);
        // Первая попытка замёрзла на середине, вторая докачала остаток через Range
        assert_eq!(hits.load(Ordering::SeqCst), 2);
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
        assert!(!part_path(&dest).exists());
    }

    #[tokio::test]
    async fn silent_origin_loses_race_to_mirror() {
        let (body, expected) = payload(50_000);
        let (slow, _) = serve(Mode::Silent, body.clone()).await;
        let (fast, _) = serve(Mode::Good, body.clone()).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("asset");
        let http = HttpClient::new().unwrap();
        let started = Instant::now();
        http.fetch_hedged(&[src(&slow, "t-silent"), src(&fast, "t-fast")], &dest, &expected).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), *body);
        // Не ждали тайм-аута первого источника: запасной стартовал через HEDGE_DELAY
        assert!(started.elapsed() < FIRST_BYTE_TIMEOUT, "{:?}", started.elapsed());
    }

    #[tokio::test]
    async fn corrupt_mirror_is_rejected() {
        let (body, expected) = payload(20_000);
        let (bad, _) = serve(Mode::Corrupt, body.clone()).await;
        let (good, _) = serve(Mode::Good, body.clone()).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("lib.jar");
        let http = HttpClient::new().unwrap();
        http.fetch_hedged(&[src(&bad, "t-corrupt"), src(&good, "t-good")], &dest, &expected).await.unwrap();
        assert_eq!(std::fs::read(&dest).unwrap(), *body);
        assert!(hedge::board().penalty("t-corrupt", Instant::now()) >= 4);

        // Только испорченный источник — файла нет, а не битый файл на диске
        let dest2 = dir.path().join("lib2.jar");
        let err = http.fetch_resumable(&[src(&bad, "t-corrupt")], &dest2, &expected, None).await;
        assert!(err.is_err());
        assert!(!dest2.exists() && !part_path(&dest2).exists());
    }

    /// Живая проверка: каждый источник по отдельности отдаёт файл с верным SHA-1.
    /// `cargo test live_sources -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "ходит в интернет"]
    async fn live_sources_serve_same_file() {
        let http = HttpClient::new().unwrap();
        let dir = tempfile::tempdir().unwrap();
        // Хеш берём у оригинала, чтобы тест не зависел от вшитого значения
        let original = fetch_body(&http.client, LIB, 0, None).await.unwrap().data;
        let expected = VerifiedDownload::new()
            .with_sha1(hex::encode(sha1::Sha1::digest(&original)))
            .with_size(original.len() as u64);
        for s in build_sources(&[LIB.into()], &expected, false) {
            let dest = dir.path().join(s.name);
            let t = Instant::now();
            http.fetch_resumable(std::slice::from_ref(&s), &dest, &expected, None).await.unwrap();
            println!("{}: {:?} {}", s.name, t.elapsed(), s.url);
        }
    }

    #[tokio::test]
    async fn missing_on_all_sources_fails_fast() {
        let (body, expected) = payload(1000);
        let (a, ha) = serve(Mode::Missing, body.clone()).await;
        let (b, hb) = serve(Mode::Missing, body).await;
        let dir = tempfile::tempdir().unwrap();
        let http = HttpClient::new().unwrap();
        let started = Instant::now();
        let r = http
            .fetch_resumable(&[src(&a, "t-404a"), src(&b, "t-404b")], &dir.path().join("x"), &expected, None)
            .await;
        assert!(r.is_err());
        assert_eq!(ha.load(Ordering::SeqCst) + hb.load(Ordering::SeqCst), 2, "404 не повторяем");
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
