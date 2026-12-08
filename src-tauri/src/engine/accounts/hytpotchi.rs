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
use crate::engine::core::{route, settings};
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
    // Регистрацию, восстановление и смену пароля нельзя повторять, если запрос уже ушёл:
    // ответ мог потеряться в «замёрзшем» соединении, а повтор получил бы «ник занят» /
    // «неверный код» / «неверный пароль», хотя всё уже прошло.
    let retry_sent = !matches!(path, "/api/account/register" | "/api/account/recover" | "/api/account/password");
    send_json_with(http, Duration::from_secs(20), retry_sent, || {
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
    send_json_with(http, timeout, true, build).await
}

/// Как [`send_json`], но `retry_sent = false` повторяет запрос только если он не ушёл
/// (не удалось соединиться): для действий, которые нельзя выполнить дважды
pub async fn send_json_with(
    http: &HttpClient,
    timeout: Duration,
    retry_sent: bool,
    build: impl Fn() -> reqwest::RequestBuilder,
) -> Result<Value> {
    let mut last = None;
    for attempt in 0..3u64 {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(500 * attempt)).await;
        }
        // Напрямую или, без VPN, через сайт (route.rs)
        let resp = match route::send(http, build().timeout(timeout), retry_sent).await {
            Ok(r) => r,
            Err(e) => {
                log::warn!("Сервер Hytpotchi (попытка {}): {}", attempt + 1, error_chain(&e));
                http.network_failed();
                if !retry_sent && !e.is_connect() {
                    bail!(UNSURE);
                }
                last = Some(e);
                continue;
            }
        };
        if !resp.status().is_success() {
            return Err(server_error(resp).await);
        }
        let from = resp.url().clone();
        match resp.json::<Value>().await {
            Ok(v) => return Ok(v),
            Err(e) if e.is_decode() && !e.is_timeout() && e.status().is_none() && !is_body_error(&e) => {
                return Err(anyhow::anyhow!("Сервер Hytpotchi ответил непонятно — обновите лаунчер"));
            }
            Err(e) => {
                log::warn!("Сервер Hytpotchi: ответ оборвался (попытка {}): {}", attempt + 1, error_chain(&e));
                // Ответ Cloudflare «замёрз» на середине — следующая попытка пойдёт через сайт
                route::body_failed(&from);
                http.network_failed();
                if !retry_sent {
                    bail!(UNSURE);
                }
                last = Some(e);
            }
        }
    }
    if let Some(e) = last {
        log::warn!("Сервер Hytpotchi недоступен: {}", error_chain(&e));
    }
    bail!(UNREACHABLE)
}

/// Ни одна попытка не дошла до сервера (по этому тексту лаунчер узнаёт сбой сети, а не ответ сервера)
pub const UNREACHABLE: &str = "Сервер Hytpotchi недоступен — проверьте интернет";

/// Запрос ушёл, а ответа нет — неизвестно, выполнил ли его сервер
const UNSURE: &str = "Сервер Hytpotchi не ответил — проверьте, прошло ли действие (например, попробуйте войти), и повторите";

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
    // С повторами: одно «замёрзшее» соединение с Cloudflare не должно срывать проверку лицензии
    let info = send_json(http, GET_TIMEOUT, || http.oneshot.get(format!("{server}/api/mojang-check"))).await?;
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
    // С повторами: одно «замёрзшее» соединение с Cloudflare не должно срывать проверку лицензии
    let info = send_json(http, GET_TIMEOUT, || http.oneshot.get(format!("{server}/api/mojang-check"))).await?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Сервер, который принимает запрос и молчит — как «замёрзшее» соединение с Cloudflare
    async fn silent_server() -> (String, Arc<AtomicUsize>) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((sock, _)) = listener.accept().await {
                counter.fetch_add(1, Ordering::SeqCst);
                held.push(sock);
            }
        });
        (format!("http://{addr}"), hits)
    }

    #[tokio::test]
    async fn sent_request_is_not_repeated_when_not_allowed() {
        let http = HttpClient::new().unwrap();
        let (url, hits) = silent_server().await;
        let err = send_json_with(&http, Duration::from_millis(300), false, || http.oneshot.post(&url))
            .await
            .unwrap_err();
        assert_eq!(err.to_string(), UNSURE);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn frozen_request_is_repeated_by_default() {
        let http = HttpClient::new().unwrap();
        let (url, hits) = silent_server().await;
        assert!(send_json(&http, Duration::from_millis(300), || http.oneshot.get(&url)).await.is_err());
        assert_eq!(hits.load(Ordering::SeqCst), 3);
    }
}
