//! Косметика игроков Hytpotchi (шапки, крылья, хвосты…): мод Hytpotchi Cosmetics + выбор на сервере.
//!
//! Мод (исходники — mods/cosmetics) вшит в лаунчер — отдельной сборкой под каждую поддержанную
//! версию игры (Fabric и Quilt: 1.16.5–1.21.4 и 26.3; Forge: 1.20.1).
//! Он берёт каталог моделей и что надето у каждого игрока с сервера Hytpotchi
//! (адрес передаётся через -Dhytpotchi.server). Без мода косметику не видно: ванильный клиент
//! умеет рисовать на игроке только скин и плащ.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use sha2::{Digest, Sha256};
use serde_json::{Value, json};
use url::Url;

use crate::engine::accounts::hytpotchi;
use crate::engine::accounts::session::Account;
use crate::engine::core::http::HttpClient;
use crate::engine::core::route::{self, direct_down};
use crate::engine::core::paths::instance_mods_dir;
use crate::engine::profiles::store::Instance;
use crate::secrets::SecretsVault;

const DEFAULT_COSMETICS_SERVER: &str = route::MAIN_SERVER;

/// Сборка мода под загрузчик и версии игры. Загрузчик не запустит игру с модом не той версии
/// (`depends.minecraft` в fabric.mod.json, `versionRange` в mods.toml), поэтому versions — ровно
/// то, что там разрешено.
struct ModBuild {
    loaders: &'static [&'static str],
    versions: &'static [&'static str],
    jar: &'static [u8],
}

/// Quilt запускает моды Fabric (и Fabric API) как свои
const FABRIC: &[&str] = &["fabric", "quilt"];
const FORGE: &[&str] = &["forge"];

/// Собранные моды (mods/cosmetics: README — как собрать и куда положить)
const BUILDS: &[ModBuild] = &[
    ModBuild { loaders: FABRIC, versions: &["26.3"], jar: include_bytes!("../../../resources/hytpotchi-cosmetics.jar") },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.21.4"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.21.4.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.21.2", "1.21.3"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.21.3.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.21", "1.21.1"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.21.1.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.20.5", "1.20.6"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.20.6.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.20.2", "1.20.3", "1.20.4"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.20.4.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.19.4", "1.20", "1.20.1"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.20.1.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.19.3"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.19.3.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.19", "1.19.1", "1.19.2"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.19.2.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.18.2"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.18.2.jar"),
    },
    ModBuild {
        loaders: FABRIC,
        versions: &["1.16.5"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-mc1.16.5.jar"),
    },
    ModBuild {
        loaders: FORGE,
        versions: &["1.20", "1.20.1"],
        jar: include_bytes!("../../../resources/cosmetics/hytpotchi-cosmetics-forge-mc1.20.1.jar"),
    },
];
/// Для сообщений игроку: под какие загрузчики и версии есть мод
pub const SUPPORTED_VERSIONS: &str = "Fabric и Quilt на 1.16.5, 1.18.2–1.21.4 и 26.3, Forge на 1.20.1";
/// Имя файла мода в папке mods сборки
pub const MOD_FILE: &str = "hytpotchi-cosmetics.jar";
const FABRIC_API: &str = "fabric-api";

fn build_for(loader: Option<&str>, game_version: &str) -> Option<&'static ModBuild> {
    let loader = loader?;
    BUILDS.iter().find(|b| b.loaders.contains(&loader) && b.versions.contains(&game_version))
}

/// Можно ли поставить мод в эту сборку
pub fn supported(instance: &Instance) -> bool {
    build_for(instance.loader.as_deref(), &instance.game_version).is_some()
}

/// Поставить (или обновить) мод (и Fabric API — для Fabric и Quilt). true — если мод только что появился.
pub async fn install(http: &HttpClient, instance: &Instance) -> Result<bool> {
    let Some(build) = build_for(instance.loader.as_deref(), &instance.game_version) else {
        bail!("Мода косметики под эту сборку (Minecraft {}) нет", instance.game_version);
    };
    if build.loaders == FABRIC {
        crate::commands::content::ensure_project(http, instance, FABRIC_API).await?;
    }
    // В новой сборке Forge без модов папки mods ещё нет (у Fabric её создаёт установка Fabric API)
    let dir = instance_mods_dir(&instance.id)?;
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(MOD_FILE);
    let existed = path.exists();
    if std::fs::read(&path).ok().as_deref() != Some(build.jar) {
        std::fs::write(&path, build.jar)?;
    }
    Ok(!existed)
}

/// Убрать мод из сборки, где он не подходит (иначе Fabric не запустит игру)
pub fn remove(instance: &Instance) {
    if let Ok(dir) = instance_mods_dir(&instance.id) {
        let _ = std::fs::remove_file(dir.join(MOD_FILE));
    }
}

/// Аргумент JVM с адресом сервера для мода
pub fn jvm_arg(server: &str) -> String {
    format!("-Dhytpotchi.server={}", server.trim_end_matches('/'))
}

/// Аргументы JVM для мода: адрес сервера и системный прокси, если он сейчас отвечает.
/// Java сама не видит прокси Windows, который ставят VPN-программы (v2rayN, Clash…): лаунчер
/// ходит через него, а мод шёл бы напрямую и у части игроков упирался в обрывы соединений с
/// Cloudflare — и не видел косметику других.
pub fn jvm_args(server: &str) -> Vec<String> {
    let mut args = vec![jvm_arg(server)];
    if let Some(proxy) = crate::engine::core::proxy::detect() {
        if crate::engine::core::proxy::Liveness::new(proxy.clone()).alive() {
            args.push(format!("-Dhytpotchi.proxy={}", proxy.url));
        }
    }
    args
}

/// GET к серверу Hytpotchi: короткое ожидание и повторы (см. [`hytpotchi::send_json`])
async fn get_json(http: &HttpClient, url: &str) -> Result<Value> {
    hytpotchi::send_json(http, hytpotchi::GET_TIMEOUT, || {
        http.oneshot.get(url).header(reqwest::header::CONNECTION, "close")
    })
    .await
}

/// Файл с сервера Hytpotchi (текстура модели) — с теми же повторами, что и JSON
async fn get_bytes(http: &HttpClient, url: &str) -> Result<bytes::Bytes> {
    for attempt in 0..3u64 {
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(500 * attempt)).await;
        }
        let request = http.oneshot.get(url).header(reqwest::header::CONNECTION, "close").timeout(hytpotchi::GET_TIMEOUT);
        let resp = match route::send(http, request, true).await {
            Ok(r) => r,
            Err(e) => {
                log::warn!("Сервер Hytpotchi, файл (попытка {}): {e}", attempt + 1);
                http.network_failed();
                continue;
            }
        };
        if !resp.status().is_success() {
            return Err(hytpotchi::server_error(resp).await);
        }
        let from = resp.url().clone();
        match resp.bytes().await {
            Ok(b) => return Ok(b),
            Err(e) => {
                log::warn!("Сервер Hytpotchi, файл оборвался (попытка {}): {e}", attempt + 1);
                route::body_failed(&from);
                http.network_failed();
            }
        }
    }
    bail!("Сервер Hytpotchi недоступен — проверьте интернет")
}

fn cosmetic_cache_root(server: &str) -> Result<PathBuf> {
    let server = server.trim_end_matches('/');
    let key = hex::encode(Sha256::digest(server.as_bytes()));
    let path = crate::engine::core::paths::app_dir()?.join("cache").join("cosmetics").join(key);
    std::fs::create_dir_all(&path).with_context(|| format!("Не удалось создать кэш косметики: {}", path.display()))?;
    Ok(path)
}

fn cosmetic_asset_cache_path(server: &str, path: &str) -> Result<PathBuf> {
    let mut out = cosmetic_cache_root(server)?.join("assets");
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." || !part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')) {
            bail!("Неверный путь к файлу косметики");
        }
        out.push(part);
    }
    Ok(out)
}

fn write_cache(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("У кэша косметики нет родительской папки")?;
    std::fs::create_dir_all(parent)?;
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, bytes)?;
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("Не удалось сохранить кэш косметики: {}", path.display()));
    }
    Ok(())
}

fn avatar_path(server: &str, nick: &str) -> Result<PathBuf> {
    if !(3..=16).contains(&nick.len()) || !nick.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
        bail!("Неверный ник");
    }
    let key = nick.to_ascii_lowercase();
    Ok(cosmetic_cache_root(server)?.join("avatars").join(format!("photo-{key}.webp")))
}

pub fn avatar_cache(server: &str, clear: bool) -> Result<u64> {
    let dir = cosmetic_cache_root(server)?.join("avatars");
    let mut total = 0;
    if dir.is_dir() {
        for item in std::fs::read_dir(dir)? {
            let file = item?;
            let name = file.file_name();
            let name = name.to_string_lossy();
            if !file.file_type()?.is_file() || !name.starts_with("photo-") || !name.ends_with(".webp") { continue; }
            if clear { std::fs::remove_file(file.path())?; } else { total += file.metadata()?.len(); }
        }
    }
    Ok(total)
}

pub async fn avatar_photo(http: &HttpClient, server: &str, nick: &str, cached: bool) -> Result<Option<String>> {
    use base64::Engine as _;
    let path = avatar_path(server,nick)?;
    let key = nick.to_ascii_lowercase();
    let encode = |bytes: &[u8]| format!("data:image/{};base64,{}", if bytes.starts_with(b"GIF") {"gif"} else {"webp"}, base64::engine::general_purpose::STANDARD.encode(bytes));
    if cached {
        return Ok(std::fs::read(path).ok().map(|b| encode(&b)));
    }
    let url = format!("{}/api/avatar/{key}", server.trim_end_matches('/'));
    let mut urls = Vec::new();
    if let Some(site) = route::site_url(&Url::parse(&url)?) {
        urls.push(site.to_string());
    }
    urls.push(url);
    for endpoint in urls {
        let Ok(resp) = http.long.get(endpoint).timeout(Duration::from_secs(20)).send().await else { continue };
        if resp.status() == reqwest::StatusCode::FORBIDDEN {
            let _ = std::fs::remove_file(&path);
            bail!("avatar-private");
        }
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            let _ = std::fs::remove_file(&path);
            return Ok(None);
        }
        if !resp.status().is_success() || resp.content_length().unwrap_or(0) > 524288 { continue; }
        let Ok(bytes) = resp.bytes().await else { continue };
        if bytes.len() > 524288 || !(bytes.starts_with(b"GIF8") || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))) { continue; }
        let _ = write_cache(&path, &bytes);
        return Ok(Some(encode(&bytes)));
    }
    bail!("Не удалось обновить аватарку")
}

fn cached_json(path: &Path) -> Option<Value> {
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn cache_json(path: &Path, value: &Value) {
    match serde_json::to_vec(value) {
        Ok(bytes) => {
            if let Err(e) = write_cache(path, &bytes) {
                log::warn!("Не удалось сохранить кэш косметики: {e}");
            }
        }
        Err(e) => log::warn!("Не удалось сериализовать кэш косметики: {e}"),
    }
}

fn relay_config_path(server: &str) -> Result<PathBuf> {
    Ok(cosmetic_cache_root(server)?.join("relay.json"))
}

fn normalize_relay_base(raw: &str) -> Option<String> {
    let mut url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "/" | "/mojang")
    {
        return None;
    }
    url.set_path("/");
    Some(url.as_str().trim_end_matches('/').to_string())
}

fn cached_relay_base(server: &str) -> Option<String> {
    let raw = std::fs::read_to_string(relay_config_path(server).ok()?).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    normalize_relay_base(v["url"].as_str()?)
}

async fn cache_relay_config(http: &HttpClient, server: &str) {
    if server.trim_end_matches('/') != DEFAULT_COSMETICS_SERVER {
        return;
    }
    let url = format!("{server}/api/mojang-check");
    let response = http
        .oneshot
        .get(url)
        .header(reqwest::header::CONNECTION, "close")
        .timeout(Duration::from_secs(4))
        .send()
        .await;
    let Ok(response) = response else { return };
    if !response.status().is_success() {
        return;
    }
    let Ok(value) = response.json::<Value>().await else { return };
    let Some(raw) = value["url"].as_str() else { return };
    let Some(base) = normalize_relay_base(raw) else { return };
    let Ok(path) = relay_config_path(server) else { return };
    let value = json!({ "url": base });
    cache_json(&path, &value);
}

/// Релей на VPS, если workers.dev ни разу не отвечал (без VPN адрес у Cloudflare не узнать)
const FALLBACK_RELAY: &str = "http://95.170.127.194:8443";

fn relay_file_url(server: &str, path: &str) -> Option<Url> {
    if server.trim_end_matches('/') != DEFAULT_COSMETICS_SERVER {
        return None;
    }
    let base = cached_relay_base(server).unwrap_or_else(|| FALLBACK_RELAY.to_string());
    let mut url = Url::parse(&format!("{base}/cosmetics/file")).ok()?;
    url.query_pairs_mut().append_pair("path", path);
    Some(url)
}

/// Файл с сервера через релей на VPS → SiteLink → Worker (первый запрос ждёт пробуждения связи)
async fn via_relay(http: &HttpClient, server: &str, path: &str) -> Result<bytes::Bytes> {
    let url = relay_file_url(server, path).context("Релей для косметики не настроен")?;
    let response = http
        .long
        .get(url)
        .header(reqwest::header::CONNECTION, "close")
        .timeout(Duration::from_secs(110))
        .send()
        .await
        .context("Релей Hytpotchi недоступен")?;
    if !response.status().is_success() {
        bail!("Релей не отдал косметику {path}: HTTP {}", response.status());
    }
    let bytes = response.bytes().await.context("Ответ релея оборвался")?;
    log::info!("Косметика загружена через релей: {path}");
    Ok(bytes)
}

/// Запрос к серверу (напрямую или, без VPN, через сайт — route.rs); не вышло — последняя попытка
/// через старый путь релея для файлов косметики (http://<VPS>:8443/cosmetics/file)
async fn with_fallback<T>(
    http: &HttpClient,
    server: &str,
    path: &str,
    direct: impl std::future::Future<Output = Result<T>>,
    parse: impl Fn(bytes::Bytes) -> Result<T>,
) -> Result<T> {
    match direct.await {
        Ok(v) => Ok(v),
        Err(direct_error) => {
            if relay_file_url(server, path).is_some() {
                match via_relay(http, server, path).await.and_then(&parse) {
                    Ok(v) => return Ok(v),
                    Err(e) => log::warn!("{e:#}"),
                }
            }
            Err(direct_error)
        }
    }
}

async fn get_cosmetic_json(http: &HttpClient, server: &str, path: &str) -> Result<Value> {
    let url = format!("{}{path}", server.trim_end_matches('/'));
    with_fallback(http, server, path, get_json(http, &url), |b| {
        serde_json::from_slice(&b).context("Ответ релея с косметикой повреждён")
    })
    .await
}

async fn get_cosmetic_bytes(http: &HttpClient, server: &str, path: &str) -> Result<bytes::Bytes> {
    let url = format!("{}{path}", server.trim_end_matches('/'));
    with_fallback(http, server, path, get_bytes(http, &url), Ok).await
}

/// Каталог косметики (модели — для 3D-просмотра в лаунчере). retired=1 — со снятыми с продажи
/// (пометка retired): купившие видят их у себя, в витрине их нет
pub async fn catalog(http: &HttpClient, server: &str) -> Result<Value> {
    let cache = cosmetic_cache_root(server)?.join("catalog.json");
    match get_cosmetic_json(http, server, "/api/cosmetics/catalog?retired=1").await {
        Ok(value) => {
            cache_json(&cache, &value);
            if !direct_down() && cached_relay_base(server).is_none() {
                cache_relay_config(http, server).await;
            }
            Ok(value)
        }
        Err(e) => {
            if let Some(value) = cached_json(&cache) {
                log::warn!("Сервер косметики недоступен, использую сохранённый каталог: {e:#}");
                Ok(value)
            } else {
                Err(e)
            }
        }
    }
}

/// Профиль друга (скин и плащ, что надето, Plus, значки, достижения): GET /api/profile/<ник>/card.
/// Картинки скина и плаща — сразу data: URL, чтобы окну профиля не ходить на сервер самому (без VPN не дойдёт)
pub async fn friend_profile(http: &HttpClient, server: &str, nick: &str) -> Result<Value> {
    use base64::Engine as _;
    if !(3..=16).contains(&nick.len()) || !nick.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        bail!("Ник — от 3 до 16 латинских букв, цифр или _");
    }
    let mut card = get_cosmetic_json(http, server, &format!("/api/profile/{nick}/card")).await?;
    // Адрес текстуры может быть с адресом сайта (SiteLink) — берём только путь /textures/<хеш>
    let texture_path = |raw: &str| raw.find("/textures/").map(|i| raw[i..].to_string()).filter(|p| p[10..].bytes().all(|b| b.is_ascii_alphanumeric()));
    let data_url = |b: &bytes::Bytes| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b));
    if let Some(path) = card["skin"]["url"].as_str().and_then(texture_path) {
        match get_cosmetic_bytes(http, server, &path).await {
            Ok(b) => card["skin"]["url"] = Value::String(data_url(&b)),
            Err(e) => {
                log::warn!("Профиль {nick}: скин не загрузился: {e:#}");
                card["skin"] = Value::Null;
            }
        }
    }
    if let Some(path) = card["cape"].as_str().and_then(texture_path) {
        card["cape"] = match get_cosmetic_bytes(http, server, &path).await {
            Ok(b) => Value::String(data_url(&b)),
            Err(e) => {
                log::warn!("Профиль {nick}: плащ не загрузился: {e:#}");
                Value::Null
            }
        };
    }
    Ok(card)
}

/// Праздничное оформление: {holiday: {id, name, until, countdownTo, sale, gift} | null}
pub async fn holiday(http: &HttpClient, server: &str) -> Result<Value> {
    get_json(http, &format!("{server}/api/holiday")).await
}

/// Подарок праздника аккаунту Hytpotchi: {gift: {item, name} | null, granted}
pub async fn holiday_gift(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account) -> Result<Value> {
    authed(http, vault, account, |c| c.post(format!("{server}/api/holiday/gift")).json(&serde_json::json!({}))).await
}

/// Достижения: отправить заработанные в лаунчере и получить все {achievements: [{id, icon, name, desc, at}], total}
pub async fn achievements(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account, ids: &[String]) -> Result<Value> {
    authed(http, vault, account, |c| c.post(format!("{server}/api/achievements/report")).json(&json!({ "ids": ids }))).await
}

/// «Пригласи друга»: me | enter {code} | device {device, played}; код блогера: promo/me | promo/enter {code}; оценка: rate/me | rate/vote
pub async fn referral(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account, action: &str, body: Value) -> Result<Value> {
    let path = if action == "shop/wallet" || action.starts_with("promo/") || action.starts_with("rate/") || action.starts_with("badges/") || action.starts_with("events/") || action.starts_with("servers/") || action.starts_with("plus/") || action.starts_with("orders/") || action.starts_with("polls/") { action.to_string() } else { format!("referral/{action}") };
    let reply = authed(http, vault, account, |c| c.post(format!("{server}/api/{path}")).json(&body)).await?;
    if action == "plus/avatar" || (action == "plus/design" && body.get("design").is_some()) {
        if let Ok(file) = avatar_path(server, &account.username) {
            let _ = std::fs::remove_file(file);
        }
    }
    Ok(reply)
}

/// Метка этого компьютера для защиты «Пригласи друга» от накрутки: случайная строка, создаётся один раз.
/// Ничего о компьютере в ней нет; сервер хранит только её хеш
pub fn device_id() -> Result<String> {
    let path = crate::engine::core::paths::app_dir()?.join("device-id");
    if let Ok(s) = std::fs::read_to_string(&path) {
        let s = s.trim();
        if s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(s.to_ascii_lowercase());
        }
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&path, &id)?;
    Ok(id)
}

/// Партнёрские серверы для «Главной» (ROADMAP 16): {servers, bot}. Путь — такой, что его пропускает
/// релей, поэтому список виден и без VPN. Последний удачный ответ — в кэше на случай сбоя сети
pub async fn partner_servers(http: &HttpClient, server: &str) -> Result<Value> {
    let cache = cosmetic_cache_root(server)?.join("servers.json");
    match get_cosmetic_json(http, server, "/cosmetics/servers/list.json").await {
        Ok(value) => {
            cache_json(&cache, &value);
            Ok(value)
        }
        Err(e) => cached_json(&cache).ok_or(e),
    }
}

/// Подборка «Рекомендуем» для «Главной» (ROADMAP 12): {picks}. Через релей и с кэшем, как серверы
pub async fn picks(http: &HttpClient, server: &str) -> Result<Value> {
    let cache = cosmetic_cache_root(server)?.join("picks.json");
    match get_cosmetic_json(http, server, "/cosmetics/picks/list.json").await {
        Ok(value) => {
            cache_json(&cache, &value);
            Ok(value)
        }
        Err(e) => cached_json(&cache).ok_or(e),
    }
}

/// События для «Главной» (ROADMAP 37): {events}. Через релей, как и серверы
pub async fn events(http: &HttpClient, server: &str) -> Result<Value> {
    get_cosmetic_json(http, server, "/cosmetics/events/list.json").await
}

/// Картинка события: {type, data} (base64), через релей
pub async fn event_image(http: &HttpClient, server: &str, id: &str) -> Result<Value> {
    if id.len() != 12 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) {
        bail!("Нет такого события");
    }
    get_cosmetic_json(http, server, &format!("/cosmetics/evimg/{id}.json")).await
}

/// Темы лаунчера в магазине (ROADMAP 20): {themes}. Через релей, как и события
pub async fn themes(http: &HttpClient, server: &str) -> Result<Value> {
    get_cosmetic_json(http, server, "/cosmetics/themes/list.json").await
}

/// Фон темы целиком: куски по 512 КБ в base64 (путь пропускает релей)
pub async fn theme_bg(http: &HttpClient, server: &str, id: &str, parts: u32) -> Result<Vec<u8>> {
    use base64::Engine as _;
    let hex = id.strip_prefix("theme_").unwrap_or("");
    if hex.len() != 10 || !hex.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        bail!("Нет такой темы");
    }
    if parts == 0 || parts > 10 {
        bail!("Повреждённый фон темы");
    }
    let mut out = Vec::new();
    for n in 0..parts {
        let v = get_cosmetic_json(http, server, &format!("/cosmetics/themebg/{id}-{n}.json")).await?;
        let data = v.get("data").and_then(|d| d.as_str()).context("Фон темы не найден")?;
        out.extend(base64::engine::general_purpose::STANDARD.decode(data).context("Фон темы повреждён")?);
    }
    Ok(out)
}

/// Картинка партнёрского сервера: {type, data} (base64)
pub async fn partner_server_image(http: &HttpClient, server: &str, id: &str) -> Result<Value> {
    if id.len() != 12 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) {
        bail!("Нет такого сервера");
    }
    get_cosmetic_json(http, server, &format!("/cosmetics/srvimg/{id}.json")).await
}

/// «Играть» на партнёрском сервере — для статистики партнёра. Без VPN — через сайт; не дошло — не страшно
pub async fn partner_server_play(http: &HttpClient, server: &str, id: &str) {
    let url = format!("{}/api/servers/play", server.trim_end_matches('/'));
    let request = http.client.post(url).json(&serde_json::json!({ "id": id })).timeout(Duration::from_secs(5));
    if let Err(e) = route::send(http, request, true).await {
        log::info!("«Играть» на сервере {id} не отправлено: {e}");
    }
}

/// Объявление админов для всех лаунчеров: {announcement: {text, at} | null}
pub async fn announcement(http: &HttpClient, server: &str) -> Result<Value> {
    get_json(http, &format!("{server}/api/announcement")).await
}

/// Путь к 3D-модели из каталога: cosmetics/<id>/<файл>.json — ничего, кроме файлов косметики
fn valid_mesh_path(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    let id_ok = |s: &str| !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
    let file_ok = |s: &str| {
        s.strip_suffix(".json")
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-'))
    };
    parts.len() == 3 && parts[0] == "cosmetics" && id_ok(parts[1]) && file_ok(parts[2])
}

/// Имя текстуры внутри mesh.json: tex<N>.png
fn valid_texture_name(name: &str) -> bool {
    name.strip_prefix("tex")
        .and_then(|n| n.strip_suffix(".png"))
        .is_some_and(|n| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Самая большая текстура модели, которую примем
const MAX_TEXTURE: usize = 4 * 1024 * 1024;

fn inline_png(bytes: &[u8]) -> String {
    use base64::Engine as _;
    format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

/// Просмотр использует пути к кэшу, повторная загрузка модели — содержимое PNG.
/// (интерфейсу нельзя ходить к серверу напрямую)
pub async fn mesh(http: &HttpClient, server: &str, path: &str, inline: bool) -> Result<Value> {
    if !valid_mesh_path(path) {
        bail!("Неверный путь к модели");
    }
    let mesh_cache = cosmetic_asset_cache_path(server, path)?;
    let mesh = if let Some(mesh) = cached_json(&mesh_cache) {
        mesh
    } else {
        let mesh = get_cosmetic_json(http, server, &format!("/{path}")).await?;
        if let Ok(bytes) = serde_json::to_vec(&mesh) {
            if let Err(e) = write_cache(&mesh_cache, &bytes) {
                log::warn!("Не удалось сохранить mesh-кэш {}: {e}", mesh_cache.display());
            }
        }
        mesh
    };
    let dir = path.rsplit_once('/').map(|(d, _)| d).unwrap_or_default();
    let mut textures = Vec::new();
    for name in mesh["textures"].as_array().into_iter().flatten() {
        let name = name.as_str().unwrap_or_default();
        if !valid_texture_name(name) {
            bail!("Неверное имя текстуры в модели");
        }
        let texture_relative = format!("{dir}/{name}");
        let texture_cache = cosmetic_asset_cache_path(server, &texture_relative)?;
        let mut embed = inline;
        let bytes = match std::fs::read(&texture_cache) {
            Ok(bytes) if bytes.len() <= MAX_TEXTURE && bytes.starts_with(b"\x89PNG") => bytes::Bytes::from(bytes),
            _ => {
                let bytes = get_cosmetic_bytes(http, server, &format!("/{texture_relative}")).await?;
                if bytes.len() > MAX_TEXTURE || !bytes.starts_with(b"\x89PNG") {
                    bail!("Текстура модели повреждена");
                }
                if let Err(e) = write_cache(&texture_cache, &bytes) {
                    embed = true;
                    log::warn!("Не удалось сохранить кэш текстуры {}: {e}", texture_cache.display());
                }
                bytes
            }
        };
        if bytes.len() > MAX_TEXTURE || !bytes.starts_with(b"\x89PNG") {
            bail!("Текстура модели повреждена");
        }
        textures.push(if embed {
            inline_png(&bytes)
        } else {
            texture_cache.to_string_lossy().into_owned()
        });
    }
    Ok(json!({ "mesh": mesh, "textures": textures }))
}

/// Что надето у игрока и что он купил
#[derive(Debug, Clone, serde::Serialize)]
pub struct CosmeticsState {
    pub items: Vec<String>,
    pub owned: Vec<String>,
}

fn state(v: &Value) -> CosmeticsState {
    CosmeticsState { items: strings(&v["items"]), owned: strings(&v["owned"]) }
}

/// Что надето у игрока и что куплено
pub async fn selection(http: &HttpClient, server: &str, nick: &str) -> Result<CosmeticsState> {
    let cache = cosmetic_cache_root(server)?.join("players").join(format!("{}.json", hex::encode(Sha256::digest(nick.to_ascii_lowercase().as_bytes()))));
    let path = format!("/api/cosmetics/{}", urlencoding::encode(nick));
    let v = match get_cosmetic_json(http, server, &path).await {
        Ok(value) => {
            cache_json(&cache, &value);
            value
        }
        Err(e) => {
            if let Some(value) = cached_json(&cache) {
                log::warn!("Не удалось обновить косметику игрока {nick}, использую кэш: {e:#}");
                value
            } else {
                return Err(e);
            }
        }
    };
    Ok(state(&v))
}

/// Запрос к серверу от имени аккаунта Hytpotchi (с его токеном). Без VPN — через сайт (route.rs).
/// GET и PUT (статус оплаты, что надето) повторяются при сбое сети; POST — один раз, но с
/// ограниченным ожиданием: повтор мог бы, например, дважды отправить ответ в поддержке.
async fn authed(
    http: &HttpClient,
    vault: &SecretsVault,
    account: &Account,
    req: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
) -> Result<Value> {
    let token = hytpotchi::token(vault, account).await?;
    let build = || req(&http.oneshot).bearer_auth(&token);
    let method = build().build().map(|r| r.method().clone()).unwrap_or(reqwest::Method::POST);
    if method == reqwest::Method::GET || method == reqwest::Method::PUT {
        return hytpotchi::send_json(http, hytpotchi::GET_TIMEOUT, build).await;
    }
    let resp = match route::send(http, build().timeout(std::time::Duration::from_secs(30)), false).await {
        Ok(r) => r,
        Err(e) => {
            http.network_failed();
            log::warn!("Сервер Hytpotchi не ответил: {e}");
            bail!("Сервер Hytpotchi не ответил — проверьте интернет и попробуйте ещё раз");
        }
    };
    if !resp.status().is_success() {
        return Err(hytpotchi::server_error(resp).await);
    }
    let from = resp.url().clone();
    match resp.json().await {
        Ok(v) => Ok(v),
        Err(e) => {
            route::body_failed(&from);
            Err(anyhow::Error::from(e).context("Ответ сервера Hytpotchi оборвался — попробуйте ещё раз"))
        }
    }
}

/// Надеть набор косметики (только владелец аккаунта; платное — только купленное)
pub async fn set_selection(
    http: &HttpClient,
    vault: &SecretsVault,
    server: &str,
    account: &Account,
    chosen: &[String],
) -> Result<CosmeticsState> {
    if chosen.len() > 10 {
        bail!("Можно надеть не больше 10 предметов");
    }
    let url = format!("{server}/api/cosmetics/{}", urlencoding::encode(&account.username));
    let v = authed(http, vault, account, |c| c.put(&url).json(&json!({ "items": chosen }))).await?;
    let cache = cosmetic_cache_root(server)?
        .join("players")
        .join(format!("{}.json", hex::encode(Sha256::digest(account.username.to_ascii_lowercase().as_bytes()))));
    cache_json(&cache, &v);
    Ok(state(&v))
}

/// Начать покупку предмета: сервер создаёт счёт LAVA и отдаёт страницу оплаты
/// `to` — подарок: ник получателя (сервер проверит, что он есть и не заблокирован)
pub async fn buy(
    http: &HttpClient,
    vault: &SecretsVault,
    server: &str,
    account: &Account,
    item: &str,
    to: Option<&str>,
) -> Result<Value> {
    // Цифры — для тем: их id вида theme_a1b2c3d4e5
    if item.is_empty() || item.len() > 32 || !item.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_') {
        bail!("Такого предмета нет");
    }
    let mut body = json!({ "nick": account.username, "item": item });
    if let Some(to) = to.map(str::trim).filter(|t| !t.is_empty()) {
        if to.len() < 3 || to.len() > 16 || !to.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            bail!("Ник получателя — от 3 до 16 латинских букв, цифр или _");
        }
        body["to"] = to.into();
    }
    let v = authed(http, vault, account, |c| c.post(format!("{server}/api/shop/buy")).json(&body)).await?;
    let url = v["url"].as_str().unwrap_or_default();
    // Открываем в браузере только настоящую страницу оплаты
    if !url.starts_with("https://") {
        bail!("Платёжный сервис вернул неверную ссылку");
    }
    Ok(v)
}

/// Статус платежа (сервер заодно перепроверяет его у LAVA) и что теперь куплено
pub async fn payment(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account, id: &str) -> Result<Value> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        bail!("Неверный номер платежа");
    }
    authed(http, vault, account, |c| c.get(format!("{server}/api/shop/payment/{id}"))).await
}

/// Мои покупки и подарки (новые первыми): GET /api/shop/mine
pub async fn purchases(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account) -> Result<Value> {
    authed(http, vault, account, |c| c.get(format!("{server}/api/shop/mine"))).await
}

/// Новые подарки (seen = false) или отметить, что показали (seen = true): /api/shop/gifts
pub async fn new_gifts(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account, seen: bool) -> Result<Value> {
    if seen {
        authed(http, vault, account, |c| c.post(format!("{server}/api/shop/gifts")).json(&json!({}))).await
    } else {
        authed(http, vault, account, |c| c.get(format!("{server}/api/shop/gifts"))).await
    }
}

/// Уведомления игрока (колокольчик): POST /api/account/notices
pub async fn notices(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account) -> Result<Value> {
    authed(http, vault, account, |c| c.post(format!("{server}/api/account/notices")).json(&json!({}))).await
}

/// Отметить прочитанными уведомления до `at` (мс): POST /api/account/notices/read
pub async fn notices_read(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account, at: f64) -> Result<Value> {
    authed(http, vault, account, |c| c.post(format!("{server}/api/account/notices/read")).json(&json!({ "at": at }))).await
}

/// Админка: без ника — проверка доступа ({admin: true} или ошибка «Нет доступа»),
/// с ником — выдать / забрать предметы и вернуть {nick, owned}
pub async fn admin(
    http: &HttpClient,
    vault: &SecretsVault,
    server: &str,
    account: &Account,
    nick: Option<&str>,
    grant: &[String],
    revoke: &[String],
) -> Result<Value> {
    let body = match nick {
        None => json!({}),
        Some(n) => {
            let n = n.trim();
            if !(3..=16).contains(&n.len()) || !n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                bail!("Ник: 3–16 символов, латиница, цифры и _");
            }
            json!({ "nick": n, "grant": grant, "revoke": revoke })
        }
    };
    authed(http, vault, account, |c| c.post(format!("{server}/api/admin/cosmetics")).json(&body)).await
}

/// Вкладка «Админ»: POST /api/admin/<действие>. Действия — латиница и «/» (например sales/save)
pub async fn admin_call(
    http: &HttpClient,
    vault: &SecretsVault,
    server: &str,
    account: &Account,
    action: &str,
    body: Value,
) -> Result<Value> {
    // «-» — для player/link-microsoft
    if action.is_empty() || action.len() > 32 || !action.bytes().all(|b| b.is_ascii_lowercase() || b == b'/' || b == b'-') {
        bail!("Неизвестное действие админки");
    }
    authed(http, vault, account, |c| c.post(format!("{server}/api/admin/{action}")).json(&body)).await
}

/// «Написать админу»: POST /api/support/<status|send|history>
pub async fn support_call(
    http: &HttpClient,
    vault: &SecretsVault,
    server: &str,
    account: &Account,
    action: &str,
    body: Value,
) -> Result<Value> {
    if !matches!(action, "status" | "send" | "history") {
        bail!("Неизвестное действие поддержки");
    }
    authed(http, vault, account, |c| c.post(format!("{server}/api/support/{action}")).json(&body)).await
}

/// «Написать админу» без аккаунта Hytpotchi: в теле — токен Minecraft лицензии (mcToken)
pub async fn support_call_anon(http: &HttpClient, server: &str, action: &str, body: Value) -> Result<Value> {
    if !matches!(action, "status" | "send" | "history") {
        bail!("Неизвестное действие поддержки");
    }
    let request = http.oneshot.post(format!("{server}/api/support/{action}")).json(&body).timeout(std::time::Duration::from_secs(30));
    let resp = route::send(http, request, action != "send")
        .await
        .map_err(|_| {
            http.network_failed();
            anyhow::anyhow!("Сервер Hytpotchi недоступен")
        })?;
    if !resp.status().is_success() {
        return Err(hytpotchi::server_error(resp).await);
    }
    Ok(resp.json().await?)
}

/// Отправить отчёт о вылете. С аккаунтом Hytpotchi — от его имени, иначе анонимно
pub async fn send_crash(
    http: &HttpClient,
    vault: &SecretsVault,
    server: &str,
    account: Option<&Account>,
    report: Value,
) -> Result<Value> {
    let url = format!("{server}/api/crash");
    // Без входа (или токен не нашёлся) — анонимно: сервер примет отчёт и так
    let token = match account {
        Some(a) => hytpotchi::token(vault, a).await.ok(),
        None => None,
    };
    let plain = bytes::Bytes::from(serde_json::to_vec(&report)?);
    // Лог — до 60 КБ, а у части российских провайдеров без VPN соединение с Cloudflare обрывается
    // после ~16 КБ: отчёт не доходил. Сжатый он в 6–8 раз меньше. Повторы — как у остальных запросов.
    let packed = bytes::Bytes::from(gzip(&plain)?);
    let (url, token) = (&url, &token);
    let send = |body: bytes::Bytes, gz: bool| {
        hytpotchi::send_json(http, std::time::Duration::from_secs(30), move || {
            let mut req = http.oneshot.post(url.as_str()).header("content-type", "application/json").body(body.clone());
            if gz {
                req = req.header("content-encoding", "gzip");
            }
            match &token {
                Some(t) => req.bearer_auth(t),
                None => req,
            }
        })
    };
    match send(packed, true).await {
        // Сервер старее 2.6.1 сжатое не понимает — шлём как раньше
        Err(e) if e.to_string().contains("Некорректный JSON") => send(plain, false).await,
        r => r,
    }
}

/// Сжать тело запроса (gzip)
fn gzip(data: &[u8]) -> Result<Vec<u8>> {
    use std::io::Write as _;
    let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    enc.write_all(data)?;
    Ok(enc.finish()?)
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_upload_encodes_png_bytes_not_cache_path() {
        use base64::Engine as _;
        let png = b"\x89PNG\r\n\x1a\n\x00\xff";
        let url = inline_png(png);
        let encoded = url.strip_prefix("data:image/png;base64,").unwrap();
        assert_eq!(base64::engine::general_purpose::STANDARD.decode(encoded).unwrap(), png);
    }

    /// depends.minecraft из fabric.mod.json вшитого jar
    /// Диапазон версий игры из вшитого jar: depends.minecraft (Fabric, "~1.16.5") или
    /// versionRange зависимости minecraft в META-INF/mods.toml (Forge, "[1.20,1.20.2)")
    fn minecraft_range(jar: &[u8], forge: bool) -> String {
        use std::io::Read;
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(jar)).expect("это не jar");
        assert!(zip.by_name("ru/hytpotchi/cosmetics/CosmeticsClient.class").is_ok(), "нет CosmeticsClient");
        let mut text = String::new();
        if forge {
            // Без pack.mcmeta Forge при каждом запуске останавливается на экране предупреждения
            assert!(zip.by_name("pack.mcmeta").is_ok(), "нет pack.mcmeta");
            zip.by_name("META-INF/mods.toml").expect("нет mods.toml").read_to_string(&mut text).unwrap();
            let block = text.split("modId=\"minecraft\"").nth(1).expect("нет зависимости minecraft");
            let line = block.lines().find(|l| l.trim_start().starts_with("versionRange")).expect("нет versionRange");
            return line.split('"').nth(1).unwrap_or_default().to_string();
        }
        zip.by_name("fabric.mod.json").expect("нет fabric.mod.json").read_to_string(&mut text).unwrap();
        let json: Value = serde_json::from_str(&text).unwrap();
        json["depends"]["minecraft"].as_str().unwrap_or_default().to_string()
    }

    /// Диапазон Maven, как в mods.toml: "[1.20,1.20.2)"
    fn maven_range_allows(range: &str, v: &str) -> bool {
        let inner = &range[1..range.len() - 1];
        let (min, max) = inner.split_once(',').unwrap();
        let v = version_key(v);
        let lower = min.is_empty() || if range.starts_with('[') { v >= version_key(min) } else { v > version_key(min) };
        let upper = max.is_empty() || if range.ends_with(']') { v <= version_key(max) } else { v < version_key(max) };
        lower && upper
    }

    fn version_key(v: &str) -> Vec<u64> {
        let mut parts: Vec<u64> = v.split('.').map(|p| p.parse().unwrap()).collect();
        parts.resize(3, 0);
        parts
    }

    /// Разрешает ли диапазон Fabric ("~1.16.5", ">=1.20 <1.20.2") версию игры
    fn range_allows(range: &str, v: &str) -> bool {
        let v = version_key(v);
        range.split_whitespace().all(|cond| {
            if let Some(base) = cond.strip_prefix('~') {
                let b = version_key(base);
                v >= b && v[..2] == b[..2]
            } else if let Some(min) = cond.strip_prefix(">=") {
                v >= version_key(min)
            } else if let Some(max) = cond.strip_prefix('<') {
                v < version_key(max)
            } else {
                v == version_key(cond)
            }
        })
    }

    #[test]
    fn embedded_mods_match_their_versions() {
        // Каждый вшитый мод — ровно под те версии игры, в которые лаунчер его ставит:
        // иначе загрузчик откажется запускать игру
        for build in BUILDS {
            let forge = build.loaders == FORGE;
            let range = minecraft_range(build.jar, forge);
            for v in build.versions {
                let ok = if forge { maven_range_allows(&range, v) } else { range_allows(&range, v) };
                assert!(ok, "мод с minecraft={range} ставится в {v}");
            }
        }
        assert!(range_allows("~1.16.5", "1.16.5") && !range_allows("~1.16.5", "1.17"));
        assert!(range_allows(">=1.20 <1.20.2", "1.20") && !range_allows(">=1.20 <1.20.2", "1.20.2"));
        assert!(maven_range_allows("[1.20,1.20.2)", "1.20.1") && !maven_range_allows("[1.20,1.20.2)", "1.20.2"));
        // Fabric и Quilt — каждая версия от 1.16.5 до 1.21.4 и 26.3
        for v in [
            "1.16.5", "1.18.2", "1.19", "1.19.1", "1.19.2", "1.19.3", "1.19.4", "1.20",
            "1.20.1", "1.20.2", "1.20.3", "1.20.4", "1.20.5", "1.20.6", "1.21", "1.21.1", "1.21.2", "1.21.3", "1.21.4", "26.3",
        ] {
            assert!(build_for(Some("fabric"), v).is_some() && build_for(Some("quilt"), v).is_some(), "{v}");
        }
        for v in ["1.16.4", "1.21.5", "26.2"] {
            assert!(build_for(Some("fabric"), v).is_none(), "{v}");
        }
        // Forge — только 1.20–1.20.1; NeoForge и ванилла — без мода
        assert!(build_for(Some("forge"), "1.20.1").is_some() && build_for(Some("forge"), "1.20").is_some());
        assert!(build_for(Some("forge"), "1.19.2").is_none() && build_for(Some("forge"), "1.21.1").is_none());
        assert!(build_for(Some("neoforge"), "1.20.1").is_none() && build_for(None, "1.20.1").is_none());
        // Сборка Fabric не должна попасть в Forge и наоборот
        assert!(!std::ptr::eq(
            build_for(Some("forge"), "1.20.1").unwrap().jar,
            build_for(Some("fabric"), "1.20.1").unwrap().jar
        ));
        assert_eq!(jvm_arg("https://srv/"), "-Dhytpotchi.server=https://srv");
        let s = state(&json!({"items": ["crown", 5, "halo"], "owned": ["crown"]}));
        assert_eq!(s.items, vec!["crown", "halo"]);
        assert_eq!(s.owned, vec!["crown"]);
        assert!(state(&json!({"items": []})).owned.is_empty(), "старый сервер без owned");
    }

    #[test]
    fn mesh_paths_stay_inside_cosmetics() {
        assert!(valid_mesh_path("cosmetics/jester_hat/mesh.json"));
        assert!(valid_mesh_path("cosmetics/bat_wings/mesh-left.json"));
        for bad in [
            "cosmetics/../secrets.json",
            "api/cosmetics/catalog",
            "cosmetics/x/mesh.png",
            "cosmetics/x/y/mesh.json",
            "cosmetics//mesh.json",
            "https://evil/cosmetics/x/mesh.json",
            "cosmetics/X/mesh.json",
        ] {
            assert!(!valid_mesh_path(bad), "{bad}");
        }
        assert!(valid_texture_name("tex0.png") && valid_texture_name("tex12.png"));
        assert!(!valid_texture_name("../tex0.png") && !valid_texture_name("tex.png") && !valid_texture_name("tex0.jpg"));
    }
}
