//! Modpack Studio (ROADMAP 48): проект — это обычная сборка плюс `studio.json` в её каталоге.
//! Нет файла — сборка не является проектом; сама сборка от Studio не меняется.

use std::path::Path;

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

const FILE: &str = "studio.json";
const DEFAULT_VERSION: &str = "1.0.0";
const MAX_VERSION: usize = 32;
const MAX_DESCRIPTION: usize = 2000;
const MAX_CHANGELOG: usize = 4000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    /// Версия проекта (не игры): попадает в .mrpack
    pub version: String,
    #[serde(default)]
    pub description: String,
    /// Что изменилось в этой версии
    #[serde(default)]
    pub changelog: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub version: Option<String>,
    pub description: Option<String>,
    pub changelog: Option<String>,
}

impl Meta {
    fn new(now: &str) -> Self {
        Meta {
            version: DEFAULT_VERSION.into(),
            description: String::new(),
            changelog: String::new(),
            created_at: now.into(),
            updated_at: now.into(),
        }
    }
}

fn clean_text(value: &str, max: usize, what: &str) -> Result<String> {
    let value = value.replace("\r\n", "\n");
    let value = value.trim();
    if value.chars().count() > max {
        bail!("{what}: не больше {max} символов");
    }
    Ok(value.to_string())
}

fn clean_version(value: &str) -> Result<String> {
    let value = value.trim();
    let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+');
    if value.is_empty() || value.len() > MAX_VERSION || !value.chars().all(allowed) {
        bail!("Версия проекта: латинские буквы, цифры и . - _ +, до {MAX_VERSION} символов");
    }
    Ok(value.to_string())
}

/// Проект в каталоге сборки; None — это обычная сборка
pub fn read(dir: &Path) -> Result<Option<Meta>> {
    let data = match std::fs::read(dir.join(FILE)) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e).context("Не удалось прочитать проект"),
    };
    Ok(Some(serde_json::from_slice(&data).context("Файл проекта повреждён")?))
}

/// Создать проект или изменить его. Ошибка проверки ничего не меняет на диске.
pub fn save(dir: &Path, patch: Patch) -> Result<Meta> {
    let now = chrono::Utc::now().to_rfc3339();
    let existing = read(dir);
    let broken = existing.is_err();
    let mut meta = existing.ok().flatten().unwrap_or_else(|| Meta::new(&now));
    if let Some(v) = patch.version {
        meta.version = clean_version(&v)?;
    }
    if let Some(v) = patch.description {
        meta.description = clean_text(&v, MAX_DESCRIPTION, "Описание")?;
    }
    if let Some(v) = patch.changelog {
        meta.changelog = clean_text(&v, MAX_CHANGELOG, "Список изменений")?;
    }
    meta.updated_at = now;

    let path = dir.join(FILE);
    // Испорченный файл не затираем молча — откладываем рядом
    if broken {
        std::fs::rename(&path, dir.join("studio.json.bad")).context("Файл проекта повреждён")?;
    }
    let tmp = dir.join("studio.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(&meta)?)?;
    std::fs::rename(tmp, path)?;
    Ok(meta)
}

/// Убрать сборку из Studio: удаляется только описание проекта
pub fn remove(dir: &Path) -> Result<()> {
    match std::fs::remove_file(dir.join(FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e).context("Не удалось убрать проект"),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patch(version: &str, description: &str) -> Patch {
        Patch { version: Some(version.into()), description: Some(description.into()), changelog: None }
    }

    #[test]
    fn plain_instance_is_not_a_project() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read(dir.path()).unwrap(), None);
        remove(dir.path()).unwrap();
    }

    #[test]
    fn create_update_remove() {
        let dir = tempfile::tempdir().unwrap();
        let created = save(dir.path(), Patch::default()).unwrap();
        assert_eq!(created.version, "1.0.0");

        let updated = save(dir.path(), patch(" 1.1.0 ", "  Выживание\r\nс друзьями ")).unwrap();
        assert_eq!(updated.version, "1.1.0");
        assert_eq!(updated.description, "Выживание\nс друзьями");
        assert_eq!(updated.created_at, created.created_at);
        assert_eq!(read(dir.path()).unwrap(), Some(updated));

        remove(dir.path()).unwrap();
        assert_eq!(read(dir.path()).unwrap(), None);
    }

    #[test]
    fn invalid_values_change_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let saved = save(dir.path(), patch("2.0", "текст")).unwrap();
        for bad in ["", "1 0", "версия", &"1".repeat(33)] {
            assert!(save(dir.path(), patch(bad, "другой")).is_err(), "{bad:?}");
        }
        assert!(save(dir.path(), patch("2.1", &"а".repeat(2001))).is_err());
        assert_eq!(read(dir.path()).unwrap(), Some(saved));
    }

    #[test]
    fn broken_file_is_kept_aside() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), "{не json").unwrap();
        assert!(read(dir.path()).is_err());
        save(dir.path(), Patch::default()).unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join("studio.json.bad")).unwrap(), "{не json");
        assert!(read(dir.path()).unwrap().is_some());
    }
}
