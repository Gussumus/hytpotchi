use super::{
    content::{err, load_index, save_index},
    repair,
    studio_advanced::project,
};
use crate::engine::{
    accounts::{hytpotchi, session::AccountStore, vault::TokenVault},
    core::{http::HttpClient, route},
};
use crate::engine::{
    content::mod_version,
    core::paths::*,
    game::GameWatcher,
    profiles::{store, studio_history as history},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    io::Read,
    path::Path,
    sync::{LazyLock, Mutex},
};
use tauri::{State, command};
use tokio::sync::watch;

async fn credentials(store: &AccountStore, vault: &TokenVault) -> Result<String> {
    let account = store.active().context("Войдите в аккаунт Hytpotchi")?;
    hytpotchi::token(vault, &account).await
}

#[command]
pub async fn creator_request(
    http: State<'_, HttpClient>,
    store: State<'_, AccountStore>,
    vault: State<'_, TokenVault>,
    body: Value,
) -> Result<Value, String> {
    let token = credentials(&store, &vault).await.map_err(err)?;
    let url = format!("{}/api/creator", hytpotchi::server().map_err(err)?);
    let can_retry = matches!(body["action"].as_str(), Some("list" | "compatibility" | "testProgress" | "media" | "assistantStatus" | "room.wait"));
    let request = http
        .oneshot
        .post(url)
        .timeout(std::time::Duration::from_secs(
            match body["action"].as_str() {
                Some("submit") => 60,
                Some("assistant") => 40,
                _ => 22,
            },
        ))
        .bearer_auth(token)
        .json(&body);
    // Mutations such as payments must never be resubmitted after a lost response.
    let res = route::send(&http, request, can_retry).await
        .map_err(|_| "Нет связи с сервисом Creator. Обновите список публикаций.".to_owned())?;
    if !res.status().is_success() {
        return Err(err(hytpotchi::server_error(res).await));
    }
    res.json().await.map_err(|e| e.to_string())
}

const PART: u64 = 3 * 1024 * 1024;
const MAX_ARCHIVE: u64 = 512 * 1024 * 1024;

fn resume_download(path: &Path, total: u64) -> Result<(std::fs::File, u64)> {
    use std::io::{Seek, SeekFrom};
    // Windows append-only handles cannot truncate an interrupted part.
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(path)?;
    let len = file.metadata()?.len();
    let done = if len == total {
        total
    } else if len > total {
        // An oversized cache cannot represent an interrupted download of this archive.
        0
    } else {
        len / PART * PART
    };
    if done != len {
        file.set_len(done)?;
    }
    file.seek(SeekFrom::Start(done))?;
    Ok((file, done))
}

fn archive_plan(path: &Path) -> Result<Value> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    ensure!(
        (1..=MAX_ARCHIVE).contains(&size),
        "Нужен непустой архив до 512 МиБ"
    );
    let mut hash = Sha256::new();
    let mut parts = Vec::new();
    let mut buf = vec![0; PART as usize];
    for start in (0..size).step_by(PART as usize) {
        let data = &mut buf[..(size - start).min(PART) as usize];
        file.read_exact(data)?;
        hash.update(&*data);
        parts.push(format!("{:x}", Sha256::digest(&*data)));
    }
    Ok(json!({"size":size,"parts":parts,"digest":format!("{:x}",hash.finalize())}))
}

fn inspect_pack(path: &Path) -> Result<Value> {
    let mut zip=zip::ZipArchive::new(std::fs::File::open(path)?)?;
    let index:Value=serde_json::from_reader(zip.by_name("modrinth.index.json")?)?;
    let mut files=Vec::new();
    let mut external=0u64;
    for f in index["files"].as_array().context("Нет списка файлов")? {
        let bytes=f["fileSize"].as_u64().context("Нет размера")?;
        external+=bytes;
        let source=if f["downloads"][0].as_str().unwrap_or("").contains("forgecdn.net/"){"CurseForge"}else{"Modrinth"};
        files.push(json!({"path":f["path"],"bytes":bytes,"source":source}));
    }
    let mut local=0u64;
    for i in 0..zip.len(){
        let mut entry=zip.by_index(i)?;
        let Some(rel)=entry.name().strip_prefix("overrides/").map(str::to_owned) else {continue};
        local+=entry.size();
        let lower=rel.to_lowercase();
        let mut warning=["password","secret","token","account","credential","session",".pem",".key",".env","webhook"].iter().any(|k|lower.contains(k));
        if entry.size()<=1024*1024 && !lower.ends_with(".zip") && !lower.ends_with(".jar"){
            let mut buf=Vec::new();
            entry.read_to_end(&mut buf)?;
            let text=String::from_utf8_lossy(&buf).to_lowercase();
            warning |= ["password","access_token","accesstoken","api_key","apikey","private key","discord.com/api/webhooks","c:\\users\\","/home/"].iter().any(|k|text.contains(k));
        }
        files.push(json!({"path":rel,"bytes":entry.size(),"source":"Архив","warning":warning}));
    }
    Ok(json!({"files":files,"external":external,"local":local,"size":path.metadata()?.len(),
        "dependencies":index["dependencies"]}))
}

fn mod_differences(path: &Path, dir: &Path, metadata: &mut Value, strict: bool) -> Result<Vec<String>> {
    use crate::engine::profiles::studio_history::reject_link;
    use sha1::{Digest, Sha1};
    use std::collections::{BTreeSet, HashSet};

    let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?)?;
    let index: Value = serde_json::from_reader(
        zip.by_name("modrinth.index.json")?.take(2*1024*1024)
    )?;
    if metadata["review"].is_object() {
        metadata["review"]["dependencies"] = index["dependencies"].clone();
    }
    let excluded: HashSet<_> = metadata["excluded"].as_array().into_iter()
        .flatten().filter_map(Value::as_str).collect();
    let mut expected = BTreeMap::new();
    for file in index["files"].as_array().context("Нет списка файлов")? {
        if let Some(name) = file["path"].as_str().and_then(|p| p.strip_prefix("mods/")) {
            if name.ends_with(".jar") {
                expected.insert(name.to_owned(), (file["fileSize"].as_u64().context("Нет размера файла")?,
                    file["hashes"]["sha1"].as_str().map(str::to_owned)));
            }
        }
    }
    for i in 0..zip.len() {
        let entry = zip.by_index_raw(i)?;
        if let Some(name) = entry.name().strip_prefix("overrides/mods/").filter(|n| n.ends_with(".jar")) {
            expected.insert(name.to_owned(), (entry.size(), None));
        }
    }
    let mut changed = BTreeSet::new();
    let mods = dir.join("minecraft/mods");
    reject_link(&dir.join("minecraft"))?;
    reject_link(&mods)?;
    let exported = path.metadata()?.modified()?;
    if mods.try_exists()? {
        for item in std::fs::read_dir(mods)? {
            let item = item?;
            let name = item.file_name().to_string_lossy().into_owned();
            if !name.ends_with(".jar") || excluded.contains(format!("mods/{name}").as_str())
                || name.eq_ignore_ascii_case(crate::engine::skins::cosmetics::MOD_FILE) {
                continue;
            }
            reject_link(&item.path())?;
            if !item.file_type()?.is_file() { continue; }
            let Some((size, sha)) = expected.remove(&name) else {changed.insert(name); continue};
            let stat = item.metadata()?;
            if size != stat.len() {
                changed.insert(name);
            } else if strict || stat.modified()? > exported {
                let mut actual = Sha1::new();
                std::io::copy(&mut std::fs::File::open(item.path())?, &mut actual)?;
                let original = if let Some(sha) = sha {
                    sha
                } else {
                    let mut hasher = Sha1::new();
                    let mut source = zip.by_name(&format!("overrides/mods/{name}"))?;
                    std::io::copy(&mut source, &mut hasher)?;
                    hex::encode(hasher.finalize())
                };
                if !original.eq_ignore_ascii_case(&hex::encode(actual.finalize())) { changed.insert(name); }
            }
        }
    }
    changed.extend(expected.into_keys());
    Ok(changed.into_iter().collect())
}

fn cached_export(path: &Path, dir: &Path, strict: bool) -> Result<Value> {
    if !path.is_file() {
        return Ok(json!({"cached":false}));
    }
    let mut metadata: Value = serde_json::from_slice(
        &std::fs::read(path.with_extension("json")).context("Пересоберите архив, у копии нет описания")?,
    )?;
    // 3.0.x exports predate the compatibility check. Read the actual loader from
    // the saved index. The version currently selected in Studio can be different.
    let changed = mod_differences(path, dir, &mut metadata, strict)?;
    let stale = !changed.is_empty() || metadata["repairRevision"].as_str() != repair::revision(dir)?.as_deref();
    Ok(json!({"cached":true,"metadata":metadata,"stale":stale,"changedMods":changed}))
}

// Each transfer request addresses the archive or piece by its hash. A repeat is
// safe even after a timeout. No payment or publication request goes via this path.
async fn transfer_request(http: &HttpClient, request: reqwest::RequestBuilder) -> Result<reqwest::Response> {
    for attempt in 0..=2 {
        let copy = request.try_clone().context("Не удалось подготовить передачу архива")?;
        match route::send(http, copy, true).await {
            Ok(response) if response.status().is_success() => return Ok(response),
            Ok(response) if attempt < 2 && matches!(response.status().as_u16(), 408 | 500 | 502 | 503 | 504) => {}
            Ok(response) => return Err(hytpotchi::server_error(response).await),
            Err(_) if attempt == 2 => anyhow::bail!("Связь прервалась. Продолжите передачу с последней сохранённой части."),
            Err(_) => {}
        }
        tokio::time::sleep(std::time::Duration::from_millis(400 << attempt)).await;
    }
    unreachable!()
}

async fn upload_parts(
    http: &HttpClient, base: &str, token: &str, path: &Path,
    mut plan: Value, pause: &Pause, report: &(dyn Fn(u64,u64,&str) + Sync),
) -> Result<Value> {
    use std::io::{Seek, SeekFrom};
    let client = &http.oneshot;
    let timeout = std::time::Duration::from_secs(120);
    let total = plan["size"].as_u64().context("Нет размера архива")?;
    plan["action"] = json!("parts");
    let mut missing = Vec::<u64>::new();
    let mut offset = 0;
    loop {
        if *pause.1.borrow() {
            return Ok(json!({"paused":true}));
        }
        plan["offset"] = json!(offset);
        let status = transfer_request(http,
            client
                .post(base)
                .timeout(timeout)
                .bearer_auth(token)
                .json(&plan),
        )
        .await?
        .json::<Value>()
        .await?;
        missing.extend(serde_json::from_value::<Vec<u64>>(
            status["missing"].clone(),
        )?);
        let Some(next) = status["next"].as_u64() else {
            break;
        };
        ensure!(
            next > offset && next < total.div_ceil(PART),
            "Неверная позиция загрузки"
        );
        offset = next;
    }
    missing.sort_unstable();
    missing.dedup();
    let mut done = total;
    for &i in &missing {
        ensure!(i < total.div_ceil(PART), "Неверный номер части");
        done = done
            .checked_sub((total - i * PART).min(PART))
            .context("Неверный список частей")?;
    }
    let mut file = std::fs::File::open(path)?;
    for i in missing {
        report(done, total, "Отправка");
        if *pause.1.borrow() {
            return Ok(json!({"paused":true}));
        }
        let offset = i * PART;
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = vec![0; (total - offset).min(PART) as usize];
        file.read_exact(&mut bytes)?;
        let hash = plan["parts"][i as usize].as_str().unwrap();
        let len = bytes.len();
        transfer_request(http,
            client
                .put(format!("{base}/files/{hash}/part"))
                .timeout(timeout)
                .bearer_auth(token)
                .body(bytes),
        )
        .await?;
        done += len as u64;
        report(done, total, "Отправка");
    }
    drop(file);
    report(total, total, "Сборка архива");
    if *pause.1.borrow() {
        return Ok(json!({"paused":true}));
    }
    plan["action"] = json!(if total > PART * 16 {
        "queue"
    } else {
        "assemble"
    });
    let started = std::time::Instant::now();
    let result = loop {
        if *pause.1.borrow() {
            return Ok(json!({"paused":true}));
        }
        ensure!(
            started.elapsed().as_secs() < 900,
            "Сервер ещё собирает архив. Продолжите загрузку позже."
        );
        let response = transfer_request(http,
            client
                .post(base)
                .timeout(timeout)
                .bearer_auth(token)
                .json(&plan),
        )
        .await?
        .json::<Value>()
        .await?;
        if response["pending"] != true {
            break response;
        }
        report(total, total, "Сервер собирает архив");
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    };
    ensure!(
        result["digest"] == plan["digest"] && result["size"] == plan["size"],
        "Не совпадает хеш архива"
    );
    Ok(result)
}

#[command]
pub async fn creator_pack(
    app: tauri::AppHandle,
    http: State<'_, HttpClient>,
    store: State<'_, AccountStore>,
    vault: State<'_, TokenVault>,
    watcher: State<'_, GameWatcher>,
    action: String,
    id: String,
    size: Option<u64>,
    digest: Option<String>,
    excluded: Option<Vec<String>>,
) -> Result<Value, String> {
    use sha2::{Digest, Sha256};
    use std::io::Write;
    use tauri::Emitter;
    let run = async {
        let account = store.active().context("Войдите в аккаунт Hytpotchi")?;
        let cache = cache_dir()?.join("creator");
        std::fs::create_dir_all(&cache)?;
        let install = action == "install";
        let key = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(&account.id, &id, install))?)
        );
        let path = cache.join(format!("{key}.mrpack"));
        let manifest = path.with_extension("json");
        if action == "cached" {
            let dir = instance_path(&id)?;
            return tokio::task::spawn_blocking(move || cached_export(&path, &dir, false)).await?;
        }
        let job = format!("creator-{id}");
        let pause = Pause::start(&job)?;
        if action == "finish" {
            let source = path.clone();
            let plan = tokio::task::spawn_blocking(move || archive_plan(&source)).await??;
            ensure!(
                digest.is_some() && plan["digest"].as_str() == digest.as_deref(),
                "Архив изменился"
            );
            std::fs::remove_file(path)?;
            let _ = std::fs::remove_file(manifest);
            return Ok(json!({}));
        }
        let report = |done: u64, total: u64, stage: &str| {
            let _ = app.emit(
                "creator-progress",
                json!({"job":job,"done":done,"total":total,"stage":stage}),
            );
        };
        let token = hytpotchi::token(&vault, &account).await?;
        let base = format!("{}/api/creator", hytpotchi::server()?);
        let timeout = std::time::Duration::from_secs(120);
        let client = &http.oneshot;
        if !install {
            ensure!(
                matches!(action.as_str(), "prepare" | "resume"),
                "Неверное действие"
            );
            let mut exported = None;
            if action == "prepare" {
                let _guard = watcher.begin_prepare(&id).context("Закройте игру")?;
                let (inst, meta) = project(&id)?;
                let excluded = excluded.unwrap_or_default();
                exported = Some(json!({
                    "name":inst.name,"version":meta.version,"description":meta.description,
                    "excluded":excluded,"repairRevision":repair::revision(&instance_path(&id)?)?
                }));
                let temp = tempfile::tempdir_in(&cache)?;
                let file = temp.path().join("export.mrpack");
                crate::engine::profiles::export::export_selected(&http, &inst, &file, &|stage,_,_| report(0,0,stage),Some(&token),excluded.into_iter().collect(),tokio::sync::watch::channel(false).0)
                    .await?;
                let source=file.clone();
                let review=tokio::task::spawn_blocking(move ||inspect_pack(&source)).await??;
                if file.metadata()?.len()>MAX_ARCHIVE {return Ok(json!({"review":review,"cached":false}));}
                if let Some(item)=exported.as_mut(){item["review"]=review;}
                std::fs::rename(file, &path)?;
            }
            let source = path.clone();
            let plan = tokio::task::spawn_blocking(move || archive_plan(&source)).await??;
            let metadata = if let Some(mut item) = exported {
                item["digest"] = plan["digest"].clone();
                let tmp = manifest.with_extension("tmp");
                std::fs::write(&tmp, serde_json::to_vec(&item)?)?;
                std::fs::rename(tmp, &manifest)?;
                item
            } else {
                let source = path.clone();
                let dir = instance_path(&id)?;
                report(0,0,"Сверяем моды с сохранённой копией");
                let mut cached = tokio::task::spawn_blocking(move || cached_export(&source, &dir, true)).await??;
                ensure!(cached["stale"] == false, "Моды или настройки изменились. Пересоберите архив и снова проверьте файлы.");
                let item = cached["metadata"].take();
                ensure!(
                    item["digest"] == plan["digest"],
                    "Копия изменилась. Выполните новый экспорт"
                );
                item
            };
            if action=="prepare" {
                return Ok(json!({"review":metadata["review"],"cached":true,"digest":metadata["digest"]}));
            }
            ensure!(digest.is_some() && digest.as_deref()==metadata["digest"].as_str() && metadata["review"].is_object(),"Сначала проверьте состав архива");
            let mut result = upload_parts(&http, &base, &token, &path, plan, &pause, &report).await?;
            if result["paused"] == true {
                return Ok(result);
            }
            ensure!(
                metadata["repairRevision"].as_str() == repair::revision(&instance_path(&id)?)?.as_deref(),
                "За время загрузки сборка изменилась. Пересоберите архив."
            );
            result["metadata"] = metadata;
            return Ok(result);
        }
        let total = size.context("Не указан размер")?;
        ensure!(
            id.len() == 64
                && id.bytes().all(|c| c.is_ascii_hexdigit())
                && (1..=MAX_ARCHIVE).contains(&total),
            "Неверный архив"
        );
        let (mut file, mut done) = resume_download(&path, total)?;
        while done < total {
            report(done, total, "Скачивание");
            if *pause.1.borrow() {
                return Ok(json!({"paused":true}));
            }
            let mut response = transfer_request(&http,
                client
                    .get(format!("{base}/files/{id}/{}", done / PART))
                    .timeout(timeout)
                    .bearer_auth(&token),
            )
            .await?;
            let expected = (total - done).min(PART) as usize;
            let mut bytes = Vec::with_capacity(expected);
            while let Some(chunk) = response.chunk().await? {
                ensure!(
                    bytes.len() + chunk.len() <= expected,
                    "Часть слишком большая"
                );
                bytes.extend(chunk);
            }
            ensure!(bytes.len() == expected, "Неполная часть архива");
            file.write_all(&bytes)?;
            done += expected as u64;
        }
        drop(file);
        if *pause.1.borrow() {
            return Ok(json!({"paused":true}));
        }
        report(total, total, "Проверка и установка");
        let source = path.clone();
        let plan = tokio::task::spawn_blocking(move || archive_plan(&source)).await??;
        if plan["digest"] != id {
            std::fs::remove_file(path)?;
            anyhow::bail!("Контрольная сумма не совпала. Повторите скачивание")
        }
        let inst =
            crate::engine::content::mrpack::install_mrpack(&http, &path, None, 6144, &|_, _, _| {})
                .await?;
        let _ = std::fs::remove_file(path);
        Ok(json!({"name":inst.name}))
    };
    run.await.map_err(err)
}

static JOBS: LazyLock<Mutex<HashMap<String, watch::Sender<bool>>>> =
    LazyLock::new(Default::default);
pub(crate) struct Pause(String, watch::Receiver<bool>);
impl Pause {
    pub(crate) fn start(job: &str) -> Result<Self> {
        let mut jobs = JOBS.lock().unwrap();
        ensure!(!jobs.contains_key(job), "Установка уже идёт");
        let (tx, rx) = watch::channel(false);
        jobs.insert(job.into(), tx);
        Ok(Self(job.into(), rx))
    }
    pub(crate) async fn ready(&self) {
        let mut receiver = self.1.clone();
        let _ = receiver.wait_for(|paused| !*paused).await;
    }
}
impl Drop for Pause {
    fn drop(&mut self) {
        JOBS.lock().unwrap().remove(&self.0);
    }
}
#[command]
pub fn pack_pause(job: String, paused: bool) -> Result<(), String> {
    JOBS.lock()
        .unwrap()
        .get(&job)
        .ok_or("Загрузка уже завершилась")?
        .send(paused)
        .map_err(|e| e.to_string())
}

fn trial_files(src: &Path, dst: &Path) -> Result<()> {
    for folder in [
        "mods",
        "config",
        "defaultconfigs",
        "kubejs",
        "resourcepacks",
        "shaderpacks",
        "scripts",
        "global_packs",
        "datapacks",
        "patchouli_books",
    ] {
        let from = src.join(folder);
        history::reject_link(&from)?;
        if from.try_exists()? {
            ensure!(from.is_dir(), "Вместо папки найден файл");
            history::copy_tree(&from, &dst.join(folder))?
        }
    }
    Ok(())
}

#[command]
pub async fn studio_trial(
    watcher: State<'_, GameWatcher>,
    instance_id: String,
) -> Result<store::Instance, String> {
    let _guard = watcher.begin_prepare(&instance_id).ok_or("Закройте игру")?;
    let make = || -> Result<store::Instance> {
        let (mut inst, meta) = project(&instance_id)?;
        inst.id = uuid::Uuid::new_v4().to_string();
        inst.name = format!("Тест · {}", inst.name.chars().take(41).collect::<String>());
        inst.cover = None;
        inst.pinned = false;
        // Копия — своя сборка: чужую запись в аккаунте не трогает
        inst.cloud_id = None;
        inst.group = None;
        inst.last_played = None;
        inst.playtime_secs = 0;
        inst.created_at = chrono::Utc::now().to_rfc3339();
        let root = instance_path(&inst.id)?;
        std::fs::create_dir(&root)?;
        let result = (|| -> Result<()> {
            let dst = instance_game_dir(&inst.id)?;
            std::fs::create_dir(&dst)?;
            trial_files(&instance_game_dir(&instance_id)?, &dst)?;
            save_index(&inst.id, &load_index(&instance_id))?;
            if let Some(game) = meta.game {
                std::fs::write(
                    dst.join("options.txt"),
                    super::super::engine::profiles::studio::apply_options("", &game),
                )?;
            }
            store::save(&inst)
        })();
        if let Err(e) = result {
            let _ = std::fs::remove_dir_all(root);
            return Err(e);
        }
        Ok(inst)
    };
    make().map_err(err)
}

fn entry<R: Read + std::io::Seek>(zip: &mut zip::ZipArchive<R>, name: &str) -> Option<Vec<u8>> {
    let mut f = zip.by_name(name).ok()?;
    if f.size() > 1024 * 1024 {
        return None;
    }
    let mut bytes = Vec::new();
    f.read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

#[command]
pub async fn studio_icons(
    instance_id: String,
    items: Vec<String>,
) -> Result<BTreeMap<String, String>, String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let (inst, _) = project(&instance_id).map_err(err)?;
    let mut result = BTreeMap::new();
    let mut files = vec![version_jar_path(&inst.game_version).map_err(err)?];
    for e in std::fs::read_dir(instance_mods_dir(&instance_id).map_err(err)?)
        .into_iter()
        .flatten()
        .flatten()
    {
        if e.path().extension().is_some_and(|x| x == "jar")
            && history::reject_link(&e.path()).is_ok()
        {
            files.push(e.path())
        }
    }
    let mut pending: Vec<_> = items
        .into_iter()
        .take(128)
        .filter(|s| s.len() < 160 && s.contains(':') && !s.contains(".."))
        .collect();
    for file in files {
        if pending.is_empty() {
            break;
        }
        let Ok(f) = std::fs::File::open(file) else {
            continue;
        };
        let Ok(mut zip) = zip::ZipArchive::new(f) else {
            continue;
        };
        pending.retain(|id| {
            let (ns, item) = id.split_once(':').unwrap();
            for dir in ["item", "block", "items", "blocks"] {
                if let Some(png) =
                    entry(&mut zip, &format!("assets/{ns}/textures/{dir}/{item}.png"))
                {
                    if png.starts_with(b"\x89PNG") && png.len() < 128 * 1024 {
                        result.insert(
                            id.clone(),
                            format!("data:image/png;base64,{}", STANDARD.encode(png)),
                        );
                        return false;
                    }
                }
            }
            true
        });
    }
    Ok(result)
}

/// Как мод относится к другому моду
#[derive(Clone, Copy, PartialEq, Debug)]
enum Rule {
    /// Без него игра не запустится
    Needs,
    /// Может и не стоять, но если стоит — версия должна подойти
    Fits,
    /// Вместе с ним игра не запустится
    Breaks,
    /// Загрузчик только предупреждает
    Warns,
}

#[derive(Default)]
struct Mod {
    nested: bool,
    /// Описание Forge и NeoForge (mods.toml), а не Fabric и Quilt
    toml: bool,
    id: String,
    version: String,
    license: String,
    rules: Vec<(String, String, Rule)>,
    /// Какие моды он заменяет собой. Без версии — у замены та же, что у мода
    provides: Vec<(String, Option<String>)>,
}
fn string(v: &Value) -> String {
    v.as_str().unwrap_or_default().into()
}
fn parse(v: &Value) -> Vec<Mod> {
    let license = if let Some(a) = v["license"].as_array() {
        a.iter().map(string).collect::<Vec<_>>().join(" OR ")
    } else {
        string(&v["license"])
    };
    if let Some(mods) = v["mods"].as_array() {
        return mods
            .iter()
            .map(|m| {
                let id = string(&m["modId"]);
                let mut rules = vec![];
                for d in v["dependencies"][&id].as_array().into_iter().flatten() {
                    if d["side"] == "SERVER" {
                        continue;
                    }
                    let rule = match string(&d["type"]).to_lowercase().as_str() {
                        "incompatible" => Rule::Breaks,
                        "discouraged" => Rule::Warns,
                        "optional" => Rule::Fits,
                        "" if d["mandatory"] == false => Rule::Fits,
                        _ => Rule::Needs,
                    };
                    rules.push((string(&d["modId"]), string(&d["versionRange"]), rule))
                }
                Mod {
                    toml: true,
                    id,
                    version: string(&m["version"]),
                    rules,
                    license: license.clone(),
                    ..Default::default()
                }
            })
            .collect();
    }
    let quilt = !v["quilt_loader"].is_null();
    let data = if quilt { &v["quilt_loader"] } else { v };
    let mut m = Mod {
        id: string(&data["id"]),
        version: string(&data["version"]),
        license,
        ..Default::default()
    };
    if quilt {
        let l = &data["metadata"]["license"];
        m.license = if l.is_object() {
            string(&l["id"])
        } else {
            string(l)
        }
    }
    // Quilt может назвать мод вместе с группой: org.quiltmc:quilt_loader
    let short = |v: &Value| string(v).rsplit(':').next().unwrap_or_default().to_string();
    for p in data["provides"].as_array().into_iter().flatten() {
        m.provides.push(if p.is_string() {
            (short(p), None)
        } else {
            (short(&p["id"]), p["version"].as_str().map(String::from))
        })
    }
    if v["environment"] == "server" {
        return vec![m];
    }
    for (key, rule) in [("depends", Rule::Needs), ("breaks", Rule::Breaks), ("conflicts", Rule::Warns)] {
        for (id, range) in data[key].as_object().into_iter().flatten() {
            let range = if let Some(a) = range.as_array() {
                a.iter().map(string).collect::<Vec<_>>().join(" || ")
            } else {
                string(range)
            };
            m.rules.push((id.clone(), range, rule))
        }
        for d in data[key].as_array().into_iter().flatten() {
            let id = short(if d.is_string() { d } else { &d["id"] });
            // Списки «любой из» и условия «кроме» проверить нельзя — не выдумываем проблем
            if id.is_empty() || !d["unless"].is_null() {
                continue;
            }
            let rule = if rule == Rule::Needs && d["optional"] == true { Rule::Fits } else { rule };
            // Номер без знака у Quilt значит «эта или новее»
            let mut range = string(&d["versions"]);
            if range.starts_with(|c: char| c.is_ascii_digit()) && !range.contains([' ', 'x', '*']) {
                range.insert(0, '^');
            }
            m.rules.push((id, range, rule))
        }
    }
    vec![m]
}
fn metadata(path: &Path, loader: &str) -> Result<Vec<Mod>> {
    read_mods(
        std::io::BufReader::new(std::fs::File::open(path)?),
        loader,
        0,
        &mut (64 * 1024 * 1024),
    )
}
fn read_mods<R: Read + std::io::Seek>(
    source: R,
    loader: &str,
    depth: usize,
    budget: &mut u64,
) -> Result<Vec<Mod>> {
    let mut zip = zip::ZipArchive::new(source)?;
    // Универсальный мод описан для всех сразу: берём описание, которое прочтёт этот загрузчик
    const FABRIC: &str = "fabric.mod.json";
    const QUILT: &str = "quilt.mod.json";
    const FORGE: &str = "META-INF/mods.toml";
    const NEOFORGE: &str = "META-INF/neoforge.mods.toml";
    let formats = match loader {
        "quilt" => [QUILT, FABRIC, NEOFORGE, FORGE],
        "neoforge" => [NEOFORGE, FORGE, FABRIC, QUILT],
        "forge" => [FORGE, NEOFORGE, FABRIC, QUILT],
        _ => [FABRIC, QUILT, NEOFORGE, FORGE],
    };
    for name in formats {
        if let Some(bytes) = entry(&mut zip, name) {
            let v: Value = if name.ends_with("toml") {
                serde_json::to_value(toml::from_str::<toml::Value>(std::str::from_utf8(&bytes)?)?)?
            } else {
                serde_json::from_slice(&bytes)?
            };
            let mut mods = parse(&v);
            for m in &mut mods {
                m.nested = depth > 0;
                if m.version == "${file.jarVersion}" {
                    m.version = entry(&mut zip, "META-INF/MANIFEST.MF")
                        .and_then(|b| String::from_utf8(b).ok())
                        .and_then(|s| {
                            s.lines().find_map(|l| {
                                l.strip_prefix("Implementation-Version: ").map(String::from)
                            })
                        })
                        .unwrap_or_default();
                }
            }
            ensure!(
                !mods.is_empty() && mods.iter().all(|m| !m.id.is_empty()),
                "Нет ID мода"
            );
            let listed = v["jars"].as_array().or(v["quilt_loader"]["jars"].as_array());
            let listed = listed.into_iter().flatten().map(|j| string(if j.is_string() { j } else { &j["file"] })).collect();
            mods.extend(read_nested(&mut zip, listed, loader, depth, budget)?);
            return Ok(mods);
        }
    }
    // Kotlin for Forge и Connector сами себя не описывают: мод лежит внутри
    let mods = read_nested(&mut zip, vec![], loader, depth, budget)?;
    ensure!(!mods.is_empty(), "Метаданные не найдены");
    Ok(mods)
}

/// Моды внутри мода: перечисленные в описании и лежащие в META-INF/jarjar
fn read_nested<R: Read + std::io::Seek>(
    zip: &mut zip::ZipArchive<R>,
    mut files: Vec<String>,
    loader: &str,
    depth: usize,
    budget: &mut u64,
) -> Result<Vec<Mod>> {
    let mut mods = vec![];
    if depth >= 3 {
        return Ok(mods);
    }
    // Список бывает неполным (Connector) и может указывать в другую папку (META-INF/jars)
    if let Some(index) = entry(zip, "META-INF/jarjar/metadata.json").and_then(|raw| serde_json::from_slice::<Value>(&raw).ok()) {
        files.extend(index["jars"].as_array().into_iter().flatten().map(|j| string(&j["path"])));
    }
    files.extend(zip.file_names().filter(|n| n.starts_with("META-INF/jarjar/")).map(String::from));
    files.sort();
    files.dedup();
    for file in files.iter().filter(|f| f.ends_with(".jar")) {
        // Не нашлось или слишком большое — остальное всё равно прочтём
        let Ok(reader) = zip.by_name(file) else { continue };
        if reader.size() > *budget {
            continue;
        }
        let mut data = Vec::new();
        reader.take(*budget + 1).read_to_end(&mut data)?;
        *budget = budget
            .checked_sub(data.len() as u64)
            .context("Слишком много вложенных данных")?;
        if let Ok(other) = read_mods(std::io::Cursor::new(data), loader, depth + 1, budget) {
            mods.extend(other)
        }
    }
    Ok(mods)
}
/// Версии, которые Forge и NeoForge засчитывают вдобавок к настоящим: моды для 1.21 работают и на 1.21.1.
/// Взято из VersionSupportMatrix самих загрузчиков
fn also_counts(game: &str, id: &str) -> Option<&'static str> {
    Some(match (game, id) {
        ("1.19.2", "minecraft") => "1.19.1",
        ("1.19.2", "forge") => "42.0.9",
        ("1.20.1", "forge") => "47.1.79",
        ("1.21.1", "minecraft") => "1.21",
        ("1.21.1", "forge") => "51.0.33",
        ("1.21.1", "neoforge") => "21.0.166",
        ("1.21.8", "minecraft") => "1.21.7",
        ("1.21.8", "neoforge") => "21.7.26-beta",
        _ => return None,
    })
}

/// Главные id модов в .jar (без вложенных библиотек); не прочитался — пусто
pub(super) fn mod_ids(path: &Path, loader: &str) -> Vec<String> {
    metadata(path, loader).unwrap_or_default().into_iter().filter(|m| !m.nested).map(|m| m.id).collect()
}

/// Итог проверки модов
#[derive(Default)]
pub(super) struct Audit {
    /// Всё, что стоит посмотреть, включая права и непрочитанные файлы
    pub issues: Vec<String>,
    pub licenses: Vec<String>,
    /// Только то, с чем игра скорее всего не запустится. Ключ — без имён файлов:
    /// по нему видно, появилась ли проблема после замены файла
    pub problems: BTreeMap<String, String>,
}

#[command]
pub async fn studio_audit(instance_id: String) -> Result<Value, String> {
    let (inst, _) = project(&instance_id).map_err(err)?;
    let a = audit(&inst, &instance_mods_dir(&instance_id).map_err(err)?).map_err(err)?;
    Ok(json!({"issues":a.issues,"licenses":a.licenses}))
}

/// Конфликты модов любой сборки: перед экспортом и публикацией (ROADMAP 34)
#[command]
pub async fn mod_conflicts(instance_id: String) -> Result<Vec<String>, String> {
    tokio::task::spawn_blocking(move || -> Result<Vec<String>> {
        let inst = store::get(&instance_id)?;
        Ok(audit(&inst, &instance_mods_dir(&instance_id)?)?.problems.into_values().collect())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(err)
}

/// Проблемы, которых не было до замены модов
pub(super) fn new_problems(inst: &store::Instance, before: &Path, after: &Path) -> Result<Vec<String>> {
    let old = audit(inst, before)?.problems;
    Ok(audit(inst, after)?.problems.into_iter().filter(|(k, _)| !old.contains_key(k)).map(|(_, v)| v).collect())
}

pub(super) fn audit(inst: &store::Instance, dir: &Path) -> Result<Audit> {
    let loader = inst.loader.as_deref().unwrap_or("vanilla");
    let mut problems = BTreeMap::new();
    let mut issues = vec![];
    let mut licenses = vec![];
    let mut rules = vec![];
    let java_major = version_json_path(&inst.game_version)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| {
            serde_json::from_slice::<crate::engine::game::manifest::VersionManifest>(&bytes).ok()
        })
        .map(|m| m.required_java().to_string())
        .unwrap_or_default();
    let mut installed = HashMap::from([
        ("java".into(), (java_major, "Java".into())),
        (
            "minecraft".to_string(),
            (inst.game_version.clone(), "Minecraft".to_string()),
        ),
    ]);
    let key = match loader {
        "fabric" => "fabricloader",
        "quilt" => "quilt_loader",
        other => other,
    };
    let loader_version = inst.loader_version.clone().unwrap_or_default();
    // NeoForge для 1.20.1 ещё называл себя forge, а версию писали и так: 1.20.1-47.1.106
    if loader == "neoforge" && inst.game_version == "1.20.1" {
        installed.insert("forge".into(), (loader_version.trim_start_matches("1.20.1-").into(), loader.into()));
    }
    // Загрузчики Fabric и Quilt несут моды в себе: MixinExtras, а Quilt — ещё и замену Fabric Loader
    if let Some(bundled) = match loader {
        "fabric" => Some(format!("net/fabricmc/fabric-loader/{loader_version}/fabric-loader-{loader_version}.jar")),
        "quilt" => Some(format!("org/quiltmc/quilt-loader/{loader_version}/quilt-loader-{loader_version}.jar")),
        _ => None,
    } {
        for m in metadata(&libraries_dir()?.join(bundled), loader).unwrap_or_default() {
            for (id, version) in m.provides {
                installed.insert(id, (version.unwrap_or_else(|| m.version.clone()), loader.into()));
            }
            installed.entry(m.id).or_insert((m.version, loader.into()));
        }
        // Загрузчик ещё не скачан: знаем, что они там есть, но не знаем версий
        for id in ["mixinextras", "fabricloader"] {
            installed.entry(id.into()).or_insert_with(|| (String::new(), loader.into()));
        }
    }
    installed.insert(key.into(), (loader_version, loader.into()));
    // Старый Forge не читает mods.toml: там остаются заготовки от новых версий
    let old_forge = loader == "forge" && mod_version::forge(&inst.game_version, "(,1.13)") == Some(true);
    let toml = matches!(loader, "forge" | "neoforge");
    let matches = if toml { mod_version::forge } else { mod_version::fabric };
    // Fabric зовёт снимки игры по-своему (24w14a — это 1.20.5-alpha.24.14.a)
    let release = inst.game_version.bytes().all(|b| b.is_ascii_digit() || b == b'.');

    let mut files = vec![];
    if dir.exists() {
        for f in std::fs::read_dir(dir)? {
            let path = f?.path();
            if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("jar")) {
                history::reject_link(&path)?;
                files.push(path);
            }
        }
    }
    files.sort();
    let read: Vec<_> = files.iter().map(|p| (p, repair::inspect_jar(p).ok(), metadata(p, loader))).collect();
    let connector = read.iter().any(|(_, info, _)| info.as_ref().is_some_and(|i| i.connector));
    let mut external = std::collections::HashSet::new();
    for (path, info, mods) in read {
        let file = path.file_name().context("Нет имени")?.to_string_lossy().to_string();
        let foreign = info.is_some_and(|i| loader == "vanilla" || repair::wrong_loader(&i, loader, connector));
        if foreign {
            problems.insert(format!("loader|{file}"), format!("{file} · другой загрузчик ({loader})"));
        }
        let mods = match mods {
            Ok(mods) => mods,
            Err(e) => {
                issues.push(format!("{file} · не проверен: {e}"));
                continue;
            }
        };
        for m in mods {
            let license = if m.license.is_empty() { "неизвестна" } else { &m.license };
            let inside = if m.nested { " (вложенный)" } else { "" };
            licenses.push(format!("{} {} · {license} · {file}{inside}", m.id, m.version));
            if m.license.is_empty() || license.to_lowercase().contains("reserved") || license == "ARR" {
                issues.push(format!("{file} · проверить права на распространение"))
            }
            if foreign || old_forge {
                continue;
            }
            let own = (m.version.clone(), file.clone());
            for (id, version) in m.provides {
                installed.entry(id).or_insert((version.unwrap_or_else(|| m.version.clone()), file.clone()));
            }
            if m.nested {
                // Из одинаковых вложенных загрузчик берёт новейший, а с невыполненными условиями — пропускает
                let newer = installed.get(&m.id).is_none_or(|(old, _)| mod_version::newer(toml, &own.0, old));
                if newer && !external.contains(&m.id) {
                    installed.insert(m.id, own);
                }
                continue;
            }
            let prev = installed.insert(m.id.clone(), own);
            if !external.insert(m.id.clone())
                && let Some((_, prev)) = prev
            {
                problems.insert(format!("twice|{}", m.id), format!("Дубликат {} · {prev} и {file}", m.id));
            }
            // Моды Fabric в Forge проверяет сам Connector, своими правилами
            if m.toml == toml {
                rules.extend(m.rules.into_iter().map(|(id, r, rule)| (format!("{}|{id}|{rule:?}", m.id), file.clone(), id, r, rule)));
            }
        }
    }
    for (key, file, id, r, rule) in rules {
        let Some((v, other)) = installed.get(&id) else {
            if rule == Rule::Needs {
                problems.insert(key, format!("{file} · не найдена зависимость: {id} {r}"));
            }
            continue;
        };
        let mut fits = matches(v, &r);
        if toml && also_counts(&inst.game_version, &id).is_some_and(|v| matches(v, &r) == Some(true)) {
            fits = Some(true);
        }
        if id == "minecraft" && !release {
            fits = None;
        }
        match (rule, fits) {
            (Rule::Warns, Some(true)) => issues.push(format!("{file} · не дружит с {other} ({id} {r})")),
            (Rule::Warns, _) => {}
            (_, None) => issues.push(format!("{file} · проверьте версию {id} {v} вручную ({r})")),
            (Rule::Breaks, Some(true)) => {
                problems.insert(key, format!("Конфликт · {file} и {other} ({id} {r})"));
            }
            (Rule::Needs | Rule::Fits, Some(false)) => {
                problems.insert(key, format!("{file} · нужен {id} {r}, найден {v} ({other})"));
            }
            _ => {}
        }
    }
    issues.extend(problems.values().cloned());
    issues.sort();
    licenses.sort();
    Ok(Audit { issues, licenses, problems })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Файл .jar в памяти: имена и содержимое
    fn jar(files: &[(&str, &[u8])]) -> Vec<u8> {
        use std::io::Write;
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(vec![]));
        for (name, body) in files {
            z.start_file(*name, zip::write::FileOptions::default()).unwrap();
            z.write_all(body).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    /// Какие проблемы найдёт проверка в сборке из этих файлов
    fn problems(loader: &str, game: &str, version: &str, mods: &[(&str, Vec<u8>)]) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        for (name, body) in mods {
            std::fs::write(dir.path().join(name), body).unwrap();
        }
        let inst = serde_json::from_value(json!({
            "id": "t", "name": "t", "gameVersion": game, "loader": loader, "loaderVersion": version,
            "memoryMb": 2048, "createdAt": ""
        }))
        .unwrap();
        audit(&inst, dir.path()).unwrap().problems.into_keys().collect()
    }

    fn fabric(meta: Value) -> Vec<u8> {
        jar(&[("fabric.mod.json", meta.to_string().as_bytes())])
    }

    fn forge(id: &str, version: &str, needs: &[(&str, &str, bool)]) -> Vec<u8> {
        let mut t = format!("license=\"MIT\"\n[[mods]]\nmodId=\"{id}\"\nversion=\"{version}\"\n");
        for (dep, range, must) in needs {
            t += &format!("[[dependencies.{id}]]\nmodId=\"{dep}\"\nmandatory={must}\nversionRange=\"{range}\"\nside=\"BOTH\"\n");
        }
        jar(&[("META-INF/mods.toml", t.as_bytes())])
    }

    #[test]
    fn audit_follows_forge_rules() {
        let lib = forge("lib", "2001.4.22", &[]);
        let run = |mods: &[(&str, Vec<u8>)]| problems("forge", "1.20.1", "47.4.28", mods);
        // Номер без скобок — совет, а не условие
        assert!(run(&[("a.jar", forge("a", "1", &[("lib", "2001.4.17", true), ("forge", "[47,)", true)])), ("lib.jar", lib.clone())]).is_empty());
        // Настоящие поломки: нет библиотеки, старая библиотека, необязательный мод не той версии, два одинаковых
        assert_eq!(run(&[("a.jar", forge("a", "1", &[("lib", "[1,)", true)]))]), ["a|lib|Needs"]);
        assert_eq!(run(&[("a.jar", forge("a", "1", &[("lib", "[2001.4.23,)", true)])), ("lib.jar", lib.clone())]), ["a|lib|Needs"]);
        assert_eq!(run(&[("a.jar", forge("a", "1", &[("lib", "[2002,)", false)])), ("lib.jar", lib.clone())]), ["a|lib|Fits"]);
        assert!(run(&[("a.jar", forge("a", "1", &[("lib", "[2002,)", false)]))]).is_empty());
        assert_eq!(run(&[("lib.jar", lib.clone()), ("lib2.jar", lib.clone())]), ["twice|lib"]);
        // Библиотека внутри: без описания снаружи (Kotlin for Forge, Connector) и в другой папке по списку
        let a = ("a.jar", forge("a", "1", &[("lib", "[1,)", true)]));
        assert!(run(&[a.clone(), ("all.jar", jar(&[("META-INF/jarjar/lib.jar", &lib)]))]).is_empty());
        let list = json!({"jars": [{"path": "META-INF/jars/lib.jar"}]}).to_string();
        assert!(run(&[a, ("all.jar", jar(&[("META-INF/jarjar/metadata.json", list.as_bytes()), ("META-INF/jars/lib.jar", &lib)]))]).is_empty());
        // Мод для 1.21 загрузчик сам пускает на 1.21.1, но не на 1.21.4
        let iris = ("iris.jar", forge("iris", "1.8", &[("minecraft", "[1.21,1.21.1)", true)]));
        assert!(problems("neoforge", "1.21.1", "21.1.200", std::slice::from_ref(&iris)).is_empty());
        assert_eq!(problems("neoforge", "1.21.4", "21.4.100", &[iris]), ["iris|minecraft|Needs"]);
        // Forge для 1.12.2 не читает mods.toml, NeoForge для 1.20.1 ещё зовётся forge
        let old = ("a.jar", forge("a", "1", &[("minecraft", "[1.14.4]", true), ("lib", "[1,)", true)]));
        assert!(problems("forge", "1.12.2", "14.23.5.2860", &[old]).is_empty());
        assert!(problems("neoforge", "1.20.1", "1.20.1-47.1.106", &[("a.jar", forge("a", "1", &[("forge", "[47,)", true)]))]).is_empty());
    }

    #[test]
    fn audit_follows_fabric_rules() {
        let sodium = fabric(json!({"id": "sodium", "version": "0.5.8+mc1.20.1"}));
        let run = |mods: &[(&str, Vec<u8>)]| problems("fabric", "1.20.1", "99.0.0-test", mods);
        assert_eq!(run(&[("iris.jar", fabric(json!({"id": "iris", "version": "1", "breaks": {"sodium": "<0.5.9"}}))), ("s.jar", sodium.clone())]), ["iris|sodium|Breaks"]);
        assert_eq!(run(&[("iris.jar", fabric(json!({"id": "iris", "version": "1", "depends": {"sodium": ["0.5.9", "0.5.11"]}}))), ("s.jar", sodium.clone())]), ["iris|sodium|Needs"]);
        // Здесь номер без знаков — точный, а «conflicts» загрузчик только пишет в журнал
        assert_eq!(run(&[("a.jar", fabric(json!({"id": "a", "version": "1", "depends": {"sodium": "0.5.7"}}))), ("s.jar", sodium.clone())]), ["a|sodium|Needs"]);
        assert!(run(&[("a.jar", fabric(json!({"id": "a", "version": "1", "conflicts": {"sodium": "*"}}))), ("s.jar", sodium.clone())]).is_empty());
        // Вложенный мод с невыполненным условием загрузчик пропускает, MixinExtras приносит с собой
        let inner = fabric(json!({"id": "c2me-math", "version": "1", "depends": {"java": ">=99"}}));
        let outer = json!({"id": "c2me", "version": "1", "jars": [{"file": "in/m.jar"}], "depends": {"mixinextras": ">=0.5.5", "fabricloader": ">=0.15"}});
        assert!(run(&[("c2me.jar", jar(&[("fabric.mod.json", outer.to_string().as_bytes()), ("in/m.jar", &inner)]))]).is_empty());
        // Моды Fabric на Quilt: загрузчик заменяет собой Fabric Loader
        let q = json!({"quilt_loader": {"id": "q", "version": "1", "jars": ["in/s.jar"], "depends": [{"id": "sodium", "versions": "0.5.1"}, {"id": "none", "versions": "*", "optional": true}]}});
        let q = jar(&[("quilt.mod.json", q.to_string().as_bytes()), ("in/s.jar", &sodium)]);
        let a = fabric(json!({"id": "a", "version": "1", "depends": {"fabricloader": ">=0.15", "sodium": "*"}}));
        assert!(problems("quilt", "1.20.1", "99.0.0-test", &[("a.jar", a), ("q.jar", q)]).is_empty());
        // Моды Fabric в Forge — ошибка, пока нет Connector
        let bridge = jar(&[("META-INF/MANIFEST.MF", b"Automatic-Module-Name: org.sinytra.connector\r\n")]);
        assert_eq!(problems("forge", "1.20.1", "47.4.28", &[("s.jar", sodium.clone())]), ["loader|s.jar"]);
        assert!(problems("forge", "1.20.1", "47.4.28", &[("s.jar", sodium), ("connector.jar", bridge)]).is_empty());
    }

    /// На что проверка ругается в рабочих сборках: ложные тревоги обесценивают предупреждение. Только читает.
    /// HYT_PACKS=<папка instances> cargo test --lib audit_real_packs -- --ignored --nocapture
    #[test]
    #[ignore = "Нужна папка настоящих сборок в HYT_PACKS"]
    fn audit_real_packs() -> Result<()> {
        let dirs: Vec<_> = std::fs::read_dir(std::env::var("HYT_PACKS")?)?.flatten().map(|e| e.path()).collect();
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| {
                    while let Some(dir) = dirs.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
                        let Ok(raw) = std::fs::read(dir.join("instance.json")) else { continue };
                        let inst: store::Instance = serde_json::from_slice(&raw).unwrap();
                        let at = std::time::Instant::now();
                        let a = audit(&inst, &dir.join("minecraft/mods")).unwrap();
                        let id = dir.file_name().unwrap().to_string_lossy()[..8].to_string();
                        let odd: Vec<_> = a.issues.iter().filter(|i| i.contains("не проверен") || i.contains("вручную") || i.contains("не дружит")).collect();
                        println!("== {id} {} {:?} {:?} | проблем {}, вопросов {}, {} мс\n{}\n{}", inst.game_version, inst.loader, inst.loader_version, a.problems.len(), odd.len(), at.elapsed().as_millis(),
                            a.problems.iter().map(|(k, v)| format!("  !! [{k}] {v}")).collect::<Vec<_>>().join("\n"),
                            odd.iter().map(|i| format!("  ?? {i}")).collect::<Vec<_>>().join("\n"));
                    }
                });
            }
        });
        Ok(())
    }

    #[tokio::test]
    async fn creator_upload_resumes_over_http_after_pause_and_transient_error() -> Result<()> {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        use tokio::net::TcpListener;
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("upload.mrpack");
        let mut bytes = vec![3; PART as usize];
        bytes.extend_from_slice(b"tail");
        std::fs::write(&path, &bytes)?;
        let plan = archive_plan(&path)?;
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let endpoint = format!("http://{}/api/creator", listener.local_addr()?);
        let expected = plan.clone();
        let server = tokio::spawn(async move {
            for step in 0..6 {
                let (stream, _) = listener.accept().await?;
                let mut stream = BufReader::new(stream);
                let mut request = String::new();
                stream.read_line(&mut request).await?;
                let mut len = 0;
                loop {
                    let mut line = String::new();
                    if stream.read_line(&mut line).await? == 0 || line == "\r\n" {break;}
                    if let Some(size) = line.to_lowercase().strip_prefix("content-length:") {
                        len = size.trim().parse::<usize>()?;
                    }
                }
                let mut data = vec![0; len];
                stream.read_exact(&mut data).await?;
                let result = match step {
                    0 | 3 => {
                        assert!(request.starts_with("POST /api/creator "));
                        let cmd: Value = serde_json::from_slice(&data)?;
                        assert_eq!(cmd["action"], "parts");
                        assert_eq!(cmd["digest"], expected["digest"]);
                        if step == 0 {json!({"missing":[1,0]})} else {json!({"missing":[1]})}
                    }
                    1 | 2 | 4 => {
                        let i = usize::from(step == 4);
                        let hash = expected["parts"][i].as_str().unwrap();
                        assert!(request.starts_with(&format!("PUT /api/creator/files/{hash}/part ")));
                        assert_eq!(data, bytes.chunks(PART as usize).nth(i).unwrap());
                        json!({"size":data.len(),"digest":hash})
                    }
                    _ => {
                        assert_eq!(serde_json::from_slice::<Value>(&data)?["action"], "assemble");
                        json!({"digest":expected["digest"],"size":expected["size"]})
                    }
                };
                let status = if step == 1 {"503 Service Unavailable"} else {"200 OK"};
                let msg = result.to_string();
                let frame = format!("HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{msg}",msg.len());
                stream.get_mut().write_all(frame.as_bytes()).await?;
            }
            Ok::<_,anyhow::Error>(())
        });
        let http = HttpClient::new()?;
        let job = "qa-market-upload";
        let pause = Pause::start(job)?;
        let stop = |done,_,_:&str| {
            if done == PART {pack_pause(job.into(),true).unwrap();}
        };
        let result = upload_parts(&http,&endpoint,"demo",&path,plan.clone(),&pause,&stop).await?;
        assert_eq!(result["paused"],true);
        drop(pause);
        let resumed = Pause::start(job)?;
        let result = upload_parts(&http,&endpoint,"demo",&path,plan.clone(),&resumed,&|_,_,_|{}).await?;
        assert_eq!(result["digest"],plan["digest"]);
        server.await??;
        Ok(())
    }

    #[test]
    fn archive_review_counts_files_without_returning_config_values() -> Result<()> {
        use std::io::Write;
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("preview.mrpack");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path)?);
        let opts = zip::write::FileOptions::default();
        zip.start_file("modrinth.index.json", opts)?;
        let sample = [7u8;123];
        let mods = dir.path().join("minecraft/mods");
        std::fs::create_dir_all(&mods)?;
        std::fs::write(mods.join("a.jar"), sample)?;
        use sha1::Digest;
        let index = json!({"dependencies":{"minecraft":"1.20.1","forge":"47.4.28"},"files":[{"path":"mods/a.jar","fileSize":123,"hashes":{"sha1":hex::encode(sha1::Sha1::digest(sample))},"downloads":["https://edge.forgecdn.net/files/1/2/a.jar"]}]});
        zip.write_all(&serde_json::to_vec(&index)?)?;
        zip.start_file("overrides/config/demo.toml", opts)?;
        let config = b"password = 'example-private-value'";
        zip.write_all(config)?;
        drop(zip.finish()?);
        let review = inspect_pack(&path)?;
        assert_eq!(review["size"], path.metadata()?.len());
        assert_eq!(review["external"], 123);
        assert_eq!(review["local"], config.len());
        assert_eq!(review["files"][0]["source"], "CurseForge");
        assert_eq!(review["files"][1]["warning"], true);
        assert!(!review.to_string().contains("example-private-value"));
        assert_eq!(review["dependencies"],index["dependencies"]);
        let manifest = path.with_extension("json");
        std::fs::write(&manifest, br#"{"review":{"files":[]},"excluded":["private.txt"]}"#)?;
        let saved = cached_export(&path, dir.path(), true)?;
        assert_eq!(saved["metadata"]["review"]["dependencies"],index["dependencies"]);
        assert_eq!(saved["metadata"]["excluded"][0], "private.txt");
        assert_eq!(saved["stale"], false);
        std::fs::write(mods.join("hytpotchi-cosmetics.jar"), b"managed")?;
        assert_eq!(cached_export(&path, dir.path(), true)?["stale"], false);
        std::fs::write(mods.join("cloth-config.jar"), b"new")?;
        std::fs::write(mods.join("a.jar"), [1u8;123])?;
        assert_eq!(cached_export(&path, dir.path(), true)?["changedMods"], json!(["a.jar", "cloth-config.jar"]));
        std::fs::remove_file(mods.join("cloth-config.jar"))?;
        std::fs::write(mods.join("a.jar"), sample)?;
        repair::checkpoint(dir.path(), true, false, false)?;
        assert_eq!(cached_export(&path, dir.path(), true)?["stale"], true);
        let mut current = saved["metadata"].clone();
        current["repairRevision"] = json!(repair::revision(dir.path())?);
        std::fs::write(&manifest, serde_json::to_vec(&current)?)?;
        assert_eq!(cached_export(&path, dir.path(), true)?["stale"], false);
        repair::checkpoint(dir.path(), true, false, true)?;
        assert_eq!(cached_export(&path, dir.path(), true)?["stale"], true);
        Ok(())
    }
    #[test]
    fn interrupted_download_recovers_at_part_boundary() -> Result<()> {
        use std::io::Write;
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("download.part");
        let total = PART + 7;
        let (mut f, done) = resume_download(&path, total)?;
        assert_eq!(done, 0);
        f.write_all(&vec![1; PART as usize])?;
        f.write_all(&[9; 3])?;
        drop(f);
        let (mut f, done) = resume_download(&path, total)?;
        assert_eq!(done, PART);
        f.write_all(&[2; 7])?;
        drop(f);
        assert_eq!(resume_download(&path, total)?.1, total);
        let bytes = std::fs::read(&path)?;
        assert!(bytes[..PART as usize].iter().all(|&b| b == 1));
        assert_eq!(&bytes[PART as usize..], &[2; 7]);
        assert_eq!(resume_download(&path, PART)?.1, 0);
        assert_eq!(path.metadata()?.len(), 0);
        Ok(())
    }
    #[test]
    fn archive_chunks_survive_restart() -> Result<()> {
        use sha2::{Digest, Sha256};
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("pack.mrpack");
        let mut bytes = vec![3; PART as usize * 2];
        bytes.extend([4, 5]);
        std::fs::write(&path, &bytes)?;
        let plan = archive_plan(&path)?;
        assert_eq!(archive_plan(&path)?, plan);
        assert_eq!(plan["parts"].as_array().unwrap().len(), 3);
        assert_eq!(plan["parts"][0], plan["parts"][1]);
        assert_eq!(plan["parts"][2], format!("{:x}", Sha256::digest([4, 5])));
        assert_eq!(plan["digest"], format!("{:x}", Sha256::digest(bytes)));
        std::fs::File::create(&path)?.set_len(MAX_ARCHIVE + 1)?;
        assert!(archive_plan(&path).is_err());
        Ok(())
    }
    #[test]
    fn trial_has_no_worlds() {
        let root = tempfile::tempdir().unwrap();
        let src = root.path();
        let dst = src.join("trial");
        for name in ["saves", "mods", "config", "screenshots"] {
            std::fs::create_dir(src.join(name)).unwrap();
            std::fs::write(src.join(name).join("test"), "a").unwrap()
        }
        trial_files(src, &dst).unwrap();
        assert!(dst.join("mods/test").exists() && dst.join("config/test").exists());
        assert!(!dst.join("saves").exists() && !dst.join("screenshots").exists());
    }
    #[tokio::test]
    async fn pause_and_resume() {
        let p = Pause::start("a").unwrap();
        pack_pause("a".into(), true).unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(5), p.ready())
                .await
                .is_err()
        );
        pack_pause("a".into(), false).unwrap();
        p.ready().await;
        drop(p);
        assert!(pack_pause("a".into(), false).is_err());
    }
}
