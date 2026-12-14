//! Прошлые версии проекта Studio (ROADMAP 48, этап 3): `studio-history/<id>/` в каталоге сборки.
//!
//! Храним список модов, все .jar и папки конфигов. Трогаем только `mods` и
//! [`CONFIG_DIRS`] — миры, скриншоты и личные настройки игры не читаются и не меняются.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

use super::studio::GameOptions;
use crate::commands::content::{IndexEntry, ModIndex};
use crate::engine::core::paths::validate_segment;
use crate::engine::skins::cosmetics::MOD_FILE;

/// Те же папки, что уходят в .mrpack
pub(crate) use super::export::OVERRIDE_DIRS as CONFIG_DIRS;

const DIR: &str = "studio-history";
const INFO: &str = "snapshot.json";
/// Сколько прошлых версий храним
pub const KEEP: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct SavedMod {
    /// Имя без «.disabled»
    pub filename: String,
    pub enabled: bool,
    /// Связь с каталогом модов
    pub entry: Option<IndexEntry>,
}

impl SavedMod {
    pub fn version_id(&self) -> Option<&str> {
        self.entry.as_ref()?.version_id.as_deref()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub id: String,
    pub created_at: String,
    /// Версия проекта на момент сохранения
    pub version: String,
    pub description: String,
    pub changelog: String,
    /// Сохранена самим лаунчером перед откатом
    pub auto: bool,
    pub memory_mb: u32,
    pub jvm_args: String,
    pub loader_version: Option<String>,
    pub loader_pinned: bool,
    pub game: Option<GameOptions>,
    pub mods: Vec<SavedMod>,
}

/// Свежие — первыми
pub fn new_id() -> String {
    chrono::Utc::now().format("%Y%m%d-%H%M%S%6f").to_string()
}

pub(crate) fn reject_link(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                anyhow::ensure!(
                    meta.file_attributes() & 0x400 == 0,
                    "Ссылки в проекте не поддерживаются"
                );
            }
            anyhow::ensure!(!meta.is_symlink(), "Ссылки в проекте не поддерживаются");
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

fn snapshot_dir(project: &Path, id: &str) -> Result<PathBuf> {
    validate_segment(id)?;
    let root = project.join(DIR);
    reject_link(&root)?;
    reject_link(&root.join(id))?;
    Ok(root.join(id))
}

fn base_name(name: &str) -> &str {
    name.strip_suffix(".disabled").unwrap_or(name)
}

/// Моды в папке: (имя без «.disabled», включён). Мод косметики лаунчера не считаем.
fn jars(mods: &Path) -> Result<Vec<(String, bool)>> {
    reject_link(mods)?;
    if !mods.try_exists()? {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir(mods)? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("Нечитаемое имя файла"))?;
        let base = base_name(&name);
        if base.to_ascii_lowercase().ends_with(".jar") && base != MOD_FILE {
            reject_link(&entry.path())?;
            if entry.file_type()?.is_file() {
                out.push((base.to_owned(), name == base));
            }
        }
    }
    out.sort();
    Ok(out)
}

fn file_of(mods: &Path, filename: &str, enabled: bool) -> PathBuf {
    if enabled {
        mods.join(filename)
    } else {
        mods.join(format!("{filename}.disabled"))
    }
}

/// Что сейчас стоит в сборке
pub(crate) fn current_mods(mods: &Path, index: &ModIndex) -> Result<Vec<SavedMod>> {
    Ok(jars(mods)?
        .into_iter()
        .map(|(filename, enabled)| {
            let entry = index
                .entries
                .values()
                .find(|e| e.filename == filename)
                .cloned();
            SavedMod {
                filename,
                enabled,
                entry,
            }
        })
        .collect())
}

pub(crate) fn copy_tree(from: &Path, to: &Path) -> Result<()> {
    for e in walkdir::WalkDir::new(from).into_iter() {
        let e = e.context("Не удалось прочитать папку настроек")?;
        reject_link(e.path())?;
        let target = to.join(e.path().strip_prefix(from)?);
        if e.file_type().is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if e.file_type().is_file() {
            std::fs::copy(e.path(), &target)
                .with_context(|| format!("Не удалось скопировать {}", e.path().display()))?;
        }
    }
    Ok(())
}

// Проверяем содержимое до первого изменения в рабочем проекте.
fn digest(root: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    for entry in walkdir::WalkDir::new(root).sort_by_file_name() {
        let entry = entry?;
        reject_link(entry.path())?;
        let relative = entry.path().strip_prefix(root)?;
        if relative == Path::new("checksum") {
            continue;
        }
        hash.update(relative.as_os_str().as_encoded_bytes());
        hash.update([0, entry.file_type().is_file() as u8]);
        if entry.file_type().is_file() {
            let mut file = std::fs::File::open(entry.path())?;
            hash.update(file.metadata()?.len().to_le_bytes());
            std::io::copy(&mut file, &mut hash)?;
        }
    }
    Ok(format!("{:x}", hash.finalize()))
}

pub(crate) fn verified(project: &Path, id: &str) -> Result<Snapshot> {
    let root = snapshot_dir(project, id)?;
    let checksum = std::fs::read_to_string(root.join("checksum"))?;
    anyhow::ensure!(
        digest(&root)? == checksum,
        "Снимок повреждён. Проект оставлен без изменений"
    );
    load(project, id)
}

/// Сохранить снимок. `snap.mods` уже собраны из `game_dir/mods`.
pub(crate) fn create(project: &Path, game_dir: &Path, snap: &Snapshot) -> Result<()> {
    reject_link(&game_dir.join("mods"))?;
    let dest = snapshot_dir(project, &snap.id)?;
    // Сначала во временную папку: оборванное сохранение не оставит половину снимка
    let tmp = project.join(DIR).join(format!("{}.tmp", snap.id));
    let _ = std::fs::remove_dir_all(&tmp);
    let files = tmp.join("files");
    std::fs::create_dir_all(files.join("mods"))?;
    let result = (|| {
        let mut names = HashSet::new();
        for m in &snap.mods {
            anyhow::ensure!(
                names.insert(m.filename.to_lowercase()),
                "Две копии одного мода: {}",
                m.filename
            );
            reject_link(&file_of(&game_dir.join("mods"), &m.filename, m.enabled))?;
            std::fs::copy(
                file_of(&game_dir.join("mods"), &m.filename, m.enabled),
                files.join("mods").join(&m.filename),
            )
            .with_context(|| format!("Не удалось сохранить {}", m.filename))?;
        }
        for dir in CONFIG_DIRS {
            let from = game_dir.join(dir);
            reject_link(&from)?;
            if from.try_exists()? {
                anyhow::ensure!(from.is_dir(), "Вместо папки настроек найден файл");
                copy_tree(&from, &files.join(dir))?;
            }
        }
        std::fs::write(tmp.join(INFO), serde_json::to_vec_pretty(snap)?)?;
        std::fs::write(tmp.join("checksum"), digest(&tmp)?)?;
        std::fs::rename(&tmp, &dest)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    result
}

pub(crate) fn load(project: &Path, id: &str) -> Result<Snapshot> {
    let data =
        std::fs::read(snapshot_dir(project, id)?.join(INFO)).context("Эта версия не найдена")?;
    let snap: Snapshot = serde_json::from_slice(&data).context("Сохранённая версия повреждена")?;
    anyhow::ensure!(snap.id == id, "Неверный номер снимка");
    for m in &snap.mods {
        anyhow::ensure!(
            m.filename.to_ascii_lowercase().ends_with(".jar")
                && !m.filename.contains(['/', '\\', ':'])
                && m.filename != MOD_FILE
                && m.entry.as_ref().is_none_or(|e| e.filename == m.filename),
            "Неверное имя мода"
        );
    }
    Ok(snap)
}

/// Все снимки, свежие первыми
pub(crate) fn list(project: &Path) -> Vec<Snapshot> {
    let Ok(entries) = std::fs::read_dir(project.join(DIR)) else {
        return Vec::new();
    };
    let mut out: Vec<Snapshot> = entries
        .flatten()
        .filter_map(|e| load(project, e.file_name().to_str()?).ok())
        .collect();
    out.sort_by(|a, b| b.id.cmp(&a.id));
    out
}

/// Оставить [`KEEP`] последних; `protect` не удаляем, даже если он самый старый
pub fn prune(project: &Path, protect: Option<&str>) {
    let all = list(project);
    let mut extra = all.len().saturating_sub(KEEP);
    for snap in all.iter().rev() {
        if extra == 0 {
            break;
        }
        if protect == Some(snap.id.as_str()) {
            continue;
        }
        if let Ok(dir) = snapshot_dir(project, &snap.id) {
            let _ = std::fs::remove_dir_all(dir);
        }
        extra -= 1;
    }
}

/// Восстанавливаем версии локально, даже без доступа к каталогу.
pub(crate) fn apply_mods(
    project: &Path,
    snap: &Snapshot,
    mods: &Path,
    index: &mut ModIndex,
) -> Result<()> {
    let own = snapshot_dir(project, &snap.id)?.join("files").join("mods");
    reject_link(mods)?;
    std::fs::create_dir_all(mods)?;
    for m in &snap.mods {
        let src = own.join(&m.filename);
        reject_link(&src)?;
        anyhow::ensure!(src.is_file(), "Не найден мод {}", m.filename);
    }
    for (name, enabled) in jars(mods)? {
        if !snap
            .mods
            .iter()
            .any(|m| m.filename == name && m.enabled == enabled)
        {
            std::fs::remove_file(file_of(mods, &name, enabled))?;
        }
    }
    index.entries.retain(|_, e| e.kind != "mod");
    for m in &snap.mods {
        let path = file_of(mods, &m.filename, m.enabled);
        reject_link(&path)?;
        std::fs::copy(own.join(&m.filename), path)?;
        if let Some(e) = &m.entry {
            index.entries.insert(e.project_id.clone(), e.clone());
        }
    }
    Ok(())
}

/// Вернуть папки конфигов такими, какими они были в снимке
pub fn restore_configs(project: &Path, id: &str, game_dir: &Path) -> Result<()> {
    let files = snapshot_dir(project, id)?.join("files");
    for dir in CONFIG_DIRS {
        let (from, to) = (files.join(dir), game_dir.join(dir));
        let token = uuid::Uuid::new_v4();
        let new = game_dir.join(format!("{dir}.{token}.new"));
        let old = game_dir.join(format!("{dir}.{token}.old"));
        reject_link(&from)?;
        reject_link(&to)?;
        if from.is_dir() {
            copy_tree(&from, &new)?;
        }
        if to.exists() {
            std::fs::rename(&to, &old)
                .with_context(|| format!("Папка {dir} занята другой программой"))?;
        }
        if new.exists() {
            if let Err(e) = std::fs::rename(&new, &to) {
                let _ = std::fs::rename(&old, &to);
                return Err(e).with_context(|| format!("Не удалось вернуть папку {dir}"));
            }
        }
        let _ = std::fs::remove_dir_all(&old);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(project: &str, version: &str, filename: &str) -> IndexEntry {
        IndexEntry {
            project_id: project.into(),
            title: project.into(),
            filename: filename.into(),
            kind: "mod".into(),
            icon_url: None,
            version_id: Some(version.into()),
            version_number: None,
            version_type: None,
        }
    }

    fn put(game: &Path, rel: &str, text: &str) {
        let path = game.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn get(game: &Path, rel: &str) -> Option<String> {
        std::fs::read_to_string(game.join(rel)).ok()
    }

    fn snap(id: &str, mods: Vec<SavedMod>) -> Snapshot {
        Snapshot {
            id: id.into(),
            created_at: String::new(),
            version: "1.0.0".into(),
            description: String::new(),
            changelog: String::new(),
            auto: false,
            memory_mb: 4096,
            jvm_args: String::new(),
            loader_version: None,
            loader_pinned: false,
            game: None,
            mods,
        }
    }

    #[test]
    fn restore_returns_mods_and_configs_but_never_worlds() {
        let dir = tempfile::tempdir().unwrap();
        let (project, game) = (dir.path(), dir.path().join("game"));
        put(&game, "mods/own.jar", "свой v1");
        put(&game, "mods/api.jar.disabled", "api");
        put(&game, "mods/sodium-1.jar", "s1");
        put(&game, "config/a.toml", "a=1");
        put(&game, "saves/World/level.dat", "мир");
        let mut index = ModIndex::default();
        for e in [
            entry("sodium", "s1", "sodium-1.jar"),
            entry("api", "a1", "api.jar"),
        ] {
            index.entries.insert(e.project_id.clone(), e);
        }
        let mods = current_mods(&game.join("mods"), &index).unwrap();
        assert_eq!(mods.len(), 3);
        create(project, &game, &snap("1", mods)).unwrap();

        // Всё поменяли: свой мод, версия Sodium, конфиги, лишние файлы — и поиграли
        put(&game, "mods/own.jar", "свой v2");
        put(&game, "mods/extra.jar", "лишний");
        put(&game, &format!("mods/{MOD_FILE}"), "косметика");
        std::fs::remove_file(game.join("mods/sodium-1.jar")).unwrap();
        put(&game, "mods/sodium-2.jar", "s2");
        index
            .entries
            .insert("sodium".into(), entry("sodium", "s2", "sodium-2.jar"));
        put(&game, "config/a.toml", "a=2");
        put(&game, "config/new.toml", "x");
        put(&game, "kubejs/script.js", "x");
        put(&game, "saves/World/level.dat", "мир после игры");

        let saved = load(project, "1").unwrap();
        apply_mods(project, &saved, &game.join("mods"), &mut index).unwrap();
        restore_configs(project, "1", &game).unwrap();

        assert_eq!(get(&game, "mods/own.jar").unwrap(), "свой v1");
        assert_eq!(get(&game, "mods/api.jar.disabled").unwrap(), "api");
        assert_eq!(get(&game, "mods/sodium-1.jar").unwrap(), "s1");
        assert_eq!(get(&game, "mods/sodium-2.jar"), None);
        assert_eq!(get(&game, "mods/extra.jar"), None);
        assert!(get(&game, &format!("mods/{MOD_FILE}")).is_some());
        assert_eq!(index.entries["sodium"].filename, "sodium-1.jar");
        assert_eq!(get(&game, "config/a.toml").unwrap(), "a=1");
        assert_eq!(get(&game, "config/new.toml"), None);
        assert_eq!(get(&game, "kubejs/script.js"), None);
        assert_eq!(
            get(&game, "saves/World/level.dat").unwrap(),
            "мир после игры"
        );
    }

    #[test]
    fn damaged_quest_file_blocks_restore() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path();
        put(p, "config/hytpotchi/quests.json", "original");
        create(p, p, &snap("1", vec![])).unwrap();
        verified(p, "1").unwrap();
        put(
            p,
            "studio-history/1/files/config/hytpotchi/quests.json",
            "modified",
        );
        assert!(verified(p, "1").is_err());
        assert_eq!(get(p, "config/hytpotchi/quests.json").unwrap(), "original");
    }

    #[test]
    fn keeps_three_newest_and_protected() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["1", "2", "3", "4", "5"] {
            create(dir.path(), dir.path(), &snap(id, vec![])).unwrap();
        }
        let ids = |p: &Path| list(p).into_iter().map(|s| s.id).collect::<Vec<_>>();
        prune(dir.path(), Some("1"));
        assert_eq!(ids(dir.path()), ["5", "4", "1"]);
        prune(dir.path(), None);
        assert_eq!(ids(dir.path()), ["5", "4", "1"]);
        assert!(load(dir.path(), "../x").is_err());
    }
}
