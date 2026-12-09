//! Команды аккаунтов. Токены во фронтенд не отдаются.

use serde::Serialize;
use tauri::{State, command};

use crate::engine::accounts::hytpotchi;
use crate::engine::accounts::microsoft::MicrosoftAuth;
use crate::engine::accounts::session::{
    Account, AccountKind, AccountStore, new_account, offline_uuid, validate_username,
};
use crate::engine::accounts::vault::{TokenVault, mc_token, store_login};
use crate::engine::core::http::HttpClient;
use crate::secrets::AccountId;

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub id: String,
    pub username: String,
    pub uuid: String,
    pub kind: AccountKind,
    pub active: bool,
    pub skin_url: Option<String>,
    /// Офлайн-скин из библиотеки (data URL) — для аватара
    pub offline_skin: Option<String>,
    /// Id этого скина в библиотеке и его вид (classic | slim) — образы Plus запоминают надетый скин
    pub offline_skin_id: Option<String>,
    pub offline_variant: Option<String>,
    /// Microsoft: ник привязанного аккаунта Hytpotchi (друзья, косметика, поддержка)
    pub hytpotchi: Option<String>,
}

fn view(a: Account, active: &Option<String>) -> AccountView {
    AccountView {
        active: active.as_deref() == Some(a.id.as_str()),
        id: a.id,
        username: a.username,
        uuid: a.uuid,
        kind: a.kind,
        offline_skin: a
            .offline_skin
            .as_deref()
            .and_then(|id| crate::commands::skins::library_skin_bytes(id).ok())
            .map(|b| format!("data:image/png;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, b))),
        offline_skin_id: a.offline_skin.clone(),
        offline_variant: a.offline_variant.clone(),
        skin_url: a.skin_url,
        hytpotchi: a.hytpotchi,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCodeView {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[command]
pub async fn microsoft_auth_start(http: State<'_, HttpClient>) -> CmdResult<DeviceCodeView> {
    let auth = MicrosoftAuth::new(http.inner().clone()).map_err(err)?;
    let d = auth.start_device_flow().await.map_err(err)?;
    Ok(DeviceCodeView {
        device_code: d.device_code,
        user_code: d.user_code,
        verification_uri: d.verification_uri,
        expires_in: d.expires_in,
        interval: d.interval,
    })
}

/// Один опрос входа; `null`, пока пользователь не подтвердил код
#[command]
pub async fn microsoft_auth_poll(
    http: State<'_, HttpClient>,
    vault: State<'_, TokenVault>,
    store: State<'_, AccountStore>,
    device_code: String,
) -> CmdResult<Option<AccountView>> {
    let auth = MicrosoftAuth::new(http.inner().clone()).map_err(err)?;
    let Some(ms) = auth.poll_token(&device_code).await.map_err(err)? else {
        return Ok(None);
    };
    let login = auth.login(ms, None).await.map_err(err)?;
    let skin = login
        .profile
        .skins
        .iter()
        .find(|s| s.state == "ACTIVE")
        .map(|s| s.url.clone());
    let account = store
        .upsert(new_account(&login.profile.name, &login.profile.id, AccountKind::Microsoft, skin))
        .map_err(err)?;
    store_login(&vault, &account.id, &login).await.map_err(err)?;
    // Сразу подключаем Hytpotchi (аккаунт с ником из игры). Не вышло (ник занят, сервер недоступен) —
    // лицензия всё равно добавлена, а подключить можно во вкладке «Аккаунты».
    let account = match connect_microsoft(&http, &vault, &store, &account, &login.mc_access_token).await {
        Ok(a) => a,
        Err(e) => {
            log::warn!("Hytpotchi для лицензии {} не подключён: {e:#}", account.username);
            account
        }
    };
    let (_, active) = store.list();
    Ok(Some(view(account, &active)))
}

/// Сохранить сеанс Hytpotchi у аккаунта Microsoft
async fn save_link(
    vault: &TokenVault,
    store: &AccountStore,
    account: &Account,
    token: String,
    nick: String,
) -> anyhow::Result<Account> {
    vault.set_secret(&hytpotchi::session_key(&account.id), token).await?;
    store.set_hytpotchi(&account.id, Some(nick))
}

/// Вход лицензией на сервер Hytpotchi: свой аккаунт по лицензии или новый с ником из игры
async fn connect_microsoft(
    http: &HttpClient,
    vault: &TokenVault,
    store: &AccountStore,
    account: &Account,
    mc: &str,
) -> anyhow::Result<Account> {
    hytpotchi::server()?;
    let license = hytpotchi::McLicense { token: mc, uuid: &account.uuid, name: &account.username };
    let reply = hytpotchi::microsoft_login(http, &license).await?;
    save_link(vault, store, account, reply.token, reply.user.nick).await
}

fn microsoft_account(store: &AccountStore, account_id: &str) -> Result<Account, String> {
    store
        .get(account_id)
        .filter(|a| a.kind == AccountKind::Microsoft)
        .ok_or_else(|| "Это не аккаунт Microsoft".to_string())
}

/// Подключить Hytpotchi к лицензии автоматически (ник из игры). Ошибка — понятным текстом
/// (например, «ник занят»: тогда привязать к своему аккаунту или написать админу).
#[command]
pub async fn hytpotchi_microsoft_connect(
    http: State<'_, HttpClient>,
    vault: State<'_, TokenVault>,
    store: State<'_, AccountStore>,
    account_id: String,
) -> CmdResult<AccountView> {
    let account = microsoft_account(&store, &account_id)?;
    let mc = mc_token(&http, &vault, &store, &account).await.map_err(err)?;
    let account = connect_microsoft(&http, &vault, &store, &account, &mc).await.map_err(err)?;
    let (_, active) = store.list();
    Ok(view(account, &active))
}

/// Привязать лицензию к своему аккаунту Hytpotchi (ник и пароль от него)
#[command]
pub async fn hytpotchi_microsoft_link(
    http: State<'_, HttpClient>,
    vault: State<'_, TokenVault>,
    store: State<'_, AccountStore>,
    account_id: String,
    nick: String,
    password: String,
) -> CmdResult<AccountView> {
    let account = microsoft_account(&store, &account_id)?;
    let nick = nick.trim().to_string();
    validate_username(&nick).map_err(err)?;
    let mc = mc_token(&http, &vault, &store, &account).await.map_err(err)?;
    // Ник мог обновиться в mc_token — берём свежую запись
    let fresh = store.get(&account_id).unwrap_or_else(|| account.clone());
    let license = hytpotchi::McLicense { token: &mc, uuid: &fresh.uuid, name: &fresh.username };
    let reply = hytpotchi::login(&http, &nick, &password).await.map_err(err)?;
    if let Err(e) = hytpotchi::link_microsoft(&http, &reply.token, &license).await {
        hytpotchi::logout(&http, &reply.token).await;
        return Err(err(e));
    }
    // Старый сеанс лицензии (автоаккаунт) сервер уже закрыл
    let account = save_link(&vault, &store, &account, reply.token, reply.user.nick).await.map_err(err)?;
    let (_, active) = store.list();
    Ok(view(account, &active))
}

/// Отключить Hytpotchi от лицензии в этом лаунчере (на сервере привязка остаётся)
#[command]
pub async fn hytpotchi_microsoft_unlink(
    http: State<'_, HttpClient>,
    vault: State<'_, TokenVault>,
    store: State<'_, AccountStore>,
    account_id: String,
) -> CmdResult<AccountView> {
    let account = microsoft_account(&store, &account_id)?;
    if let Ok(token) = hytpotchi::token(&vault, &account).await {
        hytpotchi::logout(&http, &token).await;
    }
    vault.remove_secret(&hytpotchi::session_key(&account_id)).await.map_err(err)?;
    let account = store.set_hytpotchi(&account_id, None).map_err(err)?;
    let (_, active) = store.list();
    Ok(view(account, &active))
}

#[command]
pub async fn microsoft_refresh_token(
    http: State<'_, HttpClient>,
    vault: State<'_, TokenVault>,
    store: State<'_, AccountStore>,
    account_id: String,
) -> CmdResult<()> {
    let account = store.get(&account_id).ok_or("Аккаунт не найден")?;
    let bundle = vault
        .get_token(&AccountId(account_id.clone()))
        .await
        .map_err(err)?
        .ok_or("Нет сохранённого входа")?;
    let auth = MicrosoftAuth::new(http.inner().clone()).map_err(err)?;
    let ms = auth.refresh(&bundle.ms_refresh_token).await.map_err(err)?;
    let login = auth.login(ms, Some(&bundle.ms_refresh_token)).await.map_err(err)?;
    store_login(&vault, &account.id, &login).await.map_err(err)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HytpotchiAuthView {
    pub account: AccountView,
    /// Код восстановления — показать один раз
    pub recovery: Option<String>,
}

/// Сохранить вход Hytpotchi: аккаунт в списке + токен сеанса в хранилище.
/// `replace` — старый офлайн-аккаунт с тем же ником: забираем его скин и удаляем.
async fn finish_hytpotchi(
    store: &AccountStore,
    vault: &TokenVault,
    reply: hytpotchi::AuthReply,
    replace: Option<String>,
) -> anyhow::Result<HytpotchiAuthView> {
    let nick = reply.user.nick;
    let mut account = new_account(&nick, &offline_uuid(&nick), AccountKind::Hytpotchi, None);
    let old = replace
        .as_deref()
        .and_then(|id| store.get(id))
        .filter(|a| a.kind == AccountKind::Offline);
    if let Some(old) = &old {
        account.offline_skin = old.offline_skin.clone();
        account.offline_variant = old.offline_variant.clone();
    }
    let account = store.upsert(account)?;
    vault.set_secret(&hytpotchi::session_key(&account.id), reply.token).await?;
    if let Some(old) = old {
        store.remove(&old.id)?;
        store.set_active(&account.id)?;
    }
    let (_, active) = store.list();
    Ok(HytpotchiAuthView { account: view(account, &active), recovery: reply.recovery })
}

fn check_password(password: &str) -> anyhow::Result<()> {
    if password.chars().count() < 8 {
        anyhow::bail!("Пароль — минимум 8 символов");
    }
    Ok(())
}

#[command]
pub async fn hytpotchi_register(
    http: State<'_, HttpClient>,
    store: State<'_, AccountStore>,
    vault: State<'_, TokenVault>,
    nick: String,
    password: String,
    replace: Option<String>,
) -> CmdResult<HytpotchiAuthView> {
    let nick = nick.trim().to_string();
    validate_username(&nick).map_err(err)?;
    check_password(&password).map_err(err)?;
    let reply = hytpotchi::register(&http, &nick, &password).await.map_err(err)?;
    finish_hytpotchi(&store, &vault, reply, replace).await.map_err(err)
}

#[command]
pub async fn hytpotchi_login(
    http: State<'_, HttpClient>,
    store: State<'_, AccountStore>,
    vault: State<'_, TokenVault>,
    nick: String,
    password: String,
    replace: Option<String>,
) -> CmdResult<AccountView> {
    let nick = nick.trim().to_string();
    validate_username(&nick).map_err(err)?;
    let reply = hytpotchi::login(&http, &nick, &password).await.map_err(err)?;
    let view = finish_hytpotchi(&store, &vault, reply, replace).await.map_err(err)?;
    Ok(view.account)
}

#[command]
pub async fn hytpotchi_recover(
    http: State<'_, HttpClient>,
    store: State<'_, AccountStore>,
    vault: State<'_, TokenVault>,
    nick: String,
    recovery: String,
    password: String,
) -> CmdResult<HytpotchiAuthView> {
    let nick = nick.trim().to_string();
    validate_username(&nick).map_err(err)?;
    check_password(&password).map_err(err)?;
    let reply = hytpotchi::recover(&http, &nick, recovery.trim(), &password).await.map_err(err)?;
    finish_hytpotchi(&store, &vault, reply, None).await.map_err(err)
}

#[command]
pub async fn hytpotchi_change_password(
    http: State<'_, HttpClient>,
    store: State<'_, AccountStore>,
    vault: State<'_, TokenVault>,
    account_id: String,
    old: String,
    password: String,
) -> CmdResult<()> {
    check_password(&password).map_err(err)?;
    let account = store.get(&account_id).ok_or("Аккаунт не найден")?;
    let token = hytpotchi::token(&vault, &account).await.map_err(err)?;
    hytpotchi::change_password(&http, &token, &old, &password).await.map_err(err)
}

#[command]
pub async fn account_list(store: State<'_, AccountStore>) -> CmdResult<Vec<AccountView>> {
    let (accounts, active) = store.list();
    Ok(accounts.into_iter().map(|a| view(a, &active)).collect())
}

#[command]
pub async fn account_remove(
    http: State<'_, HttpClient>,
    store: State<'_, AccountStore>,
    vault: State<'_, TokenVault>,
    account_id: String,
) -> CmdResult<()> {
    // Аккаунт Hytpotchi (или лицензия с привязкой): выходим на сервере и забываем токен
    if let Some(account) = store.get(&account_id).filter(|a| a.has_hytpotchi()) {
        if let Ok(token) = hytpotchi::token(&vault, &account).await {
            hytpotchi::logout(&http, &token).await;
        }
        vault.remove_secret(&hytpotchi::session_key(&account_id)).await.map_err(err)?;
    }
    vault
        .remove_account(&AccountId(account_id.clone()))
        .await
        .map_err(err)?;
    store.remove(&account_id).map_err(err)
}

#[command]
pub async fn account_set_active(store: State<'_, AccountStore>, account_id: String) -> CmdResult<()> {
    store.set_active(&account_id).map_err(err)
}
