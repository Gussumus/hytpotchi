//! Обновление сборки, поставленной по коду (ROADMAP 51). Автор меняет моды и обновляет код,
//! друг видит, что изменилось, и соглашается. Само ничего не ставится.
//!
//! Сравниваем три списка: прошлую опись автора, новую опись и файлы друга. Меняем только то, что поменял автор.
//! Свои моды друга, удалённые им моды, выключенные моды, настройки и миры остаются как были.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, State, command};

use super::content::{ModIndex, identify_unknown, load_index, save_index};
use super::share::{manifest_of, session};
use super::{repair, studio_advanced, studio_tools};
use crate::engine::accounts::hytpotchi::post;
use crate::engine::core::http::{HttpClient, VerifiedDownload};
use crate::engine::core::paths::instance_path;
use crate::engine::friends::files::hashes;
use crate::engine::game::GameWatcher;
use crate::engine::profiles::share::{self, Manifest, Origin, ShareFile};
use crate::engine::profiles::store::{self, Instance};
use crate::engine::profiles::studio_history;

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

/// Файл друга на диске
#[derive(Debug, Clone)]
struct Local {
    kind: String,
    /// Имя на диске: у выключенного мода с `.disabled`
    name: String,
    sha1: String,
    /// Проект Modrinth, если лаунчер его знает
    project: Option<String>,
}

const OFF: &str = ".disabled";

#[derive(Debug, Clone, PartialEq)]
struct Change {
    file: ShareFile,
    /// Какой файл друга заменяем
    replaces: Option<String>,
}

#[derive(Debug, Default, PartialEq)]
struct Plan {
    put: Vec<Change>,
    /// Вид и имя файла
    drop: Vec<(String, String)>,
}

/// Проект из ссылки Modrinth: https://cdn.modrinth.com/data/<проект>/versions/…
fn project_of(url: &str) -> Option<&str> {
    url.strip_prefix("https://cdn.modrinth.com/data/")?.split('/').next().filter(|p| !p.is_empty())
}

fn plan(old: &Manifest, new: &Manifest, local: &[Local]) -> Plan {
    let has = |m: &Manifest, f: &ShareFile| m.files.iter().any(|o| o.kind == f.kind && o.sha1.eq_ignore_ascii_case(&f.sha1));
    let here = |f: &ShareFile| local.iter().find(|l| l.kind == f.kind && l.sha1.eq_ignore_ascii_case(&f.sha1));
    let mut gone: Vec<&ShareFile> = old.files.iter().filter(|f| !has(new, f)).collect();
    let mut out = Plan::default();
    for f in new.files.iter().filter(|f| !has(old, f)) {
        let project = project_of(&f.url);
        let before = gone
            .iter()
            .position(|o| o.kind == f.kind && (o.name == f.name || (project.is_some() && project_of(&o.url) == project)))
            .map(|i| gone.swap_remove(i));
        // Такой же файл друг уже поставил сам
        if here(f).is_some() {
            if let Some(l) = before.and_then(here) {
                out.drop.push((l.kind.clone(), l.name.clone()));
            }
            continue;
        }
        let replaced = before
            .and_then(here)
            .or_else(|| local.iter().find(|l| l.kind == f.kind && project.is_some() && l.project.as_deref() == project));
        // Автор обновил мод, который друг удалил: не возвращаем
        if before.is_some() && replaced.is_none() && project.is_some() {
            continue;
        }
        out.put.push(Change { file: f.clone(), replaces: replaced.map(|l| l.name.clone()) });
    }
    for l in gone.into_iter().filter_map(here) {
        out.drop.push((l.kind.clone(), l.name.clone()));
    }
    out
}

fn read_local(id: &str, index: &ModIndex) -> Result<Vec<Local>> {
    let mut out = Vec::new();
    for kind in share::KINDS {
        let Ok(dir) = std::fs::read_dir(share::dir_of(id, kind)?) else { continue };
        for e in dir.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let plain = name.strip_suffix(OFF).unwrap_or(&name);
            if !plain.ends_with(share::ext_of(kind)) || !e.path().is_file() {
                continue;
            }
            let project = index.entries.iter().find(|(k, m)| !k.starts_with("cf:") && m.filename.strip_suffix(OFF).unwrap_or(&m.filename) == plain).map(|(k, _)| k.clone());
            out.push(Local { kind: kind.into(), sha1: hashes(&e.path())?.0, name, project });
        }
    }
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    code: String,
    rev: u32,
    from: String,
    pack: Manifest,
    added: Vec<String>,
    /// Было → стало
    updated: Vec<(String, String)>,
    removed: Vec<String>,
    /// Другая версия игры или загрузчик: такую сборку ставим рядом, а не поверх миров
    separate: bool,
}

fn view(inst: &Instance, origin: &Origin, rev: u32, pack: Manifest) -> Result<UpdateView> {
    let separate = pack.mc != inst.game_version || pack.loader != inst.loader;
    let plan = if separate { Plan::default() } else { plan(&origin.pack, &pack, &read_local(&inst.id, &load_index(&inst.id))?) };
    let mut v = UpdateView { code: origin.code.clone(), rev, from: origin.from.clone(), pack, added: vec![], updated: vec![], removed: vec![], separate };
    for c in plan.put {
        match c.replaces {
            Some(old) => v.updated.push((old, c.file.name)),
            None => v.added.push(c.file.name),
        }
    }
    v.removed = plan.drop.into_iter().map(|(_, n)| n).collect();
    Ok(v)
}

/// Есть ли у автора новая версия. Один лёгкий запрос; ошибка сети или удалённый код — просто «нет»
#[command]
pub async fn share_check(http: State<'_, HttpClient>, instance_id: String) -> CmdResult<bool> {
    let Some(origin) = share::load_origin(&instance_id) else { return Ok(false) };
    let reply = post(&http, "/api/packs/rev", None, json!({ "code": origin.code })).await;
    Ok(reply.is_ok_and(|r| r["rev"].as_u64().is_some_and(|rev| rev > u64::from(origin.rev))))
}

/// Что изменится у друга. Ничего не меняет
#[command]
pub async fn share_plan(http: State<'_, HttpClient>, instance_id: String) -> CmdResult<UpdateView> {
    let origin = share::load_origin(&instance_id).ok_or("Эта сборка поставлена не по коду")?;
    let inst = store::get(&instance_id).map_err(err)?;
    let reply = post(&http, "/api/packs/get", None, json!({ "code": origin.code })).await.map_err(err)?;
    let pack = manifest_of(&reply)?;
    let rev = reply["rev"].as_u64().unwrap_or(1) as u32;
    tokio::task::spawn_blocking(move || view(&inst, &origin, rev, pack)).await.map_err(|e| e.to_string())?.map_err(err)
}

/// Обновить. Всё скачиваем и проверяем в стороне: сбой по дороге сборку не меняет
async fn apply(http: &HttpClient, id: &str, rev: u32, pack: Manifest, progress: &(dyn Fn(u64, u64) + Send + Sync)) -> Result<()> {
    share::check(&pack)?;
    let origin = share::load_origin(id).context("Эта сборка поставлена не по коду")?;
    let mut inst = store::get(id)?;
    ensure!(pack.mc == inst.game_version && pack.loader == inst.loader, "У автора другая версия игры или загрузчик. Поставьте сборку отдельно");
    let mut index = load_index(id);
    let local = {
        let id = id.to_string();
        tokio::task::spawn_blocking(move || read_local(&id, &load_index(&id))).await??
    };
    let mut plan = plan(&origin.pack, &pack, &local);
    let dir = instance_path(id)?;
    let loader = inst.loader.clone().unwrap_or_default();
    let stage = tempfile::Builder::new().prefix(".share-").tempdir_in(&dir)?;
    let next = stage.path().join("next");
    let downloads = stage.path().join("downloads");
    let total = plan.put.len() as u64;
    progress(0, total.max(1));
    for (i, c) in plan.put.iter().enumerate() {
        let to = downloads.join(i.to_string());
        let expected = VerifiedDownload::new().with_sha1(c.file.sha1.to_lowercase()).size_opt(Some(c.file.size));
        http.download_verified(&c.file.url, &to, expected).await.with_context(|| format!("Не скачался файл {}. Сборка не изменилась", c.file.name))?;
        progress(i as u64 + 1, total);
    }

    let mods = dir.join("minecraft/mods");
    let next_mods = next.join("minecraft/mods");
    std::fs::create_dir_all(&next_mods)?;
    if mods.try_exists()? {
        studio_history::copy_tree(&mods, &next_mods)?;
    }
    // У файла CurseForge проекта в ссылке нет: свою копию друга узнаём по id мода внутри .jar
    for (i, c) in plan.put.iter_mut().enumerate().filter(|(_, c)| c.file.kind == "mod" && c.replaces.is_none()) {
        let ids = studio_tools::mod_ids(&downloads.join(i.to_string()), &loader);
        c.replaces = local
            .iter()
            .filter(|l| l.kind == "mod" && !plan.drop.contains(&(l.kind.clone(), l.name.clone())))
            .find(|l| studio_tools::mod_ids(&mods.join(&l.name), &loader).iter().any(|id| ids.contains(id)))
            .map(|l| l.name.clone());
    }

    let mut paths: Vec<PathBuf> = vec!["minecraft/mods".into(), "content.json".into(), "share-origin.json".into()];
    let place = |kind: &str, name: &str| -> Result<PathBuf> { Ok(share::dir_of(id, kind)?.strip_prefix(&dir)?.join(name)) };
    let mut leaving: HashSet<(String, String)> = plan.drop.iter().cloned().collect();
    leaving.extend(plan.put.iter().filter_map(|c| Some((c.file.kind.clone(), c.replaces.clone()?))));
    for (kind, name) in &leaving {
        if kind == "mod" {
            std::fs::remove_file(next_mods.join(name))?;
        } else {
            paths.push(place(kind, name)?);
        }
        let plain = name.strip_suffix(OFF).unwrap_or(name);
        index.entries.retain(|_, m| m.filename.strip_suffix(OFF).unwrap_or(&m.filename) != plain);
    }
    for (i, c) in plan.put.iter().enumerate() {
        let off = c.replaces.as_deref().is_some_and(|n| n.ends_with(OFF));
        let name = if off { format!("{}{OFF}", c.file.name) } else { c.file.name.clone() };
        let taken = local.iter().any(|l| {
            l.kind == c.file.kind
                && l.name.trim_end_matches(OFF).eq_ignore_ascii_case(&c.file.name)
                && !leaving.contains(&(l.kind.clone(), l.name.clone()))
        });
        ensure!(!taken, "В сборке уже есть ваш файл {}. Переименуйте или уберите его", c.file.name);
        let rel = place(&c.file.kind, &name)?;
        std::fs::create_dir_all(next.join(&rel).parent().unwrap())?;
        std::fs::rename(downloads.join(i.to_string()), next.join(&rel))?;
        if c.file.kind != "mod" && !paths.contains(&rel) {
            paths.push(rel);
        }
    }

    let broken = if mods.try_exists()? { studio_tools::new_problems(&inst, &mods, &next_mods)? } else { vec![] };
    // Сверяем с тем, что стоит у автора: его собственные старые проблемы обновлению не мешают
    ensure!(broken.is_empty(), "Сборка не обновлена: новые моды не подойдут к вашим. {}", broken.join("; "));

    let choose = pack.loader_version.clone().filter(|v| origin.pack.loader_version.as_ref() != Some(v) && inst.loader.is_some());
    std::fs::write(next.join("content.json"), serde_json::to_vec_pretty(&index)?)?;
    std::fs::write(next.join("share-origin.json"), serde_json::to_vec_pretty(&Origin { rev, pack, ..origin })?)?;
    if mods.try_exists()? {
        repair::checkpoint(&dir, true, false, false)?;
    }
    for rel in &paths {
        std::fs::create_dir_all(dir.join(rel).parent().unwrap_or(Path::new("")))?;
    }
    studio_advanced::install_staged(&dir, stage, &paths)?;
    if let Some(v) = choose {
        store::choose_loader_version(&mut inst, &v)?;
        store::save(&inst)?;
    }
    Ok(())
}

#[command]
pub async fn share_apply(
    app: AppHandle,
    http: State<'_, HttpClient>,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    rev: u32,
    pack: Manifest,
    job: String,
) -> CmdResult<()> {
    let _guard = watcher.begin_prepare(&instance_id).ok_or("Сначала закройте игру")?;
    let progress = |done: u64, total: u64| super::friends::emit_pack(&app, &job, "Обновляем сборку", done, total);
    apply(&http, &instance_id, rev, pack, &progress).await.map_err(err)?;
    // Опознаём новые моды; не вышло — сборка всё равно обновлена
    let mut index = load_index(&instance_id);
    match identify_unknown(&http, &instance_id, &mut index).await {
        Ok(()) => save_index(&instance_id, &index).map_err(err)?,
        Err(e) => log::warn!("Не удалось опознать новые моды: {e:#}"),
    }
    Ok(())
}

/// Автор: отправить новый список модов в уже выданный код
#[command]
pub async fn share_push(app: AppHandle, http: State<'_, HttpClient>, code: String, pack: Manifest) -> CmdResult<Value> {
    share::check(&pack).map_err(err)?;
    let (_, token) = session(&app).await?;
    post(&http, "/api/packs/update", Some(&token), json!({ "code": code, "pack": pack })).await.map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str, sha: char, project: &str) -> ShareFile {
        let url = if project.is_empty() { format!("https://edge.forgecdn.net/files/1/2/{name}") } else { format!("https://cdn.modrinth.com/data/{project}/versions/v/{name}") };
        ShareFile { kind: "mod".into(), name: name.into(), sha1: sha.to_string().repeat(40), size: 1, url }
    }
    fn pack(files: Vec<ShareFile>) -> Manifest {
        Manifest { name: "P".into(), mc: "1.20.1".into(), loader: Some("fabric".into()), loader_version: None, accent: None, files, missing: vec![] }
    }
    fn local(name: &str, sha: char, project: &str) -> Local {
        Local { kind: "mod".into(), name: name.into(), sha1: sha.to_string().repeat(40), project: (!project.is_empty()).then(|| project.into()) }
    }
    fn names(p: &Plan) -> (Vec<(String, Option<String>)>, Vec<String>) {
        (p.put.iter().map(|c| (c.file.name.clone(), c.replaces.clone())).collect(), p.drop.iter().map(|d| d.1.clone()).collect())
    }

    #[test]
    fn author_changes_apply_and_own_mods_stay() {
        let old = pack(vec![file("a1.jar", 'a', "A"), file("b.jar", 'b', "B"), file("c.jar", 'c', "")]);
        let new = pack(vec![file("a2.jar", 'd', "A"), file("b.jar", 'b', "B"), file("n.jar", 'e', "N")]);
        let mine = [local("a1.jar", 'a', "A"), local("b.jar", 'b', "B"), local("c.jar", 'c', ""), local("own.jar", 'f', "")];
        let (put, drop) = names(&plan(&old, &new, &mine));
        assert_eq!(put, [("a2.jar".into(), Some("a1.jar".into())), ("n.jar".into(), None)]);
        assert_eq!(drop, ["c.jar"]);
        assert_eq!(plan(&new, &new, &mine), Plan::default());
    }

    #[test]
    fn friend_choices_are_respected() {
        let old = pack(vec![file("a1.jar", 'a', "A"), file("b1.jar", 'b', "B"), file("c1.jar", 'c', "C")]);
        let new = pack(vec![file("a2.jar", 'd', "A"), file("b2.jar", 'e', "B"), file("c1.jar", 'c', "C")]);
        // a — выключен, b — друг удалил, c — друг обновил сам, а автор не трогал
        let (put, drop) = names(&plan(&old, &new, &[local("a1.jar.disabled", 'a', "A"), local("c2.jar", 'f', "C")]));
        assert_eq!(put, [("a2.jar".into(), Some("a1.jar.disabled".into()))]);
        assert!(drop.is_empty());
        // Друг обновил a сам, автор тоже: заменяем его версию, второй копии мода не будет
        let (put, _) = names(&plan(&old, &new, &[local("a9.jar", 'f', "A")]));
        assert_eq!(put, [("a2.jar".into(), Some("a9.jar".into()))]);
        // Друг уже поставил ту же версию
        assert_eq!(plan(&old, &new, &[local("mine.jar", 'd', "A")]).put, []);
    }

    /// Сбой скачивания, удачное обновление и откат. Сеть нужна.
    /// cargo test --lib share_update_live -- --ignored
    #[tokio::test]
    #[ignore]
    async fn share_update_live() {
        let home = tempfile::tempdir().unwrap();
        // SAFETY: тест запускается один
        unsafe { std::env::set_var("HYTPOTCHI_HOME", home.path()) };
        let http = HttpClient::new().unwrap();
        let versions: Value = http
            .client
            .get("https://api.modrinth.com/v2/project/lithium/version?game_versions=%5B%221.20.1%22%5D&loaders=%5B%22fabric%22%5D")
            .send().await.unwrap().json().await.unwrap();
        let of = |v: &Value| {
            let f = &v["files"][0];
            ShareFile { kind: "mod".into(), name: f["filename"].as_str().unwrap().into(), sha1: f["hashes"]["sha1"].as_str().unwrap().into(), size: f["size"].as_u64().unwrap(), url: f["url"].as_str().unwrap().into() }
        };
        let list = versions.as_array().unwrap();
        let (new, old) = (of(&list[0]), of(&list[1]));
        let first = pack(vec![old.clone()]);
        let (inst, failed) = share::install(&http, &first, None, &|_, _, _| {}).await.unwrap();
        assert!(failed.is_empty());
        let id = inst.id.clone();
        share::save_origin(&id, &Origin { code: "C".into(), from: "A".into(), rev: 1, pack: first }).unwrap();
        let mods = instance_path(&id).unwrap().join("minecraft/mods");
        std::fs::write(mods.join("own.jar"), b"mine").unwrap();
        let world = instance_path(&id).unwrap().join("minecraft/saves/w/level.dat");
        std::fs::create_dir_all(world.parent().unwrap()).unwrap();
        std::fs::write(&world, b"world").unwrap();
        let seen = || {
            let mut n: Vec<String> = std::fs::read_dir(&mods).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into()).collect();
            n.sort();
            n
        };
        let before = seen();
        let bad = ShareFile { sha1: "0".repeat(40), ..new.clone() };
        assert!(apply(&http, &id, 2, pack(vec![bad]), &|_, _| {}).await.is_err());
        assert_eq!((seen(), share::load_origin(&id).unwrap().rev), (before.clone(), 1));

        apply(&http, &id, 2, pack(vec![new.clone()]), &|_, _| {}).await.unwrap();
        assert!(mods.join(&new.name).exists() && !mods.join(&old.name).exists() && mods.join("own.jar").exists());
        assert_eq!(share::load_origin(&id).unwrap().rev, 2);
        assert_eq!(std::fs::read(&world).unwrap(), b"world");
        // Откат возвращает и моды, и опись: обновление снова предложат
        repair::checkpoint(&instance_path(&id).unwrap(), true, false, true).unwrap();
        assert_eq!((seen(), share::load_origin(&id).unwrap().rev), (before, 1));
        let left = std::fs::read_dir(instance_path(&id).unwrap()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(".share-")).count();
        assert_eq!(left, 0);
    }
}
