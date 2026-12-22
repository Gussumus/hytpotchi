//! «Та же сборка, что у друга».
//!
//! Хозяин мира: лаунчер собирает опись модов сборки — какие файлы, их SHA-1, SHA-512, размер
//! и ссылка на Modrinth (по хешу через API Modrinth) — и кладёт на сервер Hytpotchi.
//! Моды не с Modrinth (CurseForge, FTB, свои .jar) попадают в `from_host`. Если мод нашёлся
//! на CurseForge (по fingerprint через сервер Hytpotchi — ключ API только там), у него есть
//! ссылка на CDN CurseForge и гость сначала качает оттуда. Остальное (и всё, что с CDN не
//! скачалось) гость получает от лаунчера хозяина через туннель друзей (см. files.rs).
//!
//! Гость: лаунчер создаёт отдельную сборку «Сборка <ник>» (или обновляет её) с той же
//! версией игры и загрузчика, докачивает недостающие моды с проверкой хеша и убирает те,
//! что ставил раньше по описи, но у друга их больше нет. Свои моды гостя не трогаются.
//!
//! Совместимость со старыми версиями лаунчера: в `files` — только моды с Modrinth,
//! а имена модов от хозяина дублируются в `missing` (старый гость о них хотя бы предупредит).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use super::files::{self, Served, Want};
use crate::engine::core::http::{HttpClient, VerifiedDownload};
use crate::engine::core::paths::{app_dir, instance_mods_dir, instance_path};
use crate::engine::profiles::store::{self, Instance};

const API: &str = "https://api.modrinth.com/v2";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PackFile {
    /// Имя файла в папке mods
    pub name: String,
    pub sha1: String,
    pub size: u64,
    /// Ссылка на Modrinth (в `files`) или на CDN CurseForge (в `from_host`); пустая — только от хозяина
    #[serde(default)]
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha512: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedPack {
    pub name: String,
    pub mc: String,
    pub loader: Option<String>,
    pub loader_version: Option<String>,
    /// Моды с Modrinth: гость качает их сам
    pub files: Vec<PackFile>,
    /// Моды, которые гость сам не скачает: имена из `from_host` и те, что передать нельзя
    #[serde(default)]
    pub missing: Vec<String>,
    /// Моды не с Modrinth: гость получает их от лаунчера хозяина
    #[serde(default)]
    pub from_host: Vec<PackFile>,
}

impl SharedPack {
    /// Моды, которые гость не получит никак (слишком большие или хозяин со старым лаунчером)
    pub fn unavailable(&self) -> Vec<String> {
        let peer: HashSet<&str> = self.from_host.iter().map(|f| f.name.as_str()).collect();
        self.missing.iter().filter(|n| !peer.contains(n.as_str())).cloned().collect()
    }
}

/// Подпись папки mods: имя + размер + время изменения. Меняется — опись пересобираем.
pub fn mods_signature(instance_id: &str) -> String {
    let Ok(dir) = instance_mods_dir(instance_id) else { return String::new() };
    let mut items: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".jar"))
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
            Some(format!("{}:{}:{}", e.file_name().to_string_lossy(), meta.len(), modified))
        })
        .collect();
    items.sort();
    items.join("|")
}

/// Мод в папке хозяина
#[derive(Debug, Clone)]
pub struct LocalMod {
    pub name: String,
    pub path: PathBuf,
    pub sha1: String,
    pub sha512: String,
    pub size: u64,
}

/// Моды, которые другу не передаём: их лаунчер ставит сам, где нужно
fn skip_for_friend(name: &str) -> bool {
    // e4mc нужен только хозяину мира (и только как запасной путь)
    name.to_lowercase().contains("e4mc") || name == crate::engine::skins::cosmetics::MOD_FILE
}

/// Разложить моды хозяина: с Modrinth (`urls`: SHA-1 → ссылка) — ссылкой, остальные — от хозяина
/// (с запасной ссылкой на CurseForge из `cf_urls`, если мод там есть).
/// Возвращает опись (без версии игры) и файлы, которые хозяин готов отдавать.
pub fn classify(
    local: Vec<LocalMod>,
    urls: &HashMap<String, String>,
    cf_urls: &HashMap<String, String>,
) -> (Vec<PackFile>, Vec<PackFile>, Vec<String>, HashMap<String, Served>) {
    let mut files = Vec::new();
    let mut from_host = Vec::new();
    let mut missing = Vec::new();
    let mut served = HashMap::new();
    let mut peer_total = 0u64;
    for m in local {
        if skip_for_friend(&m.name) {
            continue;
        }
        let file = PackFile { name: m.name.clone(), sha1: m.sha1.clone(), size: m.size, url: String::new(), sha512: Some(m.sha512) };
        if let Some(url) = urls.get(&m.sha1) {
            files.push(PackFile { url: url.clone(), ..file });
            continue;
        }
        // Имя попадает в missing в любом случае — для старых версий лаунчера у гостя
        missing.push(m.name.clone());
        let cf = cf_urls.get(&m.sha1).filter(|u| trusted_cf_url(u)).cloned();
        let servable = m.size <= files::MAX_FILE && peer_total + m.size <= files::MAX_TOTAL;
        if servable {
            peer_total += m.size;
            served.insert(m.sha1.clone(), Served { path: m.path, size: m.size });
        }
        if servable || cf.is_some() {
            from_host.push(PackFile { url: cf.unwrap_or_default(), ..file });
        }
    }
    (files, from_host, missing, served)
}

#[derive(Deserialize)]
struct VFile {
    url: String,
    hashes: HashMap<String, String>,
}

#[derive(Deserialize)]
struct Version {
    files: Vec<VFile>,
}

/// Fingerprint файла для CurseForge: MurmurHash2 (seed 1) без пробельных байтов
pub fn cf_fingerprint(data: &[u8]) -> u32 {
    const M: u32 = 0x5bd1_e995;
    let bytes: Vec<u8> = data.iter().copied().filter(|b| !matches!(b, 9 | 10 | 13 | 32)).collect();
    let mut h: u32 = 1 ^ (bytes.len() as u32);
    let mut chunks = bytes.chunks_exact(4);
    for c in &mut chunks {
        let mut k = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
        k = k.wrapping_mul(M);
        k ^= k >> 24;
        k = k.wrapping_mul(M);
        h = h.wrapping_mul(M) ^ k;
    }
    let rest = chunks.remainder();
    if !rest.is_empty() {
        for (i, b) in rest.iter().enumerate() {
            h ^= (*b as u32) << (8 * i);
        }
        h = h.wrapping_mul(M);
    }
    h ^= h >> 13;
    h = h.wrapping_mul(M);
    h ^ (h >> 15)
}

/// Ссылки только на CDN CurseForge
pub(crate) fn trusted_cf_url(url: &str) -> bool {
    (url.starts_with("https://edge.forgecdn.net/files/") || url.starts_with("https://mediafilez.forgecdn.net/files/"))
        && url.to_lowercase().ends_with(".jar")
        && !url.contains(['?', '#', ' '])
}

/// Найти моды на CurseForge через сервер Hytpotchi. Возвращает SHA-1 → ссылка.
pub(crate) async fn curseforge_urls(http: &HttpClient, token: &str, mods: &[&LocalMod]) -> Result<HashMap<String, String>> {
    if mods.is_empty() {
        return Ok(HashMap::new());
    }
    let paths: Vec<(PathBuf, String, u64)> = mods.iter().map(|m| (m.path.clone(), m.sha1.clone(), m.size)).collect();
    let prints: Vec<(u32, String, u64)> = tokio::task::spawn_blocking(move || {
        paths
            .into_iter()
            .filter_map(|(p, sha1, size)| std::fs::read(&p).ok().map(|d| (cf_fingerprint(&d), sha1, size)))
            .collect()
    })
    .await?;
    let reply = crate::engine::accounts::hytpotchi::post(
        http,
        "/api/friends/cf/fingerprints",
        Some(token),
        serde_json::json!({ "fingerprints": prints.iter().map(|(f, _, _)| *f).collect::<Vec<_>>() }),
    )
    .await?;
    Ok(match_curseforge(&prints, &reply))
}

/// Сопоставить ответ сервера с файлами (fingerprint, SHA-1, размер): ссылку берём,
/// только если у CurseForge тот же SHA-1 и размер, что у файла хозяина
fn match_curseforge(prints: &[(u32, String, u64)], reply: &serde_json::Value) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for m in reply["matches"].as_array().into_iter().flatten() {
        let (Some(fp), Some(sha1), Some(size), Some(url)) =
            (m["fingerprint"].as_u64(), m["sha1"].as_str(), m["size"].as_u64(), m["url"].as_str())
        else {
            continue;
        };
        if !trusted_cf_url(url) {
            continue;
        }
        if let Some((_, local_sha1, _)) =
            prints.iter().find(|(f, s, sz)| *f as u64 == fp && s.eq_ignore_ascii_case(sha1) && *sz == size)
        {
            out.insert(local_sha1.to_lowercase(), url.to_string());
        }
    }
    out
}

/// Найти файлы на Modrinth по SHA-1. Возвращает SHA-1 → ссылка.
pub(crate) async fn modrinth_urls(http: &HttpClient, hashes: &[&str]) -> Result<HashMap<String, String>> {
    if hashes.is_empty() {
        return Ok(HashMap::new());
    }
    let found: HashMap<String, Version> = http
        .client
        .post(format!("{API}/version_files"))
        .json(&serde_json::json!({ "hashes": hashes, "algorithm": "sha1" }))
        .send()
        .await
        .context("Modrinth недоступен")?
        .error_for_status()?
        .json()
        .await?;
    Ok(found
        .iter()
        .filter_map(|(sha1, v)| {
            v.files
                .iter()
                .find(|f| f.hashes.get("sha1").is_some_and(|h| h.eq_ignore_ascii_case(sha1)))
                .filter(|f| trusted_url(&f.url))
                .map(|f| (sha1.to_lowercase(), f.url.clone()))
        })
        .collect())
}

/// Собрать опись сборки хозяина (только включённые моды) и список файлов для передачи гостям.
/// `token` — аккаунт Hytpotchi: с ним моды ищутся ещё и на CurseForge.
pub async fn build(http: &HttpClient, inst: &Instance, token: Option<&str>) -> Result<(SharedPack, HashMap<String, Served>)> {
    let dir = instance_mods_dir(&inst.id)?;
    let local: Vec<LocalMod> = tokio::task::spawn_blocking(move || -> Result<_> {
        let mut out = Vec::new();
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if !name.ends_with(".jar") || !e.path().is_file() {
                continue;
            }
            let (sha1, sha512, size) = files::hashes(&e.path())?;
            out.push(LocalMod { name, path: e.path(), sha1, sha512, size });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    })
    .await??;

    let urls = modrinth_urls(http, &local.iter().map(|m| m.sha1.as_str()).collect::<Vec<_>>()).await?;

    // Не нашлось на Modrinth — ищем на CurseForge (не вышло — не беда, передадим от хозяина)
    let mut cf_urls = HashMap::new();
    if let Some(token) = token {
        let rest: Vec<&LocalMod> =
            local.iter().filter(|m| !urls.contains_key(&m.sha1) && !skip_for_friend(&m.name)).collect();
        match curseforge_urls(http, token, &rest).await {
            Ok(found) => {
                log::info!("Сборка для друзей: на CurseForge нашлось модов — {} из {}", found.len(), rest.len());
                cf_urls = found;
            }
            Err(e) => log::info!("Сборка для друзей: CurseForge не ответил ({e:#}) — моды передадим от хозяина"),
        }
    }

    let (files, from_host, missing, served) = classify(local, &urls, &cf_urls);
    let pack = SharedPack {
        name: inst.name.clone(),
        mc: inst.game_version.clone(),
        loader: inst.loader.clone(),
        loader_version: inst.loader_version.clone(),
        files,
        missing,
        from_host,
    };
    Ok((pack, served))
}

// ---------- Гость ----------

/// Какие сборки созданы для каких друзей: id друга → id сборки
fn links_path() -> Result<PathBuf> {
    Ok(app_dir()?.join("friend-packs.json"))
}

fn load_links() -> HashMap<String, String> {
    links_path()
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_links(links: &HashMap<String, String>) -> Result<()> {
    std::fs::write(links_path()?, serde_json::to_vec_pretty(links)?)?;
    Ok(())
}

/// Файлы, которые лаунчер поставил по описи (их можно убирать при обновлении)
fn managed_path(instance_id: &str) -> Result<PathBuf> {
    Ok(instance_path(instance_id)?.join("friend-pack.json"))
}

fn load_managed(instance_id: &str) -> HashSet<String> {
    managed_path(instance_id)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Имя файла без путей и опасных символов
fn safe_name(name: &str) -> Result<&str> {
    let ok = !name.is_empty()
        && name.len() <= 200
        && name.ends_with(".jar")
        && !name.contains(['/', '\\', ':', '\0'])
        && !name.starts_with('.');
    if !ok {
        bail!("Подозрительное имя файла в сборке друга: {name}");
    }
    Ok(name)
}

fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn file_sha1(path: &Path) -> Option<String> {
    files::hashes(path).ok().map(|(sha1, _, _)| sha1)
}

/// Ссылки только на CDN Modrinth — опись приходит от другого игрока
pub(crate) fn trusted_url(url: &str) -> bool {
    url.starts_with("https://cdn.modrinth.com/")
}

/// Что сделать гостю, чтобы получить сборку друга
#[derive(Debug, Default)]
pub struct Plan {
    /// Скачать с Modrinth
    pub download: Vec<PackFile>,
    /// Получить от хозяина
    pub from_host: Vec<PackFile>,
    /// Не получить никак — гость может положить их сам
    pub unavailable: Vec<String>,
    /// Все файлы, которые ставит опись (для уборки при следующем обновлении)
    pub managed: Vec<String>,
}

/// Проверить опись друга и решить, что качать. `current(имя)` — SHA-1 файла, если он уже есть.
pub fn plan(pack: &SharedPack, current: impl Fn(&str) -> Option<String>) -> Result<Plan> {
    let mut seen = HashSet::new();
    let mut peer_total = 0u64;
    for f in pack.files.iter().chain(&pack.from_host) {
        safe_name(&f.name)?;
        if !seen.insert(f.name.to_lowercase()) {
            bail!("В сборке друга два файла с именем {}", f.name);
        }
        if !is_hex(&f.sha1, 40) {
            bail!("В сборке друга нет хеша у {}", f.name);
        }
        if f.sha512.as_deref().is_some_and(|h| !is_hex(h, 128)) {
            bail!("В сборке друга испорчен хеш у {}", f.name);
        }
    }
    for f in &pack.files {
        if !trusted_url(&f.url) {
            bail!("В сборке друга ссылка не на Modrinth: {}", f.name);
        }
    }
    for f in &pack.from_host {
        if f.sha512.is_none() {
            bail!("В сборке друга нет хеша у {}", f.name);
        }
        if !f.url.is_empty() && !trusted_cf_url(&f.url) {
            bail!("В сборке друга ссылка не на CurseForge: {}", f.name);
        }
        // Лимиты — для передачи от хозяина; с CDN CurseForge можно и больше
        if f.url.is_empty() {
            if f.size > files::MAX_FILE {
                bail!("Мод {} слишком большой, чтобы передать его от друга", f.name);
            }
            peer_total += f.size;
        }
    }
    if peer_total > files::MAX_TOTAL {
        bail!("Моды от друга слишком большие (больше {} ГБ)", files::MAX_TOTAL >> 30);
    }

    let need = |f: &&PackFile| !current(&f.name).is_some_and(|h| h.eq_ignore_ascii_case(&f.sha1));
    Ok(Plan {
        download: pack.files.iter().filter(need).cloned().collect(),
        from_host: pack.from_host.iter().filter(need).cloned().collect(),
        unavailable: pack
            .unavailable()
            .into_iter()
            .filter(|n| safe_name(n).is_ok() && !seen.contains(&n.to_lowercase()) && current(n).is_none())
            .collect(),
        managed: pack.files.iter().chain(&pack.from_host).map(|f| f.name.clone()).collect(),
    })
}

/// Понятное сообщение о модах, которые не получилось поставить
pub fn failure_message(friend: &str, total: usize, failed: &[(String, String)]) -> String {
    let mut lines: Vec<String> = failed.iter().take(4).map(|(n, why)| format!("{n} — {why}")).collect();
    if failed.len() > 4 {
        lines.push(format!("и ещё {}", failed.len() - 4));
    }
    format!(
        "Не все моды {friend} получены ({} из {total}): {}. Нажмите «Присоединиться» ещё раз — уже полученные моды заново не качаются.",
        failed.len(),
        lines.join("; ")
    )
}

/// Открыть соединение с лаунчером хозяина (для модов от хозяина)
pub type HostConnect = Arc<dyn Fn() -> futures::future::BoxFuture<'static, Result<tokio::net::TcpStream>> + Send + Sync>;

/// Поставить ту же сборку, что у друга. Возвращает сборку, готовую к запуску.
pub async fn apply(
    http: &HttpClient,
    friend_id: &str,
    friend_nick: &str,
    pack: &SharedPack,
    memory_mb: u32,
    host: Option<HostConnect>,
    progress: &(dyn Fn(&str, u64, u64) + Send + Sync),
) -> Result<Instance> {
    // Опись проверяем до того, как что-то создавать
    plan(pack, |_| None)?;

    progress("Готовим сборку друга", 0, 1);
    let mut links = load_links();
    let existing = links.get(friend_id).and_then(|id| store::get(id).ok());
    let mut inst = match existing {
        Some(i) => i,
        None => {
            let name = format!("Сборка {friend_nick}");
            let i = store::create(&name, &pack.mc, pack.loader.clone(), memory_mb, Some("#4f9cff".into()))?;
            links.insert(friend_id.to_string(), i.id.clone());
            save_links(&links)?;
            i
        }
    };

    // Версия игры и загрузчик — как у друга; поменялись — профиль запуска переустановится
    if inst.game_version != pack.mc || inst.loader != pack.loader || inst.loader_version != pack.loader_version {
        inst.game_version = pack.mc.clone();
        inst.loader = pack.loader.clone();
        inst.loader_version = pack.loader_version.clone();
        inst.version_id = None;
        store::save(&inst)?;
    }

    let mods = instance_mods_dir(&inst.id)?;
    std::fs::create_dir_all(&mods)?;
    let todo = {
        let mods = mods.clone();
        tokio::task::spawn_blocking({
            let pack = pack.clone();
            move || {
                plan(&pack, |name| {
                    let p = mods.join(name);
                    p.is_file().then(|| file_sha1(&p)).flatten()
                })
            }
        })
        .await??
    };
    let wanted: HashSet<&str> = todo.managed.iter().map(String::as_str).collect();

    // Убираем то, что ставили раньше по описи, а у друга больше нет
    let previous = load_managed(&inst.id);
    for name in &previous {
        if !wanted.contains(name.as_str()) && safe_name(name).is_ok() {
            let _ = std::fs::remove_file(mods.join(name));
        }
    }

    let total = (todo.download.len() + todo.from_host.len()) as u64;
    let mut failed: Vec<(String, String)> = Vec::new();

    // С Modrinth
    let label = "Скачиваем моды друга";
    progress(label, 0, total);
    let mut done = 0u64;
    // Вместе с Modrinth — моды от хозяина, у которых есть ссылка на CDN CurseForge
    let cf: HashSet<String> = todo.from_host.iter().filter(|f| !f.url.is_empty()).map(|f| f.name.clone()).collect();
    let jobs: Vec<(String, String, PathBuf, VerifiedDownload)> = todo
        .download
        .iter()
        .chain(todo.from_host.iter().filter(|f| !f.url.is_empty()))
        .map(|f| {
            let expected = VerifiedDownload::new().with_sha1(f.sha1.clone()).size_opt(Some(f.size));
            (f.name.clone(), f.url.clone(), mods.join(&f.name), expected)
        })
        .collect();
    let mut stream = futures::stream::iter(jobs.into_iter().map(|(name, url, dest, expected)| {
        let http = http.clone();
        async move { (name, http.download_verified(&url, &dest, expected).await) }
    }))
    .buffer_unordered(8);
    let mut from_cdn = HashSet::new();
    while let Some((name, r)) = stream.next().await {
        match r {
            Ok(()) => {
                if cf.contains(&name) {
                    from_cdn.insert(name);
                }
                done += 1;
            }
            // С CurseForge не вышло — получим от хозяина (счётчик сдвинется там)
            Err(e) if cf.contains(&name) => {
                log::info!("Мод {name} не скачался с CurseForge ({e:#}) — попросим у друга");
            }
            Err(e) => {
                log::warn!("Мод друга {name} не скачан: {e:#}");
                failed.push((name, "не скачался с Modrinth (проверьте интернет)".into()));
                done += 1;
            }
        }
        progress(label, done, total);
    }
    drop(stream);

    // От хозяина: всё, что не с Modrinth и не скачалось с CurseForge
    let peer: Vec<&PackFile> = todo.from_host.iter().filter(|f| !from_cdn.contains(&f.name)).collect();
    if !peer.is_empty() {
        let label = format!("Получаем моды от {friend_nick}");
        progress(&label, done, total);
        let wants: Vec<Want> = peer
            .iter()
            .map(|f| Want {
                name: f.name.clone(),
                sha1: f.sha1.to_lowercase(),
                sha512: f.sha512.clone(),
                size: f.size,
                dest: mods.join(&f.name),
            })
            .collect();
        let stream = match &host {
            Some(connect) => connect().await.map_err(|e| format!("{e:#}")),
            None => Err("друг не открыл мир через лаунчер".to_string()),
        };
        match stream {
            Ok(s) => {
                let base = done;
                let got = files::fetch_all(s, &wants, &|n| progress(&label, base + n as u64, total)).await;
                for (name, why) in &got {
                    log::warn!("Мод {name} от друга не получен: {why}");
                }
                failed.extend(got);
            }
            Err(why) => {
                log::warn!("Нет связи с лаунчером друга: {why}");
                failed.extend(wants.iter().map(|w| (w.name.clone(), format!("нет связи с другом ({why})"))));
            }
        }
    }

    // Этого не передать никак — пусть хоть будет понятно, что делать
    for name in &todo.unavailable {
        failed.push((
            name.clone(),
            format!("лаунчер не может его передать (у друга старая версия лаунчера или файл больше {} МБ) — положите его в папку mods сборки «{}» вручную", files::MAX_FILE >> 20, inst.name),
        ));
    }

    // Список «своих» файлов пишем и при частичной неудаче: при повторе лишнее уберётся правильно
    let managed: Vec<&str> = wanted.into_iter().collect();
    std::fs::write(managed_path(&inst.id)?, serde_json::to_vec_pretty(&managed)?)?;
    if !failed.is_empty() {
        let all = total as usize + todo.unavailable.len();
        bail!(failure_message(friend_nick, all, &failed));
    }
    progress("Готово", 1, 1);
    store::get(&inst.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(c: char, n: usize) -> String {
        std::iter::repeat_n(c, n).collect()
    }

    fn local(name: &str, sha: char, size: u64) -> LocalMod {
        LocalMod { name: name.into(), path: PathBuf::from(name), sha1: h(sha, 40), sha512: h(sha, 128), size }
    }

    #[test]
    fn names_and_urls() {
        assert!(safe_name("sodium-0.6.jar").is_ok());
        assert!(safe_name("../evil.jar").is_err());
        assert!(safe_name("x\\y.jar").is_err());
        assert!(safe_name("readme.txt").is_err());
        assert!(safe_name(".hidden.jar").is_err());
        assert!(trusted_url("https://cdn.modrinth.com/data/AANobbMI/versions/x/sodium.jar"));
        assert!(!trusted_url("https://evil.example/sodium.jar"));
        assert!(!trusted_url("http://cdn.modrinth.com/x.jar"));
    }

    /// Хозяин: Modrinth — ссылкой, CurseForge/свои — от хозяина, служебные моды — никому
    #[test]
    fn classify_splits_sources() {
        let mods = vec![
            local("sodium.jar", 'a', 10),
            local("create-curseforge.jar", 'b', 20),
            local("my-own.jar", 'c', 30),
            local("e4mc-5.0.jar", 'd', 40),
            local(crate::engine::skins::cosmetics::MOD_FILE, 'e', 50),
            local("huge.jar", 'f', files::MAX_FILE + 1),
        ];
        let urls = HashMap::from([(h('a', 40), "https://cdn.modrinth.com/data/x/sodium.jar".to_string())]);
        let (files, from_host, missing, served) = classify(mods, &urls, &HashMap::new());
        assert_eq!(files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["sodium.jar"]);
        assert_eq!(files[0].url, "https://cdn.modrinth.com/data/x/sodium.jar");
        assert_eq!(
            from_host.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
            ["create-curseforge.jar", "my-own.jar"]
        );
        assert!(from_host.iter().all(|f| f.url.is_empty() && f.sha512.is_some()));
        // В missing — все не с Modrinth (для старых гостей), отдавать хозяин будет только из from_host
        assert_eq!(missing, ["create-curseforge.jar", "my-own.jar", "huge.jar"]);
        assert_eq!(served.len(), 2);
        assert!(served.contains_key(&h('b', 40)) && !served.contains_key(&h('f', 40)));

        let pack = SharedPack {
            name: "P".into(),
            mc: "1.20.1".into(),
            loader: Some("forge".into()),
            loader_version: None,
            files,
            missing,
            from_host,
        };
        assert_eq!(pack.unavailable(), ["huge.jar"]);
        // Опись переживает дорогу через сервер (JSON)
        let back: SharedPack = serde_json::from_value(serde_json::to_value(&pack).unwrap()).unwrap();
        assert_eq!(back, pack);
    }

    fn pack_with(files: Vec<PackFile>, from_host: Vec<PackFile>, missing: Vec<&str>) -> SharedPack {
        SharedPack {
            name: "P".into(),
            mc: "1.20.1".into(),
            loader: Some("fabric".into()),
            loader_version: None,
            files,
            missing: missing.into_iter().map(String::from).collect(),
            from_host,
        }
    }

    fn pf(name: &str, sha: char, url: &str) -> PackFile {
        PackFile { name: name.into(), sha1: h(sha, 40), size: 5, url: url.into(), sha512: Some(h(sha, 128)) }
    }

    /// Гость: качаем только недостающее, от хозяина — только from_host
    #[test]
    fn plan_downloads_only_what_is_needed() {
        let pack = pack_with(
            vec![pf("a.jar", 'a', "https://cdn.modrinth.com/a.jar"), pf("b.jar", 'b', "https://cdn.modrinth.com/b.jar")],
            vec![pf("c.jar", 'c', ""), pf("d.jar", 'd', "")],
            vec!["c.jar", "d.jar", "old.jar", "manual.jar"],
        );
        let have = HashMap::from([
            ("a.jar", h('a', 40)),
            ("b.jar", h('0', 40)), // изменился у друга — перекачать
            ("c.jar", h('C', 40)), // тот же хеш в другом регистре — уже есть
            ("manual.jar", h('9', 40)), // гость положил сам
        ]);
        let p = plan(&pack, |n| have.get(n).cloned()).unwrap();
        assert_eq!(p.download.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["b.jar"]);
        assert_eq!(p.from_host.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["d.jar"]);
        assert_eq!(p.unavailable, ["old.jar"]);
        assert_eq!(p.managed, ["a.jar", "b.jar", "c.jar", "d.jar"]);
    }

    /// Старый хозяин (без from_host): всё из missing — недоступно, но не ломает остальное
    #[test]
    fn plan_old_host() {
        let raw = serde_json::json!({
            "name": "P", "mc": "1.20.1", "loader": null, "loaderVersion": null,
            "files": [{ "name": "a.jar", "sha1": h('a', 40), "size": 1, "url": "https://cdn.modrinth.com/a.jar" }],
            "missing": ["cf.jar"]
        });
        let pack: SharedPack = serde_json::from_value(raw).unwrap();
        let p = plan(&pack, |_| None).unwrap();
        assert_eq!(p.download.len(), 1);
        assert!(p.from_host.is_empty());
        assert_eq!(p.unavailable, ["cf.jar"]);
    }

    /// Опасная опись от друга отклоняется целиком
    #[test]
    fn plan_rejects_bad_manifests() {
        let ok = || pf("c.jar", 'c', "");
        let bad = [
            pack_with(vec![pf("a.jar", 'a', "https://evil.example/a.jar")], vec![], vec![]),
            pack_with(vec![], vec![PackFile { name: "../x.jar".into(), ..ok() }], vec![]),
            pack_with(vec![], vec![PackFile { sha512: None, ..ok() }], vec![]),
            pack_with(vec![], vec![PackFile { sha1: "zz".into(), ..ok() }], vec![]),
            pack_with(vec![], vec![PackFile { size: files::MAX_FILE + 1, ..ok() }], vec![]),
            pack_with(vec![], vec![ok(), PackFile { name: "C.JAR".into(), ..ok() }], vec![]),
        ];
        for p in bad {
            assert!(plan(&p, |_| None).is_err(), "{p:?}");
        }
        // Опасное имя в missing просто пропускается
        let p = plan(&pack_with(vec![], vec![ok()], vec!["c.jar", "../evil.jar"]), |_| None).unwrap();
        assert!(p.unavailable.is_empty());
    }

    /// Мод с CurseForge: ссылка на CDN и запасной путь от хозяина; огромный — только с CDN
    #[test]
    fn classify_with_curseforge() {
        let mods = vec![local("create.jar", 'b', 20), local("huge.jar", 'f', files::MAX_FILE + 1), local("own.jar", 'c', 5)];
        let cf = HashMap::from([
            (h('b', 40), "https://edge.forgecdn.net/files/1/2/create.jar".to_string()),
            (h('f', 40), "https://mediafilez.forgecdn.net/files/1/3/huge.jar".to_string()),
            (h('c', 40), "https://evil.example/files/own.jar".to_string()),
        ]);
        let (files, from_host, _, served) = classify(mods, &HashMap::new(), &cf);
        assert!(files.is_empty());
        let got: Vec<(&str, &str)> = from_host.iter().map(|f| (f.name.as_str(), f.url.as_str())).collect();
        assert_eq!(
            got,
            [
                ("create.jar", "https://edge.forgecdn.net/files/1/2/create.jar"),
                ("huge.jar", "https://mediafilez.forgecdn.net/files/1/3/huge.jar"),
                ("own.jar", ""),
            ]
        );
        assert!(served.contains_key(&h('b', 40)) && served.contains_key(&h('c', 40)) && !served.contains_key(&h('f', 40)));
        // Гость принимает такую опись, огромный мод с CDN — тоже
        let pack = pack_with(vec![], from_host, vec![]);
        assert_eq!(plan(&pack, |_| None).unwrap().from_host.len(), 3);
        // А чужую ссылку в from_host — нет
        let bad = pack_with(vec![], vec![pf("x.jar", 'e', "https://evil.example/files/x.jar")], vec![]);
        assert!(plan(&bad, |_| None).is_err());
    }

    /// Ответ сервера про CurseForge принимаем, только если совпали fingerprint, SHA-1 и размер
    #[test]
    fn curseforge_reply_must_match_file() {
        let prints = vec![(777u32, h('a', 40), 10u64), (888u32, h('b', 40), 20u64)];
        let reply = serde_json::json!({ "matches": [
            { "fingerprint": 777, "sha1": h('A', 40), "size": 10, "url": "https://edge.forgecdn.net/files/1/2/a.jar" },
            { "fingerprint": 888, "sha1": h('0', 40), "size": 20, "url": "https://edge.forgecdn.net/files/1/3/b.jar" },
            { "fingerprint": 777, "sha1": h('a', 40), "size": 10, "url": "https://evil.example/a.jar" }
        ]});
        let m = match_curseforge(&prints, &reply);
        assert_eq!(m.len(), 1);
        assert_eq!(m[&h('a', 40)], "https://edge.forgecdn.net/files/1/2/a.jar");
    }

    /// Fingerprint CurseForge не зависит от пробелов и переводов строк
    #[test]
    fn cf_fingerprint_ignores_whitespace() {
        assert_eq!(cf_fingerprint(b"ab c\r\nd\te"), cf_fingerprint(b"abcde"));
        assert_ne!(cf_fingerprint(b"abcde"), cf_fingerprint(b"abcdf"));
        assert_ne!(cf_fingerprint(b""), cf_fingerprint(b"a"));
    }

    #[test]
    fn message_is_readable() {
        let failed: Vec<(String, String)> = (0..6).map(|i| (format!("m{i}.jar"), "нет связи".to_string())).collect();
        let m = failure_message("Liza", 40, &failed);
        assert!(m.contains("6 из 40") && m.contains("m0.jar — нет связи") && m.contains("и ещё 2"));
        assert!(!m.contains("m5.jar"));
    }
}
