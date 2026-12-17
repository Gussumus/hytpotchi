use super::{
    content::{err, load_index, save_index},
    repair,
    studio_advanced::project,
};
use crate::engine::{
    accounts::{hytpotchi, session::AccountStore, vault::TokenVault},
    core::http::HttpClient,
};
use crate::engine::{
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
    let res = http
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
        .json(&body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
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
    Ok(json!({"files":files,"external":external,"local":local,"size":path.metadata()?.len()}))
}

async fn checked(response: reqwest::Response) -> Result<reqwest::Response> {
    if !response.status().is_success() {
        return Err(hytpotchi::server_error(response).await);
    }
    Ok(response)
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
    use std::io::{Seek, SeekFrom, Write};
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
            let metadata = std::fs::read(&manifest)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok());

            return Ok(json!({"cached":path.is_file(),"metadata":metadata}));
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
                exported = Some(
                    json!({"name":inst.name,"version":meta.version,"description":meta.description}),
                );
                let temp = tempfile::tempdir_in(&cache)?;
                let file = temp.path().join("export.mrpack");
                crate::engine::profiles::export::export_selected(&http, &inst, &file, &|_, _, _| {},Some(&token),excluded.unwrap_or_default().into_iter().collect())
                    .await?;
                let source=file.clone();
                let review=tokio::task::spawn_blocking(move ||inspect_pack(&source)).await??;
                if file.metadata()?.len()>MAX_ARCHIVE {return Ok(json!({"review":review,"cached":false}));}
                if let Some(item)=exported.as_mut(){item["review"]=review;}
                std::fs::rename(file, &path)?;
            }
            let source = path.clone();
            let mut plan = tokio::task::spawn_blocking(move || archive_plan(&source)).await??;
            let metadata = if let Some(mut item) = exported {
                item["digest"] = plan["digest"].clone();
                let tmp = manifest.with_extension("tmp");
                std::fs::write(&tmp, serde_json::to_vec(&item)?)?;
                std::fs::rename(tmp, &manifest)?;
                item
            } else {
                let item: Value = serde_json::from_slice(
                    &std::fs::read(&manifest).context("Для старой копии нужен новый экспорт")?,
                )?;
                ensure!(
                    item["digest"] == plan["digest"],
                    "Копия изменилась. Выполните новый экспорт"
                );
                item
            };
            let total = plan["size"].as_u64().unwrap();
            if action=="prepare" {
                return Ok(json!({"review":metadata["review"],"cached":true,"digest":metadata["digest"]}));
            }
            ensure!(digest.is_some() && digest.as_deref()==metadata["digest"].as_str() && metadata["review"].is_object(),"Сначала проверьте состав архива");
            plan["action"] = json!("parts");
            let mut missing = Vec::<u64>::new();
            let mut offset = 0;
            loop {
                plan["offset"] = json!(offset);
                let status = checked(
                    client
                        .post(&base)
                        .timeout(timeout)
                        .bearer_auth(&token)
                        .json(&plan)
                        .send()
                        .await?,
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
            let mut done = total;
            for &i in &missing {
                ensure!(i < total.div_ceil(PART), "Неверный номер части");
                done = done
                    .checked_sub((total - i * PART).min(PART))
                    .context("Неверный список частей")?;
            }
            let mut file = std::fs::File::open(&path)?;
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
                checked(
                    client
                        .put(format!("{base}/files/{hash}/part"))
                        .timeout(timeout)
                        .bearer_auth(&token)
                        .body(bytes)
                        .send()
                        .await?,
                )
                .await?;
                done += len as u64;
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
            let mut result = loop {
                ensure!(
                    started.elapsed().as_secs() < 900,
                    "Сервер ещё собирает архив. Продолжите загрузку позже."
                );
                let response = checked(
                    client
                        .post(&base)
                        .timeout(timeout)
                        .bearer_auth(&token)
                        .json(&plan)
                        .send()
                        .await?,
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
                result["digest"] == plan["digest"],
                "Не совпадает хеш архива"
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
            let mut response = checked(
                client
                    .get(format!("{base}/files/{id}/{}", done / PART))
                    .timeout(timeout)
                    .bearer_auth(&token)
                    .send()
                    .await?,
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

#[derive(Default)]
struct Mod {
    nested: bool,
    id: String,
    version: String,
    license: String,
    rules: Vec<(String, String, bool)>,
    provides: Vec<String>,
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
                    let conflict = d["type"] == "incompatible" || d["type"] == "discouraged";
                    if conflict || d["mandatory"] == true || d["type"] == "required" {
                        rules.push((string(&d["modId"]), string(&d["versionRange"]), conflict))
                    }
                }
                Mod {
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
    for p in data["provides"].as_array().into_iter().flatten() {
        m.provides.push(if p.is_string() {
            string(p)
        } else {
            string(&p["id"])
        })
    }
    for key in ["depends", "breaks", "conflicts"] {
        for (id, range) in data[key].as_object().into_iter().flatten() {
            let range = if let Some(a) = range.as_array() {
                a.iter().map(string).collect::<Vec<_>>().join(" || ")
            } else {
                string(range)
            };
            m.rules.push((id.clone(), range, key != "depends"))
        }
        for d in data[key].as_array().into_iter().flatten() {
            if d["optional"] == true {
                continue;
            }
            m.rules.push((
                if d.is_string() {
                    string(d)
                } else {
                    string(&d["id"])
                },
                string(&d["versions"]),
                key != "depends",
            ))
        }
    }
    vec![m]
}
fn metadata(path: &Path, loader: &str) -> Result<Vec<Mod>> {
    read_mods(
        std::fs::File::open(path)?,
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
    let mut formats = [
        "fabric.mod.json",
        "quilt.mod.json",
        "META-INF/neoforge.mods.toml",
        "META-INF/mods.toml",
    ];
    formats.sort_by_key(|s| {
        !s.contains(if loader == "forge" {
            "INF/mods"
        } else {
            loader
        })
    });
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
            if depth < 3 {
                let mut nested: Vec<String> = v["jars"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|j| string(&j["file"]))
                    .collect();
                if let Some(raw) = entry(&mut zip, "META-INF/jarjar/metadata.json") {
                    let index: Value = serde_json::from_slice(&raw)?;
                    nested.extend(
                        index["jars"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|j| string(&j["path"])),
                    );
                }
                for file in nested {
                    if !file.ends_with(".jar") {
                        continue;
                    }
                    let mut data = Vec::new();
                    let reader = zip.by_name(&file)?;
                    ensure!(reader.size() <= *budget, "Лимит вложенных библиотек");
                    reader.take(*budget + 1).read_to_end(&mut data)?;
                    *budget = budget
                        .checked_sub(data.len() as u64)
                        .context("Слишком много вложенных данных")?;
                    if let Ok(other) =
                        read_mods(std::io::Cursor::new(data), loader, depth + 1, budget)
                    {
                        mods.extend(other)
                    }
                }
            }
            return Ok(mods);
        }
    }
    anyhow::bail!("Метаданные не найдены")
}
fn ver(s: &str) -> Option<semver::Version> {
    let mut v = s.trim().to_owned();
    if v.chars().all(|c| c.is_ascii_digit() || c == '.') {
        while v.matches('.').count() < 2 {
            v.push_str(".0")
        }
    }
    v.parse().ok()
}
fn matches_range(actual: &str, range: &str) -> Option<bool> {
    let r = range.trim();
    if r.is_empty() || r == "*" {
        return Some(true);
    }
    if r.contains("||") {
        let results: Vec<_> = r
            .split("||")
            .map(|part| matches_range(actual, part))
            .collect();
        return if results.contains(&Some(true)) {
            Some(true)
        } else if results.contains(&None) {
            None
        } else {
            Some(false)
        };
    }
    let a = ver(actual)?;
    if r.starts_with(['[', '(']) && r.ends_with([']', ')']) {
        let inner = &r[1..r.len() - 1];
        let Some((lo, hi)) = inner.split_once(',') else {
            return Some(a == ver(inner)?);
        };
        if !lo.trim().is_empty() {
            let v = ver(lo)?;
            if a < v || a == v && r.starts_with('(') {
                return Some(false);
            }
        }
        if !hi.trim().is_empty() {
            let v = ver(hi)?;
            if a > v || a == v && r.ends_with(')') {
                return Some(false);
            }
        }
        return Some(true);
    }
    if let Some(exact) = ver(r) {
        return Some(a == exact);
    }
    let req =
        semver::VersionReq::parse(&r.split_whitespace().collect::<Vec<_>>().join(", ")).ok()?;
    Some(req.matches(&a))
}

#[command]
pub async fn studio_audit(instance_id: String) -> Result<Value, String> {
    let (inst, _) = project(&instance_id).map_err(err)?;
    let loader = inst.loader.as_deref().unwrap_or("vanilla");
    let dir = instance_mods_dir(&instance_id).map_err(err)?;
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
            (inst.game_version, "Minecraft".to_string()),
        ),
    ]);
    let key = match loader {
        "fabric" => "fabricloader",
        "quilt" => "quilt_loader",
        other => other,
    };
    installed.insert(
        key.into(),
        (inst.loader_version.unwrap_or_default(), loader.into()),
    );
    let mut external = std::collections::HashSet::new();
    if dir.exists() {
        for f in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let path = f.map_err(|e| e.to_string())?.path();
            if !path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("jar"))
            {
                continue;
            }
            let file = path
                .file_name()
                .context("Нет имени")
                .map_err(err)?
                .to_string_lossy()
                .to_string();
            history::reject_link(&path).map_err(err)?;
            if let Ok(info) = repair::inspect_jar(&path) {
                if loader == "vanilla" || repair::fits_loader(&info, loader) == Some(false) {
                    issues.push(format!("{file} · другой загрузчик ({loader})"))
                }
            }
            match metadata(&path, loader) {
                Err(e) => issues.push(format!("{file} · не проверен: {e}")),
                Ok(mods) => {
                    for m in mods {
                        let license = if m.license.is_empty() {
                            "неизвестна"
                        } else {
                            &m.license
                        };
                        licenses.push(format!(
                            "{} {} · {} · {}{}",
                            m.id,
                            m.version,
                            license,
                            file,
                            if m.nested {
                                " (вложенный)"
                            } else {
                                ""
                            }
                        ));
                        if m.license.is_empty()
                            || license.to_lowercase().contains("reserved")
                            || license == "ARR"
                        {
                            issues.push(format!("{file} · проверить права на распространение"))
                        }
                        if m.nested {
                            installed
                                .entry(m.id.clone())
                                .or_insert((m.version.clone(), file.clone()));
                        } else {
                            let prev =
                                installed.insert(m.id.clone(), (m.version.clone(), file.clone()));
                            if !external.insert(m.id.clone())
                                && let Some((_, prev)) = prev
                            {
                                issues.push(format!("Дубликат {} · {prev} и {file}", m.id))
                            }
                        }
                        for p in m.provides {
                            installed
                                .entry(p)
                                .or_insert((m.version.clone(), file.clone()));
                        }
                        for (id, r, c) in m.rules {
                            rules.push((file.clone(), id, r, c))
                        }
                    }
                }
            }
        }
    }
    for (file, id, r, c) in rules {
        match installed.get(&id) {
            None if !c => issues.push(format!("{file} · не найдена зависимость: {id} {r}")),
            Some((v, other)) => match matches_range(v, &r) {
                Some(true) if c => issues.push(format!("Конфликт · {file} и {other} ({id} {r})")),
                Some(false) if !c => {
                    issues.push(format!("{file} · нужен {id} {r}, найден {v} ({other})"))
                }
                None => issues.push(format!("{file} · проверьте версию {id} {v} вручную ({r})")),
                _ => {}
            },
            _ => {}
        }
    }
    issues.sort();
    licenses.sort();
    Ok(json!({"issues":issues,"licenses":licenses}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_review_counts_files_without_returning_config_values() -> Result<()> {
        use std::io::Write;
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("preview.mrpack");
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path)?);
        let opts = zip::write::FileOptions::default();
        zip.start_file("modrinth.index.json", opts)?;
        let index = json!({"files":[{"path":"mods/a.jar","fileSize":123,"downloads":["https://edge.forgecdn.net/files/1/2/a.jar"]}]});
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
    fn ranges() {
        assert_eq!(matches_range("1.20.1", "[1.20,1.21)"), Some(true));
        assert_eq!(matches_range("1.21", "[1.20,1.21)"), Some(false));
        assert_eq!(matches_range("2.0.0", ">=1 <3"), Some(true));
        assert_eq!(matches_range("1.19", "1.18"), Some(false));
        assert_eq!(matches_range("unknown", "~1.0"), None);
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
