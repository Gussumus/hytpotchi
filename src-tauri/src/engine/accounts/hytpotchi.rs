//! Аккаунты Hytpotchi: ник + пароль на сервере Hytpotchi.
//!
//! Ник уникален и совпадает с ником в игре (вход как у офлайн-сервера, UUID из ника).
//! Сервер держит за аккаунтом скин и друзей. В лаунчере хранится только токен сеанса —
//! в зашифрованном хранилище; пароль никуда не сохраняется.

use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::engine::core::http::HttpClient;
use crate::engine::core::settings;
use crate::secrets::SecretsVault;

use super::session::{Account, AccountKind};

#[derive(Debug, Deserialize)]
pub struct ServerUser {
    pub id: String,
    pub nick: String,
}

#[derive(Debug, Deserialize)]
pub struct AuthReply {
    pub token: String,
    pub user: ServerUser,
    /// Код восстановления (при регистрации и восстановлении)
    #[serde(default)]
    pub recovery: Option<String>,
}

pub fn session_key(account_id: &str) -> String {
    format!("hyt-session:{account_id}")
}

pub fn server() -> Result<String> {
    match settings::skin_server() {
        Some(s) => Ok(s),
        None => bail!("Не задан сервер Hytpotchi — укажите его адрес"),
    }
}

/// Текст ошибки из ответа сервера Hytpotchi ({"error": "..."}), иначе — код статуса
pub async fn server_error(resp: reqwest::Response) -> anyhow::Error {
    let status = resp.status();
    let message = resp
        .json::<Value>()
        .await
        .ok()
        .and_then(|v| v["error"].as_str().map(str::to_string))
        .unwrap_or_else(|| format!("ошибка сервера ({status})"));
    anyhow::anyhow!(message)
}

/// POST на сервер Hytpotchi; ошибки сервера приходят понятным текстом
pub async fn post(http: &HttpClient, path: &str, token: Option<&str>, body: Value) -> Result<Value> {
    let server = server()?;
    send_json(http, Duration::from_secs(20), || {
        let req = http.oneshot.post(format!("{server}{path}")).json(&body);
        match token {
            Some(t) => req.bearer_auth(t),
            None => req,
        }
    })
    .await
}

/// Сколько ждать один GET к серверу Hytpotchi (ответы маленькие, со сжатием — меньше 16 КБ)
pub const GET_TIMEOUT: Duration = Duration::from_secs(10);

/**
 * Запрос к серверу Hytpotchi с повторами, ответ — JSON.
 *
 * У части российских провайдеров без VPN соединение с Cloudflare иногда «замерзает»: запрос
 * уходит, а ответа нет. Раньше лаунчер ждал до 30 с и сдавался — косметика и покупки «не
 * прогружались». Теперь каждая попытка ограничена `timeout` и идёт на свежем соединении
 * (`oneshot`), а после сбоя прокси на минуту обходится. Ответ сервера с ошибкой (4xx/5xx)
 * не повторяем — это не сеть.
 */
pub async fn send_json(
    http: &HttpClient,
    timeout: Duration,
    build: impl Fn() -> reqwest::RequestBuilder,
) -> Result<Value> {
    let mut last = None;
    for attempt in 0..3u64 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(500 * attempt)).await;
        }
        let resp = match build().timeout(timeout).send().await {
            Ok(r) => r,
            Err(e) => {
                log::warn!("Сервер Hytpotchi (попытка {}): {}", attempt + 1, error_chain(&e));
                http.network_failed();
                last = Some(e);
                continue;
            }
        };
        if !resp.status().is_success() {
            return Err(server_error(resp).await);
        }
        match resp.json::<Value>().await {
            Ok(v) => return Ok(v),
            Err(e) if e.is_decode() && !e.is_timeout() && e.status().is_none() && !is_body_error(&e) => {
                return Err(anyhow::anyhow!("Сервер Hytpotchi ответил непонятно — обновите лаунчер"));
            }
            Err(e) => {
                log::warn!("Сервер Hytpotchi: ответ оборвался (попытка {}): {}", attempt + 1, error_chain(&e));
                http.network_failed();
                last = Some(e);
            }
        }
    }
    if let Some(e) = last {
        log::warn!("Сервер Hytpotchi недоступен: {}", error_chain(&e));
    }
    bail!("Сервер Hytpotchi недоступен — проверьте интернет")
}

/// Полная цепочка причин ошибки reqwest (в Display он показывает только верхний уровень)
fn error_chain(e: &reqwest::Error) -> String {
    let mut out = e.to_string();
    let mut src = std::error::Error::source(e);
    while let Some(s) = src {
        out.push_str(": ");
        out.push_str(&s.to_string());
        src = s.source();
    }
    out
}

/// Ошибка чтения тела (обрыв/тайм-аут посреди ответа), а не кривой JSON
fn is_body_error(e: &reqwest::Error) -> bool {
    error_chain(e).contains("body")
}

pub async fn register(http: &HttpClient, nick: &str, password: &str) -> Result<AuthReply> {
    let v = post(http, "/api/account/register", None, json!({ "nick": nick, "password": password })).await?;
    Ok(serde_json::from_value(v)?)
}

pub async fn login(http: &HttpClient, nick: &str, password: &str) -> Result<AuthReply> {
    let v = post(http, "/api/account/login", None, json!({ "nick": nick, "password": password })).await?;
    Ok(serde_json::from_value(v)?)
}

pub async fn recover(http: &HttpClient, nick: &str, recovery: &str, password: &str) -> Result<AuthReply> {
    let v = post(
        http,
        "/api/account/recover",
        None,
        json!({ "nick": nick, "recovery": recovery, "password": password }),
    )
    .await?;
    Ok(serde_json::from_value(v)?)
}

/// Токен сеанса аккаунта Hytpotchi (у лицензии — привязанного к ней аккаунта)
pub async fn token(vault: &SecretsVault, account: &Account) -> Result<String> {
    if !account.has_hytpotchi() {
        if account.kind == AccountKind::Microsoft {
            bail!("Лицензия ещё не подключена к Hytpotchi — откройте «Аккаунты»");
        }
        bail!("Это не аккаунт Hytpotchi");
    }
    vault
        .get_secret(&session_key(&account.id))
        .await
        .context("Сеанс не найден — войдите в аккаунт Hytpotchi заново")
}

#[derive(Debug, Deserialize)]
pub struct MicrosoftReply {
    pub token: String,
    pub user: ServerUser,
    /// Аккаунт создан этим входом (ник из игры, без пароля)
    #[serde(default)]
    pub created: bool,
}

/// Лицензия Minecraft для проверки на сервере: токен, UUID профиля (без дефисов) и ник в игре
pub struct McLicense<'a> {
    pub token: &'a str,
    pub uuid: &'a str,
    pub name: &'a str,
}

/**
 * Тело запроса с лицензией: токен Minecraft и, если получилось, подтверждение от релея.
 *
 * Mojang не отвечает серверу Hytpotchi (он на Cloudflare — Mojang блокирует такие запросы), поэтому
 * проверка идёт как у обычных серверов Minecraft: лаунчер сам сообщает Mojang о «входе на сервер»
 * (sessionserver …/join, HTTPS, токен не покидает компьютер), а релей в России спрашивает Mojang
 * hasJoined и подписывает подтверждение. serverId — из hash секрета, секрет уходит только серверу
 * Hytpotchi по HTTPS. Подробно — server/skins/src/mojangproof.ts.
 */
pub async fn license_body(http: &HttpClient, mc: &McLicense<'_>) -> Value {
    let mut body = json!({ "mcToken": mc.token });
    match license_proof(http, mc).await {
        Ok(Some((proof, secret))) => {
            body["proof"] = proof;
            body["secret"] = secret.into();
        }
        Ok(None) => {}
        // Не вышло — сервер попробует проверить токен сам (в тестах и если Mojang его пустит)
        Err(e) => log::warn!("Подтверждение лицензии через релей не получено: {e:#}"),
    }
    body
}

async fn license_proof(http: &HttpClient, mc: &McLicense<'_>) -> Result<Option<(Value, String)>> {
    use sha2::Digest as _;
    let server = server()?;
    let info = http
        .oneshot
        .get(format!("{server}/api/mojang-check"))
        .timeout(GET_TIMEOUT)
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    // Релей не настроен — сервер проверит сам
    let Some(relay) = info["url"].as_str() else { return Ok(None) };
    let mut raw = [0u8; 32];
    getrandom::getrandom(&mut raw).context("Нет случайных чисел")?;
    let secret = hex::encode(raw);
    let hash = hex::encode(sha2::Sha256::digest(secret.as_bytes()));
    let join = http
        .oneshot
        .post("https://sessionserver.mojang.com/session/minecraft/join")
        .json(&json!({ "accessToken": mc.token, "selectedProfile": mc.uuid.replace('-', ""), "serverId": &hash[..40] }))
        .timeout(Duration::from_secs(15))
        .send()
        .await?;
    if !join.status().is_success() {
        bail!("Mojang не принял вход ({}): {}", join.status(), join.text().await.unwrap_or_default());
    }
    let answer = http
        .oneshot
        .post(relay)
        .json(&json!({ "username": mc.name, "hash": hash }))
        .timeout(Duration::from_secs(20))
        .send()
        .await?
        .json::<Value>()
        .await?;
    match answer.get("proof") {
        Some(proof) => Ok(Some((proof.clone(), secret))),
        None => bail!("Релей не подтвердил: {answer}"),
    }
}

/// Админка «Аккаунт его — привязать лицензию»: есть ли лицензия с ником `nick`. Спрашивает релей
/// (Mojang не отвечает серверу на Cloudflare), тот подписывает ответ — сервер проверит подпись.
/// Some(подтверждение) — лицензия есть; Some(null) — такой лицензии нет; None — релей не настроен.
pub async fn license_by_name(http: &HttpClient, nick: &str) -> Result<Option<Value>> {
    let server = server()?;
    let info = http
        .oneshot
        .get(format!("{server}/api/mojang-check"))
        .timeout(GET_TIMEOUT)
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    let Some(relay) = info["url"].as_str() else { return Ok(None) };
    let answer = http
        .oneshot
        .post(format!("{relay}/name"))
        .json(&json!({ "nick": nick }))
        .timeout(Duration::from_secs(20))
        .send()
        .await?
        .json::<Value>()
        .await?;
    if let Some(proof) = answer.get("proof") {
        return Ok(Some(proof.clone()));
    }
    if answer.get("profile").is_some_and(Value::is_null) {
        return Ok(Some(Value::Null));
    }
    bail!("Релей не ответил: {answer}")
}

/// Вход лицензией: сервер проверяет лицензию и отдаёт аккаунт Hytpotchi
/// (свой по UUID лицензии или новый с ником из игры). Ник занят чужим — ошибка с подсказкой.
pub async fn microsoft_login(http: &HttpClient, mc: &McLicense<'_>) -> Result<MicrosoftReply> {
    let body = license_body(http, mc).await;
    let v = post(http, "/api/account/microsoft", None, body).await?;
    Ok(serde_json::from_value(v)?)
}

/// Привязать лицензию к аккаунту Hytpotchi, в который вошли (`token`)
pub async fn link_microsoft(http: &HttpClient, token: &str, mc: &McLicense<'_>) -> Result<ServerUser> {
    let body = license_body(http, mc).await;
    let v = post(http, "/api/account/link-microsoft", Some(token), body).await?;
    Ok(serde_json::from_value(v["user"].clone())?)
}

pub async fn change_password(http: &HttpClient, token: &str, old: &str, new: &str) -> Result<()> {
    post(http, "/api/account/password", Some(token), json!({ "old": old, "password": new })).await?;
    Ok(())
}

/// Выйти на сервере (не страшно, если сервер недоступен — токен всё равно забудем)
pub async fn logout(http: &HttpClient, token: &str) {
    let _ = tokio::time::timeout(
        Duration::from_secs(4),
        post(http, "/api/account/logout", Some(token), json!({})),
    )
    .await;
}
