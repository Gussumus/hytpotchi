//! Галерея скриншотов (ROADMAP 44): снимки из папок `screenshots` всех сборок в одном списке.
//!
//! Картинки окно показывает через asset-протокол Tauri (как во вкладке «Скриншоты» сборки).
//! Удаление — в корзину Windows, чтобы случайно стёртый снимок можно было вернуть.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::Serialize;
use tauri::{AppHandle, command};
use tauri_plugin_opener::OpenerExt;

use super::appearance::{self, Background};
use crate::engine::core::paths::{instance_screenshots_dir, validate_segment};
use crate::engine::profiles::store;

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

/// Что игра и моды кладут в `screenshots`
const SHOT_EXT: &[&str] = &["png", "jpg", "jpeg"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryShot {
    pub instance_id: String,
    pub instance_name: String,
    pub name: String,
    pub path: String,
    /// Когда снят (время изменения файла), мс от 1970
    pub taken_at: u64,
    pub size: u64,
}

fn is_shot(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .is_some_and(|e| SHOT_EXT.contains(&e.as_str()))
}

/// Снимки одной папки; нет папки — пусто
fn shots_in(instance_id: &str, instance_name: &str, dir: &Path) -> Vec<GalleryShot> {
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| is_shot(&e.path()))
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let taken_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            Some(GalleryShot {
                instance_id: instance_id.to_string(),
                instance_name: instance_name.to_string(),
                name: e.file_name().to_string_lossy().into_owned(),
                path: e.path().to_string_lossy().into_owned(),
                taken_at,
                size: meta.len(),
            })
        })
        .collect()
}

/// Все снимки сборок, новые первыми. `folders` — (id, имя сборки, папка screenshots)
fn collect(folders: &[(String, String, PathBuf)]) -> Vec<GalleryShot> {
    let mut all: Vec<GalleryShot> = folders.iter().flat_map(|(id, name, dir)| shots_in(id, name, dir)).collect();
    all.sort_by(|a, b| b.taken_at.cmp(&a.taken_at).then_with(|| b.name.cmp(&a.name)));
    all
}

/// Путь к снимку сборки: имя — один сегмент и с расширением картинки, файл существует
fn shot_path(instance_id: &str, name: &str) -> Result<PathBuf> {
    validate_segment(name)?;
    let path = instance_screenshots_dir(instance_id)?.join(name);
    if !is_shot(&path) {
        bail!("Скриншот не найден — возможно, его уже удалили");
    }
    Ok(path)
}

#[command]
pub async fn gallery_list() -> CmdResult<Vec<GalleryShot>> {
    tokio::task::spawn_blocking(|| {
        let folders: Vec<(String, String, PathBuf)> = store::list()?
            .into_iter()
            .filter_map(|i| Some((instance_screenshots_dir(&i.id).ok()?, i)))
            .map(|(dir, i)| (i.id, i.name, dir))
            .collect();
        Ok(collect(&folders))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(err)
}

/// Открыть папку со снимком и выделить его в Проводнике
#[command]
pub async fn gallery_reveal(app: AppHandle, instance_id: String, name: String) -> CmdResult<()> {
    let path = shot_path(&instance_id, &name).map_err(err)?;
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// Удалить снимок в корзину
#[command]
pub async fn gallery_delete(instance_id: String, name: String) -> CmdResult<()> {
    let path = shot_path(&instance_id, &name).map_err(err)?;
    tokio::task::spawn_blocking(move || to_recycle_bin(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)
}

/// Поставить снимок фоном: копия уходит к своим фонам «Оформления», окно само выберет её
#[command]
pub async fn gallery_set_background(instance_id: String, name: String) -> CmdResult<Background> {
    let path = shot_path(&instance_id, &name).map_err(err)?;
    let instance_name = store::get(&instance_id).map(|i| i.name).unwrap_or_default();
    let bg = tokio::task::spawn_blocking(move || appearance::add_file(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(err)?;
    let title = background_name(&instance_name, &name);
    let list = appearance::background_rename(bg.id.clone(), title).await?;
    Ok(list.into_iter().find(|b| b.id == bg.id).unwrap_or(bg))
}

/// Имя фона в «Оформлении»: «Скриншот · Сборка»
fn background_name(instance_name: &str, file: &str) -> String {
    let base = if instance_name.trim().is_empty() {
        Path::new(file).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
    } else {
        instance_name.trim().to_string()
    };
    format!("Скриншот · {base}")
}

#[cfg(windows)]
fn to_recycle_bin(path: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, SHFILEOPSTRUCTW, SHFileOperationW,
    };

    let full = std::path::absolute(path).context("Не удалось определить путь к скриншоту")?;
    // Список путей для оболочки: строка с двумя нулями в конце
    let mut from: Vec<u16> = full.as_os_str().encode_wide().collect();
    from.extend([0, 0]);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    // SAFETY: op и from живы до конца вызова, строка заканчивается двумя нулями
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 || op.fAnyOperationsAborted != 0 {
        bail!("Не удалось убрать скриншот в корзину (код {code}). Возможно, файл открыт в другой программе");
    }
    if full.exists() {
        bail!("Скриншот не удалился — возможно, он открыт в другой программе");
    }
    Ok(())
}

#[cfg(unix)]
fn to_recycle_bin(path: &Path) -> Result<()> {
    #[cfg(target_os = "linux")]
    let status = std::process::Command::new("gio").args(["trash", "--"]).arg(path).status();
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", "on run argv", "-e", "tell application \"Finder\" to delete (POSIX file (item 1 of argv) as alias)", "-e", "end run"])
        .arg(path).status();
    anyhow::ensure!(status.context("Системная корзина недоступна")?.success(),
        "Не удалось переместить скриншот в корзину");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(dir: &Path, name: &str, age_secs: u64) {
        let p = dir.join(name);
        std::fs::write(&p, b"x").unwrap();
        let t = std::time::SystemTime::now() - std::time::Duration::from_secs(age_secs);
        std::fs::File::options().write(true).open(&p).unwrap().set_modified(t).unwrap();
    }

    #[test]
    fn collects_all_instances_newest_first() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        touch(&a, "old.png", 300);
        touch(&b, "new.PNG", 10);
        touch(&a, "mid.jpg", 100);
        touch(&a, "notes.txt", 1);
        std::fs::create_dir(a.join("folder.png")).unwrap();
        let folders = vec![
            ("a".to_string(), "Сборка А".to_string(), a),
            ("b".to_string(), "Сборка Б".to_string(), b),
            ("c".to_string(), "Без снимков".to_string(), tmp.path().join("missing")),
        ];
        let shots = collect(&folders);
        let names: Vec<&str> = shots.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["new.PNG", "mid.jpg", "old.png"]);
        assert_eq!(shots[0].instance_id, "b");
        assert_eq!(shots[0].instance_name, "Сборка Б");
        assert!(shots[0].taken_at > shots[2].taken_at);
    }

    #[test]
    fn only_pictures_count() {
        assert!(!is_shot(Path::new("nope.png")));
        let tmp = tempfile::tempdir().unwrap();
        touch(tmp.path(), "a.jpeg", 0);
        touch(tmp.path(), "a.exe", 0);
        assert!(is_shot(&tmp.path().join("a.jpeg")));
        assert!(!is_shot(&tmp.path().join("a.exe")));
    }

    #[test]
    fn names_from_outside_are_rejected() {
        assert!(shot_path("inst", "../../secret.png").is_err());
        assert!(shot_path("inst", "a/b.png").is_err());
        assert!(shot_path("../x", "a.png").is_err());
    }

    #[test]
    fn background_title() {
        assert_eq!(background_name("Выживание", "2026-12-16_10.00.00.png"), "Скриншот · Выживание");
        assert_eq!(background_name(" ", "2026-12-16_10.00.00.png"), "Скриншот · 2026-12-16_10.00.00");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "кладёт пустой файл в настоящую корзину — запускать вручную"]
    fn recycle_bin_removes_file() {
        let tmp = tempfile::tempdir().unwrap();
        touch(tmp.path(), "bin-test.png", 0);
        let p = tmp.path().join("bin-test.png");
        to_recycle_bin(&p).unwrap();
        assert!(!p.exists());
    }
}
