//! Передача модов от хозяина гостю — для модов, которых нет на Modrinth
//! (CurseForge, FTB, свои .jar, моды, добавленные сборкой).
//!
//! Хозяин: туннель (релей в России, Cloudflare) и прямое соединение (пробитие NAT) ведут
//! гостя не прямо в мир, а во «вход» лаунчера на 127.0.0.1. Вход смотрит на первые байты:
//! если это наш запрос модов — отдаёт файлы, иначе соединяет с миром Minecraft
//! (клиент игры всегда говорит первым, и его рукопожатие с нашей меткой не совпадает).
//!
//! Протокол (одно соединение на все файлы):
//!   гость → `HYTPMOD1`, затем на каждый файл `G` + SHA-1 (40 hex-символов), в конце `Q`;
//!   хозяин → `+` + размер (8 байт, big-endian) + содержимое, или `-` (такого файла нет).
//! Хозяин отдаёт только файлы из своей описи (по SHA-1), гость проверяет размер,
//! SHA-1 и SHA-512 и только после этого кладёт .jar в папку mods.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use parking_lot::{Mutex, RwLock};
use sha1::Digest as _;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

/// Метка запроса модов в начале соединения
pub const MAGIC: &[u8; 8] = b"HYTPMOD1";
/// Самый большой мод, который передаём от хозяина
pub const MAX_FILE: u64 = 256 * 1024 * 1024;
/// Всего модов от хозяина за одну установку
pub const MAX_TOTAL: u64 = 2 * 1024 * 1024 * 1024;
/// Сколько ждать очередной порции данных
const IDLE: Duration = Duration::from_secs(60);

/// Файл, который хозяин готов отдать
#[derive(Debug, Clone)]
pub struct Served {
    pub path: PathBuf,
    pub size: u64,
}

/// Файлы хозяина: SHA-1 → путь
pub type ServedMap = Arc<RwLock<HashMap<String, Served>>>;

// ---------- Хозяин: вход лаунчера ----------

#[derive(Default)]
pub struct Gateway {
    inner: Mutex<Option<GatewayTask>>,
    served: ServedMap,
}

struct GatewayTask {
    /// Порт входа (на него ведут туннель и прямое соединение)
    port: u16,
    /// Порт мира «Открыть для сети» — может смениться, вход остаётся тем же
    world: Arc<std::sync::atomic::AtomicU16>,
    task: JoinHandle<()>,
}

impl Drop for GatewayTask {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Gateway {
    /// Держать вход открытым для мира на `world_port`. Возвращает порт входа.
    pub async fn ensure(&self, world_port: u16) -> Result<u16> {
        {
            let g = self.inner.lock();
            if let Some(t) = g.as_ref().filter(|t| !t.task.is_finished()) {
                t.world.store(world_port, std::sync::atomic::Ordering::Relaxed);
                return Ok(t.port);
            }
        }
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.context("Не удалось открыть вход для друзей")?;
        let port = listener.local_addr()?.port();
        let world = Arc::new(std::sync::atomic::AtomicU16::new(world_port));
        let task = tokio::spawn(accept_loop(listener, world.clone(), self.served.clone()));
        *self.inner.lock() = Some(GatewayTask { port, world, task });
        Ok(port)
    }

    pub fn stop(&self) {
        self.inner.lock().take();
    }

    /// Какие файлы отдавать гостям
    pub fn set_served(&self, files: HashMap<String, Served>) {
        *self.served.write() = files;
    }
}

async fn accept_loop(listener: TcpListener, world: Arc<std::sync::atomic::AtomicU16>, served: ServedMap) {
    while let Ok((tcp, _)) = listener.accept().await {
        let port = world.load(std::sync::atomic::Ordering::Relaxed);
        let served = served.clone();
        tokio::spawn(async move {
            if let Err(e) = handle(tcp, port, &served).await {
                log::info!("Вход для друзей: {e:#}");
            }
        });
    }
}

/// Одно соединение гостя: запрос модов или игра
async fn handle(mut tcp: TcpStream, world_port: u16, served: &ServedMap) -> Result<()> {
    let _ = tcp.set_nodelay(true);
    let mut head = Vec::with_capacity(MAGIC.len());
    // Читаем, пока начало совпадает с меткой; первое несовпадение — это игра
    while head.len() < MAGIC.len() && MAGIC.starts_with(&head) {
        let mut buf = [0u8; 8];
        let want = MAGIC.len() - head.len();
        let n = match tokio::time::timeout(IDLE, tcp.read(&mut buf[..want])).await {
            Ok(Ok(0)) => return Ok(()),
            Ok(Ok(n)) => n,
            Ok(Err(e)) => return Err(e.into()),
            Err(_) => break,
        };
        head.extend_from_slice(&buf[..n]);
    }
    if head.as_slice() == MAGIC {
        return serve(tcp, served).await;
    }
    let mut world = TcpStream::connect(("127.0.0.1", world_port))
        .await
        .with_context(|| format!("мир на порту {world_port} не отвечает"))?;
    let _ = world.set_nodelay(true);
    world.write_all(&head).await?;
    let _ = tokio::io::copy_bidirectional(&mut tcp, &mut world).await;
    Ok(())
}

/// Отдать гостю запрошенные файлы
async fn serve<S: AsyncRead + AsyncWrite + Unpin>(mut s: S, served: &ServedMap) -> Result<()> {
    let mut sent = 0u64;
    loop {
        let mut op = [0u8; 1];
        match tokio::time::timeout(IDLE, s.read_exact(&mut op)).await {
            Ok(Ok(_)) => {}
            _ => return Ok(()),
        }
        if op[0] != b'G' {
            return Ok(());
        }
        let mut sha = [0u8; 40];
        tokio::time::timeout(IDLE, s.read_exact(&mut sha)).await.context("гость молчит")??;
        let sha = String::from_utf8_lossy(&sha).to_lowercase();
        let file = served.read().get(&sha).cloned();
        let opened = match &file {
            Some(f) if f.size <= MAX_FILE && sent + f.size <= MAX_TOTAL => tokio::fs::File::open(&f.path)
                .await
                .ok()
                .filter(|_| std::fs::metadata(&f.path).is_ok_and(|m| m.len() == f.size)),
            _ => None,
        };
        let (Some(f), Some(mut src)) = (file, opened) else {
            s.write_all(b"-").await?;
            continue;
        };
        s.write_all(b"+").await?;
        s.write_all(&f.size.to_be_bytes()).await?;
        // Ровно объявленный размер: если файл успел вырасти, лишнее не уйдёт, гость увидит несовпадение хеша
        let n = tokio::io::copy(&mut (&mut src).take(f.size), &mut s).await?;
        if n != f.size {
            bail!("файл {} изменился во время передачи", f.path.display());
        }
        sent += f.size;
        log::info!("Вход для друзей: отдан мод {}", f.path.file_name().unwrap_or_default().to_string_lossy());
    }
}

// ---------- Гость ----------

/// Что гость хочет получить от хозяина
#[derive(Debug, Clone)]
pub struct Want {
    pub name: String,
    pub sha1: String,
    pub sha512: Option<String>,
    pub size: u64,
    pub dest: PathBuf,
}

/// Проверить, что файл — именно тот, что в описи
pub fn verify(data_sha1: &str, data_sha512: &str, size: u64, want: &Want) -> Result<()> {
    if size != want.size {
        bail!("размер не совпал ({size} вместо {})", want.size);
    }
    if !data_sha1.eq_ignore_ascii_case(&want.sha1) {
        bail!("файл повреждён (SHA-1 не совпал)");
    }
    if let Some(h) = &want.sha512 {
        if !data_sha512.eq_ignore_ascii_case(h) {
            bail!("файл повреждён (SHA-512 не совпал)");
        }
    }
    Ok(())
}

/// Получить один файл по уже открытому соединению. Ошибка `Err` — соединение больше не годится;
/// `Ok(Err(..))` — этот файл не получен, но можно просить следующий.
async fn fetch_one<S: AsyncRead + AsyncWrite + Unpin>(
    s: &mut S,
    want: &Want,
    on_bytes: &(dyn Fn(u64) + Send + Sync),
) -> Result<Result<()>> {
    s.write_all(b"G").await?;
    s.write_all(want.sha1.to_lowercase().as_bytes()).await?;
    s.flush().await?;
    let mut status = [0u8; 1];
    tokio::time::timeout(IDLE, s.read_exact(&mut status)).await.context("друг не ответил")??;
    match status[0] {
        b'+' => {}
        b'-' => return Ok(Err(anyhow::anyhow!("у друга этого мода уже нет (он поменял сборку?)"))),
        _ => bail!("друг ответил непонятно"),
    }
    let mut size = [0u8; 8];
    tokio::time::timeout(IDLE, s.read_exact(&mut size)).await.context("друг не ответил")??;
    let size = u64::from_be_bytes(size);
    if size != want.size || size > MAX_FILE {
        bail!("друг прислал файл не того размера");
    }

    let mut part = want.dest.file_name().unwrap_or_default().to_os_string();
    part.push(".part");
    let part = want.dest.with_file_name(part);
    let mut out = tokio::fs::File::create(&part).await?;
    let mut sha1 = sha1::Sha1::new();
    let mut sha512 = sha2::Sha512::new();
    let mut left = size;
    let mut head = [0u8; 4];
    let mut buf = vec![0u8; 64 * 1024];
    let result: Result<()> = async {
        while left > 0 {
            let want_n = buf.len().min(left as usize);
            let n = tokio::time::timeout(IDLE, s.read(&mut buf[..want_n])).await.context("передача зависла")??;
            if n == 0 {
                bail!("соединение с другом оборвалось");
            }
            let got = size - left;
            if got < 4 {
                let k = (4 - got as usize).min(n);
                head[got as usize..got as usize + k].copy_from_slice(&buf[..k]);
            }
            sha1.update(&buf[..n]);
            sha512.update(&buf[..n]);
            out.write_all(&buf[..n]).await?;
            left -= n as u64;
            on_bytes(n as u64);
        }
        out.flush().await?;
        Ok(())
    }
    .await;
    drop(out);
    if let Err(e) = result {
        let _ = tokio::fs::remove_file(&part).await;
        return Err(e);
    }
    let checked = verify(&hex::encode(sha1.finalize()), &hex::encode(sha512.finalize()), size, want).and_then(|()| {
        // .jar — это zip-архив; что-то другое в папку mods не кладём
        if &head != b"PK\x03\x04" {
            bail!("это не .jar-архив");
        }
        Ok(())
    });
    if let Err(e) = checked {
        let _ = tokio::fs::remove_file(&part).await;
        return Ok(Err(e));
    }
    tokio::fs::rename(&part, &want.dest).await?;
    Ok(Ok(()))
}

/// Получить файлы от хозяина по соединению `s`. Возвращает ошибки по отдельным файлам (имя, причина).
/// `progress(готово_файлов)` — после каждого файла.
pub async fn fetch_all<S: AsyncRead + AsyncWrite + Unpin>(
    mut s: S,
    wants: &[Want],
    progress: &(dyn Fn(usize) + Send + Sync),
) -> Vec<(String, String)> {
    let mut failed = Vec::new();
    if let Err(e) = s.write_all(MAGIC).await {
        return wants.iter().map(|w| (w.name.clone(), format!("нет связи с другом: {e}"))).collect();
    }
    let mut broken: Option<String> = None;
    for (i, w) in wants.iter().enumerate() {
        if let Some(reason) = &broken {
            failed.push((w.name.clone(), reason.clone()));
            continue;
        }
        match fetch_one(&mut s, w, &|_| {}).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => failed.push((w.name.clone(), format!("{e:#}"))),
            Err(e) => {
                let reason = format!("{e:#}");
                failed.push((w.name.clone(), reason.clone()));
                broken = Some(reason);
            }
        }
        progress(i + 1);
    }
    let _ = s.write_all(b"Q").await;
    let _ = s.shutdown().await;
    failed
}

/// Хеши файла (SHA-1, SHA-512)
pub fn hashes(path: &Path) -> Result<(String, String, u64)> {
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let mut sha1 = sha1::Sha1::new();
    let mut sha512 = sha2::Sha512::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut size = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        sha1.update(&buf[..n]);
        sha512.update(&buf[..n]);
        size += n as u64;
    }
    Ok((hex::encode(sha1.finalize()), hex::encode(sha512.finalize()), size))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jar(seed: u8, len: usize) -> Vec<u8> {
        let mut v = b"PK\x03\x04".to_vec();
        v.extend((0..len).map(|i| (i as u8).wrapping_mul(seed)));
        v
    }

    fn want_for(dir: &Path, name: &str, data: &[u8]) -> Want {
        Want {
            name: name.into(),
            sha1: hex::encode(sha1::Sha1::digest(data)),
            sha512: Some(hex::encode(sha2::Sha512::digest(data))),
            size: data.len() as u64,
            dest: dir.join(name),
        }
    }

    /// «Мир»: TCP-эхо
    async fn echo() -> u16 {
        let l = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                tokio::spawn(async move {
                    let (mut r, mut w) = s.split();
                    let _ = tokio::io::copy(&mut r, &mut w).await;
                });
            }
        });
        port
    }

    /// Обычное соединение игры проходит во вход и дальше в мир без изменений
    #[tokio::test]
    async fn game_traffic_goes_to_world() {
        let world = echo().await;
        let gw = Gateway::default();
        let port = gw.ensure(world).await.unwrap();
        // Рукопожатие Minecraft: длина, id 0x00, … — и строка, которая начинается почти как метка
        for msg in [&[0x10u8, 0x00, 0xfd, 0x05, 9, b'l', b'o'][..], b"HYTPxxxxhello", b"\xfe\x01\xfa"] {
            let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            s.write_all(msg).await.unwrap();
            let mut got = vec![0u8; msg.len()];
            tokio::time::timeout(Duration::from_secs(5), s.read_exact(&mut got)).await.unwrap().unwrap();
            assert_eq!(got, msg);
        }
    }

    /// Моды от хозяина: отдаются только из описи, проверяются хеши, чужое не пишется
    #[tokio::test]
    async fn files_roundtrip() {
        let host_dir = tempfile::tempdir().unwrap();
        let guest_dir = tempfile::tempdir().unwrap();
        let a = jar(3, 200_000);
        let b = jar(7, 1000);
        std::fs::write(host_dir.path().join("a.jar"), &a).unwrap();
        std::fs::write(host_dir.path().join("b.jar"), &b).unwrap();
        // Файл, которого нет в описи, отдавать нельзя
        let secret = jar(9, 50);
        std::fs::write(host_dir.path().join("secret.jar"), &secret).unwrap();

        let gw = Gateway::default();
        let mut served = HashMap::new();
        for name in ["a.jar", "b.jar"] {
            let (sha1, _, size) = hashes(&host_dir.path().join(name)).unwrap();
            served.insert(sha1, Served { path: host_dir.path().join(name), size });
        }
        gw.set_served(served);
        let port = gw.ensure(echo().await).await.unwrap();

        let mut bad = want_for(guest_dir.path(), "b-bad.jar", &b);
        bad.sha512 = Some("00".repeat(64));
        let wants = vec![
            want_for(guest_dir.path(), "a.jar", &a),
            want_for(guest_dir.path(), "secret.jar", &secret),
            bad,
            want_for(guest_dir.path(), "b.jar", &b),
        ];
        let s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let done = std::sync::atomic::AtomicUsize::new(0);
        let failed = fetch_all(s, &wants, &|n| done.store(n, std::sync::atomic::Ordering::Relaxed)).await;
        assert_eq!(done.load(std::sync::atomic::Ordering::Relaxed), 4);
        assert_eq!(std::fs::read(guest_dir.path().join("a.jar")).unwrap(), a);
        assert_eq!(std::fs::read(guest_dir.path().join("b.jar")).unwrap(), b);
        let names: Vec<&str> = failed.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["secret.jar", "b-bad.jar"]);
        assert!(failed[1].1.contains("SHA-512"));
        assert!(!guest_dir.path().join("secret.jar").exists());
        assert!(!guest_dir.path().join("b-bad.jar").exists());
        assert!(!guest_dir.path().join("b-bad.jar.part").exists());
    }

    /// Не .jar (без заголовка zip) в папку mods не попадает, даже если хеш совпал
    #[tokio::test]
    async fn rejects_non_jar() {
        let host_dir = tempfile::tempdir().unwrap();
        let guest_dir = tempfile::tempdir().unwrap();
        let data = b"@echo off\r\n".repeat(10);
        let path = host_dir.path().join("x.jar");
        std::fs::write(&path, &data).unwrap();
        let gw = Gateway::default();
        let (sha1, _, size) = hashes(&path).unwrap();
        gw.set_served(HashMap::from([(sha1, Served { path, size })]));
        let port = gw.ensure(echo().await).await.unwrap();
        let s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let failed = fetch_all(s, &[want_for(guest_dir.path(), "x.jar", &data)], &|_| {}).await;
        assert_eq!(failed.len(), 1);
        assert!(failed[0].1.contains(".jar"));
        assert!(!guest_dir.path().join("x.jar").exists());
    }

    #[test]
    fn verify_checks_everything() {
        let w = Want { name: "a.jar".into(), sha1: "AB".into(), sha512: None, size: 3, dest: PathBuf::new() };
        assert!(verify("ab", "", 3, &w).is_ok());
        assert!(verify("ab", "", 4, &w).is_err());
        assert!(verify("cd", "", 3, &w).is_err());
        let w = Want { sha512: Some("ff".into()), ..w };
        assert!(verify("ab", "ee", 3, &w).is_err());
    }
}
