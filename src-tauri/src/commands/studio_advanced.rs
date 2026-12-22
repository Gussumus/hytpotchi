//! Продвинутый режим Studio (ROADMAP 48, этап 3): свои файлы и прошлые версии проекта.
//! Список модов, выбор точной версии и настройки сборки — те же команды, что на экране сборки.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::Serialize;
use tauri::{AppHandle, State, command};
use tauri_plugin_dialog::DialogExt;

use super::content::{err, load_index};
use crate::engine::content::mrpack::safe_relative;
use crate::engine::core::paths::{instance_game_dir, instance_mods_dir, instance_path};
use crate::engine::game::GameWatcher;
use crate::engine::profiles::store::{self, Instance};
use crate::engine::profiles::studio;
use crate::engine::profiles::studio_history::{self as history, CONFIG_DIRS, Snapshot};

type CmdResult<T> = Result<T, String>;

const BUSY: &str = "Сборка сейчас запущена — закройте игру и попробуйте снова";
/// Больше этого в окне лаунчера не правим
const MAX_TEXT: u64 = 512 * 1024;
const MAX_CONFIG: u64 = 64 * 1024 * 1024;
const TEXT_EXT: &[&str] = &[
    "toml",
    "json",
    "json5",
    "jsonc",
    "properties",
    "cfg",
    "conf",
    "ini",
    "txt",
    "yml",
    "yaml",
    "js",
    "zs",
    "snbt",
    "mcmeta",
];

/// Сборка должна быть проектом Studio
pub(super) fn project(instance_id: &str) -> Result<(Instance, studio::Meta)> {
    history::reject_link(&instance_path(instance_id)?)?;
    history::reject_link(&instance_game_dir(instance_id)?)?;
    history::reject_link(&instance_mods_dir(instance_id)?)?;
    let inst = store::get(instance_id)?;
    let meta =
        studio::read(&instance_path(instance_id)?)?.context("Эта сборка не проект Studio")?;
    Ok((inst, meta))
}

// ---------- Свои файлы ----------

#[derive(Serialize)]
pub struct ConfigFile {
    /// Путь от папки игры, например «config/sodium.json»
    path: String,
    size: u64,
    /// Текстовый и небольшой — можно править в лаунчере
    editable: bool,
}

fn is_text(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| TEXT_EXT.contains(&e.to_ascii_lowercase().as_str()))
}

fn config_files(game_dir: &Path) -> Vec<ConfigFile> {
    let mut out = Vec::new();
    for dir in CONFIG_DIRS {
        let files = walkdir::WalkDir::new(game_dir.join(dir))
            .follow_root_links(false)
            .sort_by_file_name()
            .into_iter()
            .filter_entry(|e| history::reject_link(e.path()).is_ok())
            .flatten()
            .filter(|e| e.file_type().is_file());
        for e in files {
            let Ok(rel) = e.path().strip_prefix(game_dir) else {
                continue;
            };
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            out.push(ConfigFile {
                path: rel.to_string_lossy().replace('\\', "/"),
                size,
                editable: size <= MAX_TEXT && is_text(e.path()),
            });
        }
    }
    out
}

/// Путь внутри папок конфигов; всё остальное (миры, options.txt, выход наружу) недоступно
fn config_path(game_dir: &Path, path: &str) -> Result<PathBuf> {
    let rel = safe_relative(path)?;
    let inside = rel
        .iter()
        .next()
        .is_some_and(|first| CONFIG_DIRS.iter().any(|d| first == *d));
    if !inside || path.contains(':') || rel.iter().count() < 2 {
        bail!(
            "Можно работать только с файлами в {}",
            CONFIG_DIRS.join(", ")
        );
    }
    let mut file = game_dir.to_owned();
    for part in rel.iter() {
        let name = part.to_string_lossy();
        if name.ends_with(['.', ' ']) {
            bail!("Недопустимый путь");
        }
        file.push(part);
        history::reject_link(&file)?;
    }
    Ok(file)
}

#[command]
pub async fn studio_files(instance_id: String) -> CmdResult<Vec<ConfigFile>> {
    project(&instance_id).map_err(err)?;
    Ok(config_files(&instance_game_dir(&instance_id).map_err(err)?))
}

#[derive(Serialize)]
pub struct FailedFile {
    name: String,
    reason: String,
}

#[derive(Serialize, Default)]
pub struct AddReport {
    added: Vec<String>,
    failed: Vec<FailedFile>,
}

fn add_config(src: &Path, dir: &Path) -> Result<()> {
    let name = src.file_name().context("Странное имя файла")?;
    if std::fs::metadata(src)?.len() > MAX_CONFIG {
        bail!("Файл больше 64 МБ");
    }
    std::fs::create_dir_all(dir)?;
    if dir.join(name).try_exists()? {
        bail!("Такой файл уже есть");
    }
    std::fs::copy(src, dir.join(name)).context("Не удалось скопировать файл")?;
    Ok(())
}

/// Выбрать файлы на компьютере и положить в проект. `folder` — «mods» или путь внутри папок конфигов.
#[command]
pub async fn studio_add_files(
    app: AppHandle,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    folder: String,
) -> CmdResult<AddReport> {
    let (inst, _) = project(&instance_id).map_err(err)?;
    let mods = folder == "mods";
    let game_dir = instance_game_dir(&instance_id).map_err(err)?;
    let target = if mods {
        game_dir.join("mods")
    } else {
        // Проверяем путь с именем файла внутри: сама папка «config» тоже подходит
        let probe =
            config_path(&game_dir, &format!("{}/x", folder.trim_matches('/'))).map_err(err)?;
        probe.parent().map(Path::to_path_buf).unwrap_or_default()
    };

    let dialog = app.dialog().file().set_title(if mods {
        "Выберите моды (.jar)"
    } else {
        "Выберите файлы настроек"
    });
    let dialog = if mods {
        dialog.add_filter("Мод", &["jar"])
    } else {
        dialog
    };
    let Some(picked) = dialog.blocking_pick_files() else {
        return Ok(AddReport::default());
    };

    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err(BUSY.into());
    };
    let mut report = AddReport::default();
    for file in picked {
        let src = file.into_path().map_err(|e| e.to_string())?;
        let name = src
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let result = if mods {
            super::drop::install_mod(&src, &inst).map(|_| ())
        } else {
            add_config(&src, &target)
        };
        match result {
            Ok(()) => report.added.push(name),
            Err(e) => report.failed.push(FailedFile {
                name,
                reason: format!("{e:#}"),
            }),
        }
    }
    Ok(report)
}

#[command]
pub async fn studio_read_file(instance_id: String, path: String) -> CmdResult<String> {
    let read = || -> Result<String> {
        project(&instance_id)?;
        let file = config_path(&instance_game_dir(&instance_id)?, &path)?;
        if std::fs::metadata(&file)?.len() > MAX_TEXT || !is_text(&file) {
            bail!("Этот файл в лаунчере не открыть");
        }
        String::from_utf8(std::fs::read(&file)?)
            .ok()
            .context("Файл не текстовый (или не в UTF-8)")
    };
    read().map_err(err)
}

#[command]
pub async fn studio_write_file(
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    path: String,
    text: String,
    expected: Option<String>,
) -> CmdResult<()> {
    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err(BUSY.into());
    };
    project(&instance_id).map_err(err)?;
    write_config(
        &instance_game_dir(&instance_id).map_err(err)?,
        &path,
        &text,
        expected.as_deref(),
    )
    .map_err(err)
}

fn write_config(game: &Path, path: &str, text: &str, expected: Option<&str>) -> Result<()> {
    let file = config_path(game, path)?;
    if text.len() as u64 > MAX_TEXT || !is_text(&file) {
        bail!("Этот файл в лаунчере не сохранить");
    }
    if let Some(old) = expected {
        if std::fs::metadata(&file)?.len() > MAX_TEXT || std::fs::read_to_string(&file)? != old {
            bail!("Файл изменился на диске. Откройте его заново");
        }
    } else if file.try_exists()? {
        bail!("Такой файл уже есть");
    }
    std::fs::create_dir_all(file.parent().context("Нет папки")?)?;
    let tmp = file.with_extension(uuid::Uuid::new_v4().to_string());
    std::fs::write(&tmp, text)?;
    if let Err(e) = std::fs::rename(&tmp, &file) {
        let _ = std::fs::remove_file(tmp);
        return Err(e.into());
    }
    Ok(())
}

#[command]
pub async fn studio_remove_file(
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    path: String,
) -> CmdResult<()> {
    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err(BUSY.into());
    };
    let remove = || -> Result<()> {
        project(&instance_id)?;
        std::fs::remove_file(config_path(&instance_game_dir(&instance_id)?, &path)?)
            .context("Не удалось удалить файл")
    };
    remove().map_err(err)
}

// ---------- Версии ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    id: String,
    created_at: String,
    version: String,
    changelog: String,
    auto: bool,
    mods: usize,
    /// Свои файлы: лежат в версии копиями
    own: usize,
}

fn info(s: Snapshot) -> VersionInfo {
    VersionInfo {
        own: s.mods.iter().filter(|m| m.version_id().is_none()).count(),
        mods: s.mods.len(),
        id: s.id,
        created_at: s.created_at,
        version: s.version,
        changelog: s.changelog,
        auto: s.auto,
    }
}

#[command]
pub async fn studio_versions(instance_id: String) -> CmdResult<Vec<VersionInfo>> {
    project(&instance_id).map_err(err)?;
    Ok(history::list(&instance_path(&instance_id).map_err(err)?)
        .into_iter()
        .map(info)
        .collect())
}

/// Снимок того, что сейчас в проекте
fn snapshot(inst: &Instance, meta: &studio::Meta, changelog: &str, auto: bool) -> Result<Snapshot> {
    let snap = Snapshot {
        id: history::new_id(),
        created_at: chrono::Utc::now().to_rfc3339(),
        version: meta.version.clone(),
        description: meta.description.clone(),
        changelog: changelog.to_string(),
        auto,
        memory_mb: inst.memory_mb,
        jvm_args: inst.jvm_args.clone(),
        loader_version: inst.loader_version.clone(),
        loader_pinned: inst.loader_pinned,
        game: meta.game.clone(),
        mods: history::current_mods(&instance_mods_dir(&inst.id)?, &load_index(&inst.id))?,
    };
    history::create(
        &instance_path(&inst.id)?,
        &instance_game_dir(&inst.id)?,
        &snap,
    )?;
    Ok(snap)
}

/// «Сохранить версию»: номер и список изменений записываются в проект, состояние — в историю
#[command]
pub async fn studio_version_save(
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    version: String,
    changelog: String,
) -> CmdResult<()> {
    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err(BUSY.into());
    };
    let (inst, old) = project(&instance_id).map_err(err)?;
    let dir = instance_path(&instance_id).map_err(err)?;
    let patch = studio::Patch {
        version: Some(version),
        changelog: Some(changelog),
        ..Default::default()
    };
    let meta = studio::save(&dir, patch).map_err(err)?;
    if let Err(e) = snapshot(&inst, &meta, &meta.changelog, false) {
        studio::write(&dir, &old).map_err(err)?;
        return Err(err(e));
    }
    history::prune(&dir, None);
    Ok(())
}

/// Перед откатом сохраняем текущее состояние, включая все файлы модов.
#[command]
pub async fn studio_version_restore(
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    version_id: String,
) -> CmdResult<()> {
    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err(BUSY.into());
    };
    restore(&instance_id, &version_id).map_err(err)
}

fn restore(instance_id: &str, id: &str) -> Result<()> {
    let dir = instance_path(instance_id)?;
    let (inst, meta) = project(instance_id)?;
    let target = history::verified(&dir, id)?;
    snapshot(&inst, &meta, &meta.changelog, true)?;
    let stage = tempfile::Builder::new()
        .prefix(".restore-")
        .tempdir_in(&dir)?;
    let next = stage.path().join("next");
    let game = next.join("minecraft");
    let mods = game.join("mods");
    std::fs::create_dir_all(&mods)?;
    let current = instance_mods_dir(instance_id)?;
    if current.exists() {
        history::copy_tree(&current, &mods)?;
    }
    let mut index = load_index(instance_id);
    history::apply_mods(&dir, &target, &mods, &mut index)?;
    std::fs::write(
        next.join("content.json"),
        serde_json::to_vec_pretty(&index)?,
    )?;
    history::restore_configs(&dir, id, &game)?;

    let mut inst = inst;
    inst.memory_mb = target.memory_mb;
    inst.jvm_args = target.jvm_args.clone();
    if inst.loader_version != target.loader_version && target.loader_pinned {
        inst.version_id = None;
        inst.loader_version = target.loader_version.clone();
    }
    inst.loader_pinned = target.loader_pinned;
    std::fs::write(
        next.join("instance.json"),
        serde_json::to_vec_pretty(&inst)?,
    )?;

    let mut meta = meta;
    meta.version = target.version.clone();
    meta.description = target.description.clone();
    meta.changelog = target.changelog.clone();
    meta.game_pending = target.game.is_some();
    meta.game = target.game.clone();
    meta.updated_at = chrono::Utc::now().to_rfc3339();
    studio::write(&next, &meta)?;
    let mut paths = vec![PathBuf::from("minecraft/mods")];
    paths.extend(
        CONFIG_DIRS
            .iter()
            .map(|name| Path::new("minecraft").join(name)),
    );
    paths.extend(["content.json", "instance.json", "studio.json"].map(PathBuf::from));
    install_staged(&dir, stage, &paths)?;
    history::prune(&dir, Some(id));

    Ok(())
}

// Все копии подготовлены на том же томе. При ошибке отменяем замены в обратном порядке.
pub(super) fn install_staged(dir: &Path, stage: tempfile::TempDir, paths: &[PathBuf]) -> Result<()> {
    let next = stage.path().join("next");
    let old = stage.path().join("previous");
    let mut journal = Vec::new();
    let result = (|| -> Result<()> {
        for rel in paths {
            let dest = dir.join(rel);
            let fresh = next.join(rel);
            let saved = old.join(rel);
            history::reject_link(&dest)?;
            std::fs::create_dir_all(saved.parent().unwrap())?;
            let existed = dest.try_exists()?;
            if existed {
                std::fs::rename(&dest, &saved)?;
            }
            journal.push((dest.clone(), fresh.clone(), saved, existed, false));
            if fresh.try_exists()? {
                std::fs::rename(&fresh, &dest)?;
                journal.last_mut().unwrap().4 = true;
            }
        }
        Ok(())
    })();
    if let Err(cause) = result {
        let mut failed = false;
        for (dest, fresh, saved, existed, installed) in journal.into_iter().rev() {
            if installed && std::fs::rename(&dest, &fresh).is_err() {
                failed = true;
                continue;
            }
            if existed && std::fs::rename(&saved, &dest).is_err() {
                failed = true;
            }
        }
        if failed {
            bail!(
                "Ошибка восстановления ({cause}). Исходные файлы сохранены в {}",
                stage.keep().display()
            );
        }
        return Err(cause).context("Не удалось заменить файлы. Изменения отменены");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_restore_round_trip() -> Result<()> {
        // Never change shared process paths while other tests are running.
        if std::env::var_os("HYT_RESTORE_FIXTURE").is_none() {
            let root = tempfile::tempdir()?;
            let result = std::process::Command::new(std::env::current_exe()?)
                .args(["project_restore_round_trip", "--nocapture"])
                .env("HYTPOTCHI_HOME", root.path())
                .env("HYT_RESTORE_FIXTURE", root.path())
                .output()?;
            assert!(result.status.success(), "{}{}", String::from_utf8_lossy(&result.stdout),
                String::from_utf8_lossy(&result.stderr));
            assert!(root.path().join("passed").exists());
            return Ok(());
        }
        let root = PathBuf::from(std::env::var("HYT_RESTORE_FIXTURE")?);
        assert_eq!(root, PathBuf::from(std::env::var("HYTPOTCHI_HOME")?));
        let inst = store::create("Studio round trip", "1.20.1", None, 2048, None)?;
        let dir = instance_path(&inst.id)?;
        assert!(dir.starts_with(&root));
        let game = instance_game_dir(&inst.id)?;
        let config = game.join("config/example.toml");
        let world = game.join("saves/fixture/level.dat");
        for path in [&config, &world] {
            std::fs::create_dir_all(path.parent().unwrap())?;
            std::fs::write(path, "old")?;
        }
        let save = |version: &str| studio::save(&dir, studio::Patch {
            version: Some(version.into()), ..Default::default()
        });
        let first = snapshot(&inst, &save("1.0.0")?, "first", false)?;
        save("2.0.0")?;
        std::fs::write(&config, "new")?;
        std::fs::write(&world, "progress")?;
        restore(&inst.id, &first.id)?;
        assert_eq!(project(&inst.id)?.1.version, "1.0.0");
        assert_eq!(std::fs::read_to_string(&config)?, "old");
        assert_eq!(std::fs::read_to_string(&world)?, "progress");
        let backup = history::list(&dir).into_iter().find(|s| s.auto).context("missing auto backup")?;
        restore(&inst.id, &backup.id)?;
        assert_eq!(project(&inst.id)?.1.version, "2.0.0");
        assert_eq!(std::fs::read_to_string(config)?, "new");
        assert_eq!(std::fs::read_to_string(world)?, "progress");
        std::fs::write(root.join("passed"), "ok")?;
        Ok(())
    }

    #[test]
    fn failed_restore_reverts_prior_swaps() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let stage = tempfile::tempdir_in(dir.path())?;
        let next = stage.path().join("next");
        std::fs::create_dir_all(next.join("mods"))?;
        std::fs::create_dir_all(dir.path().join("mods"))?;
        std::fs::write(dir.path().join("mods/original.jar"), b"before")?;
        std::fs::write(next.join("mods/new.jar"), b"after")?;
        std::fs::write(dir.path().join("content.json"), b"old")?;
        std::fs::write(next.join("content.json"), b"new")?;
        std::fs::create_dir_all(next.join("missing"))?;
        std::fs::write(next.join("missing/config"), b"x")?;
        assert!(
            install_staged(
                dir.path(),
                stage,
                &["mods", "content.json", "missing/config"].map(PathBuf::from)
            )
            .is_err()
        );
        assert_eq!(
            std::fs::read(dir.path().join("mods/original.jar"))?,
            b"before"
        );
        assert!(!dir.path().join("mods/new.jar").exists());
        assert_eq!(std::fs::read(dir.path().join("content.json"))?, b"old");
        Ok(())
    }

    #[test]
    fn quest_document_never_overwrites_a_newer_edit() {
        let root = tempfile::tempdir().unwrap();
        let game = root.path();
        let path = "config/hytpotchi/quests.json";
        write_config(game, path, "first", None).unwrap();
        assert!(write_config(game, path, "second", None).is_err());
        write_config(game, path, "second", Some("first")).unwrap();
        assert!(write_config(game, path, "third", Some("first")).is_err());
        assert_eq!(std::fs::read_to_string(game.join(path)).unwrap(), "second");
        assert!(write_config(game, "config/app.exe", "", None).is_err());
    }

    #[test]
    fn only_config_folders_are_reachable() {
        let game = Path::new("game");
        assert!(config_path(game, "config/sodium.json").is_ok());
        assert!(config_path(game, "kubejs/server_scripts/a.js").is_ok());
        for bad in [
            "saves/World/level.dat",
            "options.txt",
            "config",
            "config/../saves/a",
            "../a",
            "config/a:b",
        ] {
            assert!(config_path(game, bad).is_err(), "{bad}");
        }
    }
}
