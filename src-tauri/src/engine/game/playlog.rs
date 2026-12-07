//! Журнал игровых сессий для «Моей статистики» (ROADMAP 29).
//! Хранится только на этом компьютере и никуда не отправляется.

use std::path::{Path, PathBuf};

use anyhow::Result;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

/// Сколько последних сессий хранить
const LIMIT: usize = 3000;
/// Короче — не игра (вылет на старте, закрыли сразу)
const MIN_SECS: u64 = 30;

static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub instance_id: String,
    pub instance_name: String,
    pub game_version: String,
    #[serde(default)]
    pub loader: Option<String>,
    /// Начало (RFC 3339, UTC)
    pub started: String,
    pub secs: u64,
    /// Открывал мир друзьям или заходил к другу
    #[serde(default)]
    pub with_friends: bool,
}

fn path() -> Result<PathBuf> {
    Ok(crate::engine::core::paths::app_dir()?.join("playlog.json"))
}

fn read_from(file: &Path) -> Vec<Session> {
    std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Прочитать журнал перед дописыванием. Повреждённый файл не затираем молча, а откладываем
/// рядом (`playlog.bad.json`), чтобы история не пропала без следа
fn load_for_append(file: &Path) -> Vec<Session> {
    let Ok(bytes) = std::fs::read(file) else { return Vec::new() };
    match serde_json::from_slice(&bytes) {
        Ok(all) => all,
        Err(e) => {
            log::warn!("Журнал статистики повреждён ({e}), сохраняю копию и начинаю заново");
            let _ = std::fs::rename(file, file.with_extension("bad.json"));
            Vec::new()
        }
    }
}

fn append_to(file: &Path, session: Session, limit: usize) -> Result<()> {
    if session.secs < MIN_SECS {
        return Ok(());
    }
    let _guard = LOCK.lock();
    let mut all = load_for_append(file);
    all.push(session);
    if all.len() > limit {
        all.drain(..all.len() - limit);
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("json.part");
    std::fs::write(&tmp, serde_json::to_vec(&all)?)?;
    std::fs::rename(&tmp, file)?;
    Ok(())
}

/// Записать завершённую сессию
pub fn append(session: Session) {
    let result = path().and_then(|p| append_to(&p, session, LIMIT));
    if let Err(e) = result {
        log::warn!("Сессия не записана в статистику: {e:#}");
    }
}

/// Все сессии, старые первыми
pub fn read() -> Vec<Session> {
    path().map(|p| read_from(&p)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(secs: u64) -> Session {
        Session {
            instance_id: "a".into(),
            instance_name: "Сборка".into(),
            game_version: "1.21.1".into(),
            loader: Some("fabric".into()),
            started: "2026-12-07T10:00:00Z".into(),
            secs,
            with_friends: false,
        }
    }

    #[test]
    fn short_sessions_are_skipped_and_log_is_capped() {
        let dir = std::env::temp_dir().join(format!("hyt-playlog-{}", std::process::id()));
        let file = dir.join("playlog.json");
        let _ = std::fs::remove_file(&file);
        append_to(&file, session(5), 10).unwrap();
        assert!(read_from(&file).is_empty());
        for _ in 0..15 {
            append_to(&file, session(60), 10).unwrap();
        }
        assert_eq!(read_from(&file).len(), 10);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn broken_file_reads_as_empty() {
        let dir = std::env::temp_dir().join(format!("hyt-playlog-bad-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("playlog.json");
        std::fs::write(&file, b"{oops").unwrap();
        assert!(read_from(&file).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn broken_file_is_kept_aside_on_append() {
        let dir = std::env::temp_dir().join(format!("hyt-playlog-keep-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("playlog.json");
        std::fs::write(&file, b"{oops").unwrap();
        append_to(&file, session(60), 10).unwrap();
        assert_eq!(read_from(&file).len(), 1);
        assert_eq!(std::fs::read(dir.join("playlog.bad.json")).unwrap(), b"{oops");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
