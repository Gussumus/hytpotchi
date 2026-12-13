//! Связка аккаунтов и хранилища токенов: получить готовую сессию для запуска

use std::sync::Arc;

use anyhow::{Context, Result, bail};

use crate::engine::accounts::microsoft::MicrosoftAuth;
use crate::engine::accounts::session::{Account, AccountKind, AccountStore};
use crate::engine::core::http::{HttpClient, is_network_error};
use crate::engine::game::pipeline::plan::GameAccount;
use crate::secrets::{AccountId, SecretsVault, TokenBundle};

pub type TokenVault = Arc<SecretsVault>;

/// Сохранить результат входа Microsoft
pub async fn store_login(
    vault: &SecretsVault,
    account_id: &str,
    login: &crate::engine::accounts::microsoft::MinecraftLogin,
) -> Result<()> {
    vault
        .store_token(
            &AccountId(account_id.to_string()),
            TokenBundle {
                ms_refresh_token: login.ms_refresh_token.clone(),
                mc_access_token: login.mc_access_token.clone(),
                mc_expires_at: chrono::Utc::now().timestamp() + login.mc_expires_in as i64,
            },
        )
        .await
}

/// Действующий токен Minecraft аккаунта Microsoft; обновляется, если скоро истечёт
pub async fn mc_token(http: &HttpClient, vault: &SecretsVault, store: &AccountStore, account: &Account) -> Result<String> {
    if account.kind != AccountKind::Microsoft {
        bail!("Это не аккаунт Microsoft");
    }
    let id = AccountId(account.id.clone());
    let bundle = vault
        .get_token(&id)
        .await?
        .context("Нет сохранённого входа — войдите в аккаунт снова")?;

    if bundle.mc_expires_at - chrono::Utc::now().timestamp() > 300 {
        return Ok(bundle.mc_access_token.clone());
    }
    let auth = MicrosoftAuth::new(http.clone())?;
    let ms = auth.refresh(&bundle.ms_refresh_token).await?;
    let login = auth.login(ms, Some(&bundle.ms_refresh_token)).await?;
    store_login(vault, &account.id, &login).await?;
    // Ник мог смениться
    if login.profile.name != account.username {
        let mut updated = account.clone();
        updated.username = login.profile.name.clone();
        let _ = store.upsert(updated);
    }
    Ok(login.mc_access_token)
}

/// Сессия для запуска, переживающая отсутствие сети: если вход Microsoft не обновился из-за связи,
/// играем с прежним токеном (как «офлайн» в официальном лаунчере). `true` — так и вышло
pub async fn launch_session(
    http: &HttpClient,
    vault: &SecretsVault,
    store: &AccountStore,
    account: &Account,
) -> Result<(GameAccount, bool)> {
    match game_session(http, vault, store, account).await {
        Ok(session) => Ok((session, false)),
        Err(e) if account.kind == AccountKind::Microsoft => {
            let cached = vault
                .get_token(&AccountId(account.id.clone()))
                .await?
                .map(|b| b.mc_access_token.clone());
            Ok((offline_session(e, account, cached)?, true))
        }
        Err(e) => Err(e),
    }
}

/// Прежний вход годится только при сбое связи; отказ сервера («сессия истекла») остаётся ошибкой
fn offline_session(e: anyhow::Error, account: &Account, cached_token: Option<String>) -> Result<GameAccount> {
    match cached_token {
        Some(token) if is_network_error(&e) => {
            log::warn!("Вход Microsoft не обновлён (нет связи): {e:#}");
            Ok(GameAccount {
                uuid: account.uuid.clone(),
                username: account.username.clone(),
                access_token: token,
                user_type: "msa".into(),
            })
        }
        _ => Err(e),
    }
}

/// Сессия для запуска игры; токен Minecraft обновляется, если скоро истечёт
pub async fn game_session(
    http: &HttpClient,
    vault: &SecretsVault,
    store: &AccountStore,
    account: &Account,
) -> Result<GameAccount> {
    if account.kind == AccountKind::Offline {
        bail!(
            "Офлайн-аккаунты больше не поддерживаются. Откройте «Аккаунты» и зарегистрируйте ник {} в Hytpotchi — скин сохранится",
            account.username
        );
    }
    if account.kind == AccountKind::Hytpotchi {
        return Ok(GameAccount {
            uuid: account.uuid.clone(),
            username: account.username.clone(),
            access_token: "0".into(),
            user_type: "legacy".into(),
        });
    }

    let token = mc_token(http, vault, store, account).await?;

    Ok(GameAccount {
        uuid: account.uuid.clone(),
        username: account.username.clone(),
        access_token: token,
        user_type: "msa".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account() -> Account {
        serde_json::from_value(serde_json::json!({
            "id": "a", "username": "Steve", "uuid": "0123", "kind": "microsoft", "addedAt": ""
        }))
        .unwrap()
    }

    async fn network_error() -> anyhow::Error {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        drop(listener);
        let http = HttpClient::new().unwrap();
        anyhow::Error::from(http.client.get(url).send().await.unwrap_err()).context("Нет связи с Microsoft")
    }

    #[tokio::test]
    async fn old_login_is_used_only_when_network_is_down() {
        let session = offline_session(network_error().await, &account(), Some("old".into())).unwrap();
        assert_eq!((session.access_token.as_str(), session.username.as_str()), ("old", "Steve"));
        assert!(offline_session(network_error().await, &account(), None).is_err());
        let refused = anyhow::anyhow!("Сессия Microsoft истекла — войдите снова");
        assert!(offline_session(refused, &account(), Some("old".into())).is_err());
    }
}
