//! «Поделиться сборкой» по коду, «Мои сборки» в аккаунте и ярлык на рабочем столе (ROADMAP 14, 17, 40).
//! Сервер: server/skins/src/packs.ts. Опись и её проверка: engine/profiles/share.rs.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State, command};

use super::content::{identify_unknown, load_index, save_index};
use crate::engine::accounts::hytpotchi::{self, post};
use crate::engine::core::http::HttpClient;
use crate::engine::core::paths::app_dir;
use crate::engine::profiles::share::{self, Manifest};
use crate::engine::profiles::shortcuts::{self, PendingLaunch};
use crate::engine::profiles::store::{self, Instance};
use crate::secrets::SecretsVault;

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

/// Аккаунт Hytpotchi (id) и его токен
pub(super) async fn session(app: &AppHandle) -> CmdResult<(String, String)> {
    let account = crate::engine::friends::friends_account(app).ok_or("Войдите в аккаунт Hytpotchi в разделе «Аккаунты»")?;
    let vault = app.state::<Arc<SecretsVault>>();
    let token = hytpotchi::token(&vault, &account).await.map_err(err)?;
    Ok((account.id, token))
}

pub(super) fn manifest_of(reply: &Value) -> CmdResult<Manifest> {
    let m: Manifest = serde_json::from_value(reply["pack"].clone()).map_err(|_| "Опись сборки повреждена".to_string())?;
    share::check(&m).map_err(err)?;
    Ok(m)
}

// ---------- По коду ----------

/// Собрать опись: интерфейс сначала показывает, что получит друг, и только потом создаёт код
#[command]
pub async fn share_prepare(app: AppHandle, http: State<'_, HttpClient>, instance_id: String) -> CmdResult<Manifest> {
    let (_, token) = session(&app).await?;
    let inst = store::get(&instance_id).map_err(err)?;
    share::build(&http, &inst, Some(&token)).await.map_err(err)
}

#[command]
pub async fn share_create(app: AppHandle, http: State<'_, HttpClient>, instance_id: String, pack: Manifest) -> CmdResult<Value> {
    share::check(&pack).map_err(err)?;
    let (_, token) = session(&app).await?;
    post(&http, "/api/packs/create", Some(&token), json!({ "pack": pack, "source": instance_id })).await.map_err(err)
}

#[command]
pub async fn share_mine(app: AppHandle, http: State<'_, HttpClient>) -> CmdResult<Value> {
    let (_, token) = session(&app).await?;
    post(&http, "/api/packs/mine", Some(&token), json!({})).await.map_err(err)
}

#[command]
pub async fn share_revoke(app: AppHandle, http: State<'_, HttpClient>, code: String) -> CmdResult<Value> {
    let (_, token) = session(&app).await?;
    post(&http, "/api/packs/revoke", Some(&token), json!({ "code": code })).await.map_err(err)
}

#[derive(Serialize)]
pub struct SharedView {
    pub from: String,
    pub rev: u32,
    pub pack: Manifest,
}

/// Посмотреть сборку по коду. Аккаунт не нужен
#[command]
pub async fn share_open(http: State<'_, HttpClient>, code: String) -> CmdResult<SharedView> {
    let reply = post(&http, "/api/packs/get", None, json!({ "code": code })).await.map_err(err)?;
    Ok(SharedView { from: reply["from"].as_str().unwrap_or_default().to_string(), rev: reply["rev"].as_u64().unwrap_or(1) as u32, pack: manifest_of(&reply)? })
}

#[derive(Serialize)]
pub struct ShareInstalled {
    pub instance: Instance,
    pub failed: Vec<String>,
}

async fn install(app: &AppHandle, http: &HttpClient, pack: &Manifest, cloud_id: Option<String>, job: &str) -> CmdResult<ShareInstalled> {
    let progress = |label: &str, done: u64, total: u64| super::friends::emit_pack(app, job, label, done, total);
    let (instance, failed) = share::install(http, pack, cloud_id, &progress).await.map_err(err)?;
    // Опознать моды сразу: без этого не работают обновления и значки
    let mut index = load_index(&instance.id);
    if let Err(e) = identify_unknown(http, &instance.id, &mut index).await {
        log::warn!("Не удалось опознать файлы новой сборки: {e:#}");
    }
    save_index(&instance.id, &index).map_err(err)?;
    Ok(ShareInstalled { instance, failed })
}

/// Поставить сборку, которую игрок только что посмотрел (`share_open`)
#[command]
pub async fn share_install(
    app: AppHandle,
    http: State<'_, HttpClient>,
    code: String,
    from: String,
    rev: u32,
    mut pack: Manifest,
    job: String,
) -> CmdResult<ShareInstalled> {
    let done = install(&app, &http, &pack, None, &job).await?;
    // Не скачавшегося в сборке нет: при обновлении эти файлы предложим как новые
    pack.files.retain(|f| !done.failed.contains(&f.name));
    let rev = if done.failed.is_empty() { rev } else { 0 };
    share::save_origin(&done.instance.id, &share::Origin { code, from, rev, pack }).map_err(err)?;
    Ok(done)
}

// ---------- Мои сборки в аккаунте ----------

/// Что лаунчер помнит об описях каждого аккаунта на этом компьютере
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    enabled: bool,
    /// id записи → подпись отправленной сборки
    sent: BTreeMap<String, String>,
    /// Игрок удалил запись из аккаунта — сами её не возвращаем
    skip: BTreeSet<String>,
}

fn saved_path() -> anyhow::Result<PathBuf> {
    Ok(app_dir()?.join("account-packs.json"))
}

fn load_saved() -> BTreeMap<String, Saved> {
    saved_path()
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|d| serde_json::from_slice(&d).ok())
        .unwrap_or_default()
}

/// Изменить память одного аккаунта. Замок — чтобы отправка и кнопки не затёрли записи друг друга
fn change_saved(account: &str, change: impl FnOnce(&mut Saved)) -> CmdResult<()> {
    static LOCK: parking_lot::Mutex<()> = parking_lot::Mutex::new(());
    let _guard = LOCK.lock();
    let mut all = load_saved();
    change(all.entry(account.to_string()).or_default());
    let path = saved_path().map_err(err)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(tmp, path).map_err(|e| e.to_string())
}

async fn signature(inst: &Instance) -> CmdResult<String> {
    let inst = inst.clone();
    tokio::task::spawn_blocking(move || share::signature(&inst)).await.map_err(|e| e.to_string())
}

fn record_id(inst: &Instance) -> String {
    inst.record_id().to_string()
}

#[derive(Serialize)]
pub struct LibraryView {
    pub enabled: bool,
    /// Записи сервера; у тех, что уже есть на этом компьютере, — `local: true`
    pub packs: Vec<Value>,
}

#[command]
pub async fn library_list(app: AppHandle, http: State<'_, HttpClient>) -> CmdResult<LibraryView> {
    let (account, token) = session(&app).await?;
    let reply = post(&http, "/api/packs/lib/list", Some(&token), json!({})).await.map_err(err)?;
    let local: BTreeSet<String> = store::list().map_err(err)?.iter().map(record_id).collect();
    let packs = reply["packs"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|mut p| {
            let here = p["id"].as_str().is_some_and(|id| local.contains(id));
            p["local"] = here.into();
            p
        })
        .collect();
    Ok(LibraryView { enabled: load_saved().get(&account).is_some_and(|s| s.enabled), packs })
}

#[command]
pub async fn library_set(app: AppHandle, enabled: bool) -> CmdResult<()> {
    let (account, _) = session(&app).await?;
    change_saved(&account, |s| {
        s.enabled = enabled;
        if enabled {
            // Включили заново — отправляем всё, что есть
            s.skip.clear();
            s.sent.clear();
        }
    })
}

/// Отправить изменившиеся сборки. Возвращает, сколько отправлено. Файлы читаем только у изменившихся
#[command]
pub async fn library_sync(app: AppHandle, http: State<'_, HttpClient>) -> CmdResult<u32> {
    // Внутри — подписи сборок, которые не удалось сохранить: пока сборка не изменилась, не читаем её файлы заново
    static RUNNING: std::sync::LazyLock<tokio::sync::Mutex<BTreeMap<String, String>>> = std::sync::LazyLock::new(Default::default);
    let Ok(mut failed) = RUNNING.try_lock() else { return Ok(0) };
    // Включено ли — смотрим до входа: выключенная синхронизация не должна ни ругаться, ни ходить на сервер
    if !load_saved().values().any(|s| s.enabled) {
        return Ok(0);
    }
    let (account, token) = session(&app).await?;
    let mut count = 0;
    let mut list = store::list().map_err(err)?;
    // Сначала уже сохранённые: если место в аккаунте кончилось, их обновления всё равно дойдут
    if let Some(saved) = load_saved().get(&account) {
        list.sort_by_key(|i| !saved.sent.contains_key(&record_id(i)));
    }
    for inst in list {
        let id = record_id(&inst);
        let sign = signature(&inst).await?;
        // Перечитываем каждый раз: пока отправляли прошлую, игрок мог выключить или удалить запись
        let all = load_saved();
        let Some(saved) = all.get(&account).filter(|s| s.enabled) else { break };
        if saved.skip.contains(&id) || saved.sent.get(&id) == Some(&sign) || failed.get(&id) == Some(&sign) {
            continue;
        }
        let pack = match share::build(&http, &inst, Some(&token)).await {
            Ok(p) => p,
            Err(e) => {
                log::warn!("Опись «{}» не собрана: {e:#}", inst.name);
                // Без интернета попробуем в следующий раз
                if !crate::engine::core::http::is_network_error(&e) {
                    failed.insert(id, sign);
                }
                continue;
            }
        };
        if let Err(e) = post(&http, "/api/packs/lib/put", Some(&token), json!({ "id": id, "pack": pack })).await {
            if !crate::engine::core::http::is_network_error(&e) {
                failed.insert(id, sign);
            }
            return Err(err(e));
        }
        change_saved(&account, |s| {
            s.sent.insert(id, sign);
        })?;
        count += 1;
    }
    Ok(count)
}

#[command]
pub async fn library_restore(app: AppHandle, http: State<'_, HttpClient>, id: String, job: String) -> CmdResult<ShareInstalled> {
    let (account, token) = session(&app).await?;
    if store::list().map_err(err)?.iter().any(|i| record_id(i) == id) {
        return Err("Эта сборка уже есть на компьютере".into());
    }
    let reply = post(&http, "/api/packs/lib/get", Some(&token), json!({ "id": id })).await.map_err(err)?;
    let done = install(&app, &http, &manifest_of(&reply)?, Some(id.clone()), &job).await?;
    // Не отправляем обратно: что-то могло не скачаться, и запись в аккаунте стала бы беднее
    let sign = signature(&done.instance).await?;
    change_saved(&account, |s| {
        s.sent.insert(id, sign);
    })?;
    Ok(done)
}

#[command]
pub async fn library_remove(app: AppHandle, http: State<'_, HttpClient>, id: String) -> CmdResult<()> {
    let (account, token) = session(&app).await?;
    post(&http, "/api/packs/lib/remove", Some(&token), json!({ "id": id })).await.map_err(err)?;
    change_saved(&account, |s| {
        s.sent.remove(&id);
        s.skip.insert(id);
    })
}

// ---------- Ярлык ----------

/// Создать ярлык; возвращает имя файла на рабочем столе
#[command]
pub async fn instance_shortcut(id: String) -> CmdResult<String> {
    let inst = store::get(&id).map_err(err)?;
    let path = tokio::task::spawn_blocking(move || shortcuts::create(&inst)).await.map_err(|e| e.to_string())?.map_err(err)?;
    Ok(path.file_stem().unwrap_or_default().to_string_lossy().into_owned())
}

/// Забрать просьбу запустить сборку с ярлыка. Второй раз вернёт None
#[command]
pub fn launch_request(pending: State<'_, PendingLaunch>) -> Option<String> {
    pending.0.lock().take()
}
