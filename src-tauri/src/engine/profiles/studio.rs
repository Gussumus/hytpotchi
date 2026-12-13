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
    /// Настройки игры проекта (продвинутый режим): уходят в options.txt и в .mrpack
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game: Option<GameOptions>,
    /// Настройки ещё не записаны в options.txt: запишем перед следующим запуском
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub game_pending: bool,
}

/// Настройки игры, которые задаёт автор проекта. Чего нет, то оставляем как есть.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameOptions {
    /// Дальность прорисовки, чанки
    pub render_distance: Option<u32>,
    /// Угол обзора, градусы
    pub fov: Option<u32>,
    /// Яркость, проценты
    pub brightness: Option<u32>,
    /// Масштаб интерфейса; 0 — авто
    pub gui_scale: Option<u32>,
    /// Предел кадров; 260 — без предела
    pub max_fps: Option<u32>,
}

impl GameOptions {
    fn cleaned(self) -> Self {
        GameOptions {
            render_distance: self.render_distance.map(|v| v.clamp(2, 32)),
            fov: self.fov.map(|v| v.clamp(30, 110)),
            brightness: self.brightness.map(|v| v.min(100)),
            gui_scale: self.gui_scale.map(|v| v.min(4)),
            max_fps: self.max_fps.map(|v| v.clamp(10, 260)),
        }
    }

    /// Строки options.txt в том виде, как их пишет игра
    fn lines(&self) -> Vec<(&'static str, String)> {
        [
            ("renderDistance", self.render_distance.map(|v| v.to_string())),
            // В файле угол обзора хранится долей: 0.0 = 70°, 1.0 = 110°
            ("fov", self.fov.map(|v| format!("{:?}", (f64::from(v) - 70.0) / 40.0))),
            ("gamma", self.brightness.map(|v| format!("{:?}", f64::from(v) / 100.0))),
            ("guiScale", self.gui_scale.map(|v| v.to_string())),
            ("maxFps", self.max_fps.map(|v| v.to_string())),
        ]
        .into_iter()
        .filter_map(|(k, v)| Some((k, v?)))
        .collect()
    }
}

/// options.txt с настройками проекта; остальные строки не меняются
pub fn apply_options(current: &str, game: &GameOptions) -> String {
    let mut lines = crate::engine::game::shared_options::parse(current);
    for (key, value) in game.lines() {
        match lines.iter_mut().find(|(k, _)| k == key) {
            Some(line) => line.1 = value,
            None => lines.push((key.to_string(), value)),
        }
    }
    lines.iter().map(|(k, v)| format!("{k}:{v}\n")).collect()
}

/// Перед запуском: записать ещё не применённые настройки проекта в options.txt.
/// Дальше их меняет сам игрок в игре — повторно не пишем.
pub fn apply_pending(dir: &Path, game_dir: &Path) -> Result<bool> {
    let Some(mut meta) = read(dir)? else { return Ok(false) };
    let Some(game) = meta.game.clone().filter(|_| meta.game_pending) else {
        return Ok(false);
    };
    std::fs::create_dir_all(game_dir)?;
    let path = game_dir.join("options.txt");
    let current = std::fs::read_to_string(&path).unwrap_or_default();
    let tmp = game_dir.join("options.txt.hyt-tmp");
    std::fs::write(&tmp, apply_options(&current, &game))?;
    std::fs::rename(tmp, path)?;
    meta.game_pending = false;
    write(dir, &meta)?;
    Ok(true)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub version: Option<String>,
    pub description: Option<String>,
    pub changelog: Option<String>,
    /// Заменяет настройки игры целиком; все поля пустые — не задавать их
    pub game: Option<GameOptions>,
}

impl Meta {
    fn new(now: &str) -> Self {
        Meta {
            version: DEFAULT_VERSION.into(),
            description: String::new(),
            changelog: String::new(),
            created_at: now.into(),
            updated_at: now.into(),
            game: None,
            game_pending: false,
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
    if let Some(game) = patch.game {
        let game = game.cleaned();
        meta.game_pending = game != GameOptions::default();
        meta.game = meta.game_pending.then_some(game);
    }
    meta.updated_at = now;

    let path = dir.join(FILE);
    // Испорченный файл не затираем молча — откладываем рядом
    if broken {
        std::fs::rename(&path, dir.join("studio.json.bad")).context("Файл проекта повреждён")?;
    }
    write(dir, &meta)?;
    Ok(meta)
}

/// Записать описание проекта как есть (после проверки значений)
pub fn write(dir: &Path, meta: &Meta) -> Result<()> {
    let tmp = dir.join("studio.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(meta)?)?;
    std::fs::rename(tmp, dir.join(FILE))?;
    Ok(())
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
        Patch { version: Some(version.into()), description: Some(description.into()), ..Patch::default() }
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

    /// Проект из мастера (этапы 1–2) открывается без новых полей
    #[test]
    fn old_project_file_still_opens() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), r#"{"version":"1.0.0","createdAt":"a","updatedAt":"b"}"#).unwrap();
        let meta = read(dir.path()).unwrap().unwrap();
        assert_eq!((meta.game, meta.game_pending), (None, false));
    }

    #[test]
    fn game_options_are_written_once() {
        let dir = tempfile::tempdir().unwrap();
        let game_dir = dir.path().join("game");
        std::fs::create_dir_all(&game_dir).unwrap();
        std::fs::write(game_dir.join("options.txt"), "version:3955\nfov:0.0\nlang:ru_ru\n").unwrap();

        let game = GameOptions { render_distance: Some(99), fov: Some(90), brightness: Some(100), ..Default::default() };
        let meta = save(dir.path(), Patch { game: Some(game), ..Patch::default() }).unwrap();
        assert!(meta.game_pending);
        assert_eq!(meta.game.as_ref().unwrap().render_distance, Some(32));
        assert!(apply_pending(dir.path(), &game_dir).unwrap());
        assert_eq!(
            std::fs::read_to_string(game_dir.join("options.txt")).unwrap(),
            "version:3955\nfov:0.5\nlang:ru_ru\nrenderDistance:32\ngamma:1.0\n"
        );
        assert!(!apply_pending(dir.path(), &game_dir).unwrap());

        // Всё выключили — настройки проекта убраны
        let meta = save(dir.path(), Patch { game: Some(GameOptions::default()), ..Patch::default() }).unwrap();
        assert_eq!((meta.game, meta.game_pending), (None, false));
    }
}
