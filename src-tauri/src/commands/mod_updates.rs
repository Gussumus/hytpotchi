//! Обновление активных модов из индекса. Версии повторно проверяются перед установкой.
use super::{
    content::{self, err, IndexEntry, ModIndex, MrVersion},
    curseforge, repair, studio_advanced,
};
use crate::engine::{
    core::{http::HttpClient, paths::instance_path, safepath::safe_file_name},
    game::GameWatcher,
    profiles::{
        store::{self, Instance},
        studio_history,
    },
};
use anyhow::{ensure, Context, Result};
use futures::{stream, StreamExt};
use serde::Serialize;
use std::{collections::BTreeMap, fs, path::Path};
use tauri::{command, State};

#[derive(Serialize)]
pub struct Update {
    project: String,
    title: String,
    current: String,
    next: String,
    version: String,
}

#[derive(Serialize, Default)]
pub struct Report {
    updates: Vec<Update>,
    skipped: Vec<String>,
    checked: usize,
}

enum Source {
    Modrinth(MrVersion),
    CurseForge(curseforge::CfFile),
}

fn latest<'a>(list: &'a [MrVersion], project: &str, old: &str) -> Result<Option<&'a MrVersion>> {
    let previous = list
        .iter()
        .find(|v| v.id == old && v.project_id == project)
        .context("Текущая версия не найдена в каталоге")?;
    Ok(list
        .iter()
        .filter(|v| {
            v.project_id == project
                && v.version_type == "release"
                && v.date_published > previous.date_published
                && v.file().is_some()
        })
        .max_by_key(|v| &v.date_published))
}

async fn candidate(
    http: &HttpClient,
    inst: &Instance,
    entry: &IndexEntry,
    active: &BTreeMap<String, String>,
) -> Result<Option<(Update, Source)>> {
    let id = &entry.project_id;
    let old = entry
        .version_id
        .as_deref()
        .context("Нет номера установленной версии")?;
    let (version, next, source) = if let Some(cf) = id.strip_prefix("cf:") {
        let project = cf.parse()?;
        let mut files = curseforge::resolve(
            http,
            project,
            Some(&inst.game_version),
            inst.loader.as_deref(),
        )
        .await?
        .into_iter();
        let file = files.next().context("Нет совместимых файлов CurseForge")?;
        ensure!(
            file.mod_id == project && file.kind == "mod",
            "Не совпадает проект CurseForge"
        );
        if file.file_id
            <= old
                .strip_prefix("cf:")
                .context("Неизвестная версия CurseForge")?
                .parse::<u64>()?
        {
            return Ok(None);
        }
        for dep in files {
            ensure!(
                active.contains_key(&format!("cf:{}", dep.mod_id)),
                "Сначала установите зависимость {}",
                dep.file_name
            );
        }
        (
            format!("cf:{}", file.file_id),
            file.file_name.clone(),
            Source::CurseForge(file),
        )
    } else {
        let loaders = content::loaders_for(inst, "mod")?;
        let versions = content::compatible_versions(http, id, inst, &loaders).await?;
        let Some(v) = latest(&versions, id, old)? else {
            return Ok(None);
        };
        ensure!(
            v.loaders.iter().any(|l| loaders.contains(l))
                && v.game_versions.contains(&inst.game_version),
            "Версия несовместима"
        );
        for dep in &v.dependencies {
            let present = dep.project_id.as_ref().and_then(|p| active.get(p));
            if dep.dependency_type == "required" {
                ensure!(
                    present.is_some()
                        && (dep.version_id.is_none() || dep.version_id.as_ref() == present),
                    "Отсутствует подходящая зависимость {}",
                    dep.project_id.as_deref().unwrap_or("Modrinth")
                );
            } else if dep.dependency_type == "incompatible" {
                ensure!(
                    present.is_none()
                        || (dep.version_id.is_some() && dep.version_id.as_ref() != present),
                    "Конфликт с установленным модом"
                );
            }
        }
        let file = v.file().unwrap();
        ensure!(
            file.hashes.contains_key("sha512") || file.hashes.contains_key("sha1"),
            "Нет хеша файла"
        );
        (
            v.id.clone(),
            v.version_number.clone(),
            Source::Modrinth(v.clone()),
        )
    };
    Ok(Some((
        Update {
            project: id.clone(),
            title: entry.title.clone(),
            current: entry
                .version_number
                .clone()
                .unwrap_or_else(|| entry.filename.clone()),
            next,
            version,
        },
        source,
    )))
}

fn active_mods(index: &ModIndex, mods: &Path) -> BTreeMap<String, String> {
    index
        .entries
        .iter()
        .filter(|(key, e)| {
            **key == e.project_id
                && e.kind == "mod"
                && e.filename.ends_with(".jar")
                && safe_file_name(&e.filename).is_ok_and(|name| name == e.filename)
                && mods.join(&e.filename).is_file()
        })
        .map(|(key, e)| (key.clone(), e.version_id.clone().unwrap_or_default()))
        .collect()
}

#[command]
pub async fn mod_updates(
    http: State<'_, HttpClient>,
    instance_id: String,
) -> Result<Report, String> {
    find(&http, &instance_id).await.map_err(err)
}

async fn find(http: &HttpClient, instance_id: &str) -> Result<Report> {
    let inst = store::get(instance_id)?;
    let dir = instance_path(instance_id)?;
    let mut index = content::load_index(instance_id);
    // Моды, которые положили руками или принесли с импортом, лаунчер ещё не знает
    match content::identify_unknown(http, instance_id, &mut index).await {
        Ok(()) => content::save_index(instance_id, &index)?,
        Err(e) => log::warn!("Не удалось опознать моды: {e:#}"),
    }
    let active = active_mods(&index, &dir.join("minecraft/mods"));
    let by_file = index.by_file();
    let mut report = Report::default();
    let mut tasks = Vec::new();
    for entry in active.keys().map(|id| &index.entries[id]) {
        if by_file[entry.filename.as_str()].project_id != entry.project_id {
            continue;
        }
        let request = candidate(http, &inst, entry, &active);
        tasks.push(async move { (&entry.title, request.await) });
    }
    let results = stream::iter(tasks).buffered(4).collect::<Vec<_>>().await;
    for (name, result) in results {
        match result {
            Ok(Some((update, _))) => {
                report.checked += 1;
                report.updates.push(update)
            }
            Ok(None) => report.checked += 1,
            Err(e) => report.skipped.push(format!("{name} · {e}")),
        }
    }
    Ok(report)
}

/// Обновить выбранное. Что не подходит остальным модам, остаётся прежним; возвращает такие моды с причиной
async fn apply(http: &HttpClient, id: &str, selected: BTreeMap<String, String>) -> Result<Vec<String>> {
    ensure!(!selected.is_empty(), "Выберите моды");
    let inst = store::get(id)?;
    let dir = instance_path(id)?;
    let mods = dir.join("minecraft/mods");
    for path in [
        &dir,
        &dir.join("minecraft"),
        &mods,
        &dir.join("content.json"),
    ] {
        studio_history::reject_link(path)?;
    }
    let old_index = fs::read(dir.join("content.json"))?;
    let mut index: ModIndex = serde_json::from_slice(&old_index)?;
    let mut active = active_mods(&index, &mods);
    for (key, version) in &selected {
        ensure!(
            active.contains_key(key),
            "Список модов изменился. Повторите проверку."
        );
        active.insert(key.clone(), version.clone());
    }
    let stage = tempfile::Builder::new()
        .prefix(".updates-")
        .tempdir_in(&dir)?;
    let next = stage.path().join("next");
    let target = next.join("minecraft/mods");
    let downloads = stage.path().join("downloads");
    fs::create_dir_all(&downloads)?;
    let mut changes = Vec::new();
    let mut held = Vec::new();
    for (key, version) in selected {
        let entry = &index.entries[&key];
        let (update, source) = candidate(http, &inst, entry, &active)
            .await?
            .context("Обновление устарело")?;
        ensure!(
            update.version == version,
            "Версия изменилась. Проверьте обновления заново."
        );
        let name = match source {
            Source::Modrinth(v) => content::download_to(http, &downloads, &v).await?,
            Source::CurseForge(file) => curseforge::fetch(http, &file, &downloads).await?,
        };
        ensure!(
            name.ends_with(".jar")
                && (entry.filename == name || !mods.join(&name).try_exists()?)
                && !mods.join(format!("{name}.disabled")).try_exists()?,
            "Имя файла уже занято или неверное: {name}"
        );
        let jar = repair::inspect_jar(&downloads.join(&name))?;
        if repair::fits_loader(&jar, inst.loader.as_deref().unwrap_or_default()) == Some(false) {
            held.push(format!("{} · новая версия для другого загрузчика", update.title));
            continue;
        }
        changes.push((update, name));
    }
    ensure!(
        fs::read(dir.join("content.json"))? == old_index,
        "Состав сборки изменился"
    );
    studio_history::copy_tree(&mods, &target)?;
    for (update, name) in &changes {
        fs::remove_file(target.join(&index.entries[&update.project].filename))?;
        fs::rename(downloads.join(name), target.join(name))?;
    }
    // Каталог не знает, подойдёт ли новая версия другим модам: например, старому Iris — новый Sodium.
    // Моды, из-за которых появились проблемы, возвращаем к прежней версии и проверяем снова
    loop {
        let broken = super::studio_tools::new_problems(&inst, &mods, &target)?;
        if broken.is_empty() {
            break;
        }
        let (back, keep): (Vec<_>, Vec<_>) = changes.into_iter().partition(|(_, name)| broken.iter().any(|b| b.contains(name.as_str())));
        ensure!(!back.is_empty(), "Моды не обновлены: появятся проблемы. {}", broken.join("; "));
        for (update, name) in back {
            let old = &index.entries[&update.project].filename;
            fs::remove_file(target.join(&name))?;
            fs::copy(mods.join(old), target.join(old))?;
            let why = broken.iter().find(|b| b.contains(name.as_str())).unwrap();
            held.push(format!("{} · {why}", update.title));
        }
        changes = keep;
    }
    ensure!(!changes.is_empty(), "Моды не обновлены: новые версии не подойдут этой сборке. {}", held.join("; "));
    for (update, name) in changes {
        let entry = index.entries.get_mut(&update.project).unwrap();
        let old = entry.filename.clone();
        entry.version_id = Some(update.version);
        entry.version_number = Some(update.next);
        entry.version_type = Some("release".into());
        index.replace_file(&old, &name);
    }
    fs::write(
        next.join("content.json"),
        serde_json::to_vec_pretty(&index)?,
    )?;
    repair::checkpoint(&dir, true, false, false)?;
    studio_advanced::install_staged(
        &dir,
        stage,
        &["minecraft/mods".into(), "content.json".into()],
    )?;
    Ok(held)
}

#[command]
pub async fn mod_updates_apply(
    http: State<'_, HttpClient>,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    selected: BTreeMap<String, String>,
) -> Result<Vec<String>, String> {
    let _guard = watcher
        .begin_prepare(&instance_id)
        .ok_or("Сначала закройте игру")?;
    apply(&http, &instance_id, selected).await.map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Скачивает две версии Lithium в отдельный HYTPOTCHI_HOME"]
    async fn lithium_update_and_restore_live() -> Result<()> {
        use crate::engine::core::http::file_sha1;
        ensure!(
            std::env::var("HYTPOTCHI_HOME").is_ok(),
            "Нужна временная папка"
        );
        let inst = store::create("Lithium QA", "1.20.1", Some("fabric".into()), 2048, None)?;
        let http = HttpClient::new()?;
        let dir = instance_path(&inst.id)?;
        let mods = dir.join("minecraft/mods");
        let mut index = ModIndex::default();
        let initial = content::fetch_version(&http, "vuuAe7ZA").await?;
        let id = initial.project_id.clone();
        content::install_version(&http, &inst, &mut index, initial, 0).await?;
        content::save_index(&inst.id, &index)?;
        let original = mods.join(&index.entries[&id].filename);
        let before = file_sha1(&original).await?;
        let (update, _) = candidate(
            &http,
            &inst,
            &index.entries[&id],
            &active_mods(&index, &mods),
        )
        .await?
        .context("Нет новой версии Lithium")?;
        assert!(apply(
            &http,
            &inst.id,
            BTreeMap::from([(id.clone(), "stale".into())])
        )
        .await
        .is_err());
        assert_eq!(file_sha1(&original).await?, before);
        apply(
            &http,
            &inst.id,
            BTreeMap::from([(id.clone(), update.version.clone())]),
        )
        .await?;
        let updated = content::load_index(&inst.id);
        let new_path = mods.join(&updated.entries[&id].filename);
        assert_eq!(updated.entries[&id].version_id, Some(update.version));
        assert_ne!(file_sha1(&new_path).await?, before);
        assert!(!original.exists());
        repair::checkpoint(&dir, true, false, true)?;
        assert_eq!(file_sha1(&original).await?, before);
        assert_eq!(
            content::load_index(&inst.id).entries[&id]
                .version_id
                .as_deref(),
            Some("vuuAe7ZA")
        );
        assert!(!new_path.exists());
        Ok(())
    }

    #[tokio::test]
    #[ignore = "Скачивает JEI с зависимостями в отдельный HYTPOTCHI_HOME"]
    async fn curseforge_installed_version_live() -> Result<()> {
        ensure!(
            std::env::var("HYTPOTCHI_HOME").is_ok(),
            "Нужна временная папка"
        );
        let inst = store::create("JEI QA", "1.20.1", Some("forge".into()), 2048, None)?;
        let http = HttpClient::new()?;
        curseforge::install(&http, "cf:238222", &inst.id, false, None).await?;
        let index = content::load_index(&inst.id);
        let mods = instance_path(&inst.id)?.join("minecraft/mods");
        let active = active_mods(&index, &mods);
        ensure!(active.contains_key("cf:238222"), "Нет JEI");
        assert!(
            candidate(&http, &inst, &index.entries["cf:238222"], &active)
                .await?
                .is_none()
        );
        Ok(())
    }

    /// Обновить все моды в копии настоящей сборки и откатить (ROADMAP 43). Оригинал только читаем.
    /// HYT_COPY_OF=<папка сборки> cargo test --lib update_real_copy -- --ignored --nocapture
    #[tokio::test]
    #[ignore = "Нужна папка настоящей сборки в HYT_COPY_OF"]
    async fn update_real_copy() -> Result<()> {
        let from = std::path::PathBuf::from(std::env::var("HYT_COPY_OF")?);
        let home = tempfile::tempdir()?;
        // SAFETY: тест запускается один
        unsafe { std::env::set_var("HYTPOTCHI_HOME", home.path()) };
        let id = from.file_name().unwrap().to_string_lossy().into_owned();
        let dir = instance_path(&id)?;
        let mods = dir.join("minecraft/mods");
        fs::create_dir_all(&mods)?;
        for f in ["instance.json", "content.json"].iter().filter(|f| from.join(f).exists()) {
            fs::copy(from.join(f), dir.join(f))?;
        }
        studio_history::copy_tree(&from.join("minecraft/mods"), &mods)?;
        let state = || -> Result<BTreeMap<String, (u64, String)>> {
            fs::read_dir(&mods)?
                .flatten()
                .filter(|e| e.path().is_file())
                .map(|e| Ok((e.file_name().to_string_lossy().into_owned(), (e.metadata()?.len(), crate::engine::friends::files::hashes(&e.path())?.0))))
                .collect()
        };
        let before = state()?;
        let http = HttpClient::new()?;
        let report = find(&http, &id).await?;
        println!("{id}: файлов {}, проверено {}, обновлений {}, пропущено {}", before.len(), report.checked, report.updates.len(), report.skipped.len());
        for s in report.skipped.iter().take(4) {
            println!("  пропущено: {s}");
        }
        if report.updates.is_empty() {
            return Ok(());
        }
        let chosen: BTreeMap<_, _> = report.updates.iter().map(|u| (u.project.clone(), u.version.clone())).collect();
        let held = match apply(&http, &id, chosen).await {
            Ok(held) => held,
            Err(e) => {
                println!("  отказ: {e:#}");
                assert!(e.to_string().starts_with("Моды не обновлены"), "это не осознанный отказ, а сбой");
                assert_eq!(state()?, before, "после отказа файлы должны остаться прежними");
                return Ok(());
            }
        };
        for h in &held {
            println!("  оставлен прежним: {h}");
        }
        let inst = store::get(&id)?;
        assert!(super::super::studio_tools::new_problems(&inst, &from.join("minecraft/mods"), &mods)?.is_empty());
        let after = state()?;
        assert_eq!(after.len(), before.len(), "число модов не меняется");
        let index = content::load_index(&id);
        for u in &report.updates {
            assert!(after.contains_key(&index.entries[&u.project].filename), "нет файла {}", u.title);
        }
        repair::checkpoint(&dir, true, false, true)?;
        assert_eq!(state()?, before, "откат возвращает те же файлы");
        println!("  обновлено и откачено без потерь: {}", report.updates.len() - held.len());
        Ok(())
    }

    /// Мод с CurseForge привёл библиотеку, которая уже стояла с Modrinth: файл один, записей две
    #[test]
    fn one_file_two_records() {
        let mut index: ModIndex = serde_json::from_value(serde_json::json!({"entries": {
            "cf:1": {"projectId": "cf:1", "title": "", "filename": "lib-1.jar", "kind": "mod"},
            "Abc": {"projectId": "Abc", "title": "", "filename": "lib-1.jar", "kind": "mod"},
            "cf:2": {"projectId": "cf:2", "title": "", "filename": "mod.jar", "kind": "mod"},
        }}))
        .unwrap();
        assert_eq!((index.by_file().len(), index.by_file()["lib-1.jar"].project_id.as_str()), (2, "Abc"));
        index.replace_file("lib-1.jar", "lib-2.jar");
        let name = |id: &str| index.entries[id].filename.as_str();
        assert_eq!([name("Abc"), name("cf:1"), name("cf:2")], ["lib-2.jar", "lib-2.jar", "mod.jar"]);
    }

    #[test]
    fn only_new_releases_for_same_project() {
        let version = |id: &str, project: &str, channel: &str| {
            serde_json::from_value(serde_json::json!({
                "id":id,"project_id":project,"version_type":channel,"date_published":id,
                "files":[{"url":"","filename":"example.jar","size":1,"hashes":{}}]
            }))
            .unwrap()
        };
        let list = vec![
            version("3", "a", "beta"),
            version("4", "b", "release"),
            version("2", "a", "release"),
            version("1", "a", "release"),
        ];
        assert_eq!(latest(&list, "a", "1").unwrap().unwrap().id, "2");
        assert!(latest(&list, "a", "2").unwrap().is_none());
        assert!(latest(&list, "a", "5").is_err());
    }
}
