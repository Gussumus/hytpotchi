//! Общие скины: публикация скина аккаунта Hytpotchi на сервер Hytpotchi.
//! Скин для ника принимает только владелец аккаунта с этим ником.

use anyhow::{Result, bail};

use crate::engine::accounts::hytpotchi;
use crate::engine::accounts::session::Account;
use crate::engine::core::http::HttpClient;
use crate::engine::core::route;
use crate::secrets::SecretsVault;


/// Загрузить скин на сервер, чтобы его видели другие игроки
pub async fn publish(
    http: &HttpClient,
    vault: &SecretsVault,
    server: &str,
    account: &Account,
    png: Vec<u8>,
    slim: bool,
) -> Result<()> {
    let token = hytpotchi::token(vault, account).await?;
    let username = account.username.as_str();
    let url = format!(
        "{server}/api/skins/{}?model={}",
        urlencoding::encode(username),
        if slim { "slim" } else { "default" }
    );
    let resp = route::send(
        http,
        http.oneshot
        .put(url)
        .bearer_auth(token)
        .header("content-type", "image/png")
        .body(png)
        .timeout(REQUEST_TIMEOUT),
        true,
    )
    .await
        .map_err(|_| anyhow::anyhow!("Сервер скинов недоступен"))?;
    if !resp.status().is_success() {
        return Err(hytpotchi::server_error(resp).await);
    }
    Ok(())
}

/// Убрать скин с сервера (ник остаётся за вами)
pub async fn unpublish(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account) -> Result<()> {
    let Ok(token) = hytpotchi::token(vault, account).await else {
        return Ok(());
    };
    let username = account.username.as_str();
    let resp = route::send(
        http,
        http.oneshot
        .delete(format!("{server}/api/skins/{}", urlencoding::encode(username)))
        .bearer_auth(token)
        .timeout(REQUEST_TIMEOUT),
        true,
    )
    .await?;
    if !resp.status().is_success() {
        return Err(hytpotchi::server_error(resp).await);
    }
    Ok(())
}

/// Предел ожидания запроса к серверу: соединение с Cloudflare у части провайдеров «замерзает»,
/// и без предела загрузка скина могла висеть бесконечно
const REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// Загрузить свой плащ (только владелец аккаунта)
pub async fn put_cape(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account, png: Vec<u8>) -> Result<()> {
    let token = hytpotchi::token(vault, account).await?;
    let resp = route::send(
        http,
        http.oneshot
        .put(format!("{server}/api/capes/{}", urlencoding::encode(&account.username)))
        .bearer_auth(token)
        .header("content-type", "image/png")
        .body(png)
        .timeout(REQUEST_TIMEOUT),
        true,
    )
    .await
        .map_err(|_| anyhow::anyhow!("Сервер Hytpotchi недоступен"))?;
    if !resp.status().is_success() {
        return Err(hytpotchi::server_error(resp).await);
    }
    Ok(())
}

/// Снять свой плащ
pub async fn delete_cape(http: &HttpClient, vault: &SecretsVault, server: &str, account: &Account) -> Result<()> {
    let token = hytpotchi::token(vault, account).await?;
    let resp = route::send(
        http,
        http.oneshot
        .delete(format!("{server}/api/capes/{}", urlencoding::encode(&account.username)))
        .bearer_auth(token)
        .timeout(REQUEST_TIMEOUT),
        true,
    )
    .await
        .map_err(|_| anyhow::anyhow!("Сервер Hytpotchi недоступен"))?;
    if !resp.status().is_success() {
        return Err(hytpotchi::server_error(resp).await);
    }
    Ok(())
}

/// Проверить, что по адресу отвечает сервер скинов Hytpotchi
pub async fn check(http: &HttpClient, server: &str) -> Result<()> {
    let resp = route::send(
        http,
        http.oneshot
        .get(format!("{server}/"))
        .timeout(REQUEST_TIMEOUT),
        true,
    )
    .await
        .map_err(|_| anyhow::anyhow!("Сервер не отвечает"))?;
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    if body["service"] != "hytpotchi-skins" {
        bail!("По этому адресу не сервер скинов Hytpotchi");
    }
    Ok(())
}
