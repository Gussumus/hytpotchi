//! Копии миров: общий код ручной копии и автокопий перед запуском (ROADMAP 15).
//!
//! Автокопии лежат рядом с ручными в `instances/<id>/backups` и называются
//! `auto_<мир>_<состояние>_<имя>_<дата>.zip`: по префиксу их отличаем от ручных (ручные не удаляем
//! никогда), по «миру» — чьи они, по «состоянию» — менялся ли мир с прошлой копии.

use std::path::{Path, PathBuf};

use anyhow::{Result, ensure};
use sha1::{Digest, Sha1};

use crate::engine::core::paths::{instance_game_dir, instance_path};
use crate::engine::profiles::studio_history::reject_link;

pub const PREFIX: &str = "auto_";
const GB: u64 = 1024 * 1024 * 1024;
/// Мир больше этого сам не копируется: запуск ждал бы несколько минут
const WORLD_LIMIT: u64 = 4 * GB;
/// Столько автокопий храним на сборку; последняя копия каждого мира остаётся всегда
const TOTAL_LIMIT: u64 = 10 * GB;
/// Столько места на диске должно остаться после копии
const RESERVE: u64 = 2 * GB;

pub fn safe_name(folder: &str) -> String {
    folder.chars().take(80).map(|c| if c.is_alphanumeric() { c } else { '_' }).collect()
}

fn short_hash(data: &[u8]) -> String {
    Sha1::digest(data).iter().take(5).map(|b| format!("{b:02x}")).collect()
}

/// Записать мир в zip. Файл появляется под своим именем, только когда записан целиком.
pub fn zip_world(src: &Path, backups: &Path, out: &Path) -> Result<()> {
    use chrono::{Datelike, Timelike};
    std::fs::create_dir_all(backups)?;
    ensure!(src.join("level.dat").metadata()?.len() > 0, "Пустой level.dat. Сохраните копию папки мира вручную.");
    let temp = tempfile::NamedTempFile::new_in(backups)?;
    let mut zip = zip::ZipWriter::new(temp);
    let opts = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for entry in walkdir::WalkDir::new(src).follow_root_links(false) {
        let entry = entry?;
        reject_link(entry.path())?;
        let rel = entry.path().strip_prefix(src)?.to_string_lossy().replace('\\', "/");
        if rel.is_empty() || rel == "session.lock" {
            continue;
        }
        if entry.file_type().is_dir() {
            zip.add_directory(rel, opts)?;
            continue;
        }
        let meta = entry.metadata()?;
        let mut options = opts.large_file(meta.len() >= 4 * GB - 1);
        if rel.ends_with(".mca") {
            // Чанки уже сжаты игрой: второй раз — только время
            options = options.compression_method(zip::CompressionMethod::Stored);
        }
        if rel == "level.dat" {
            let t: chrono::DateTime<chrono::Utc> = meta.modified()?.into();
            if let Ok(date) = zip::DateTime::from_date_and_time(
                t.year() as u16,
                t.month() as u8,
                t.day() as u8,
                t.hour() as u8,
                t.minute() as u8,
                t.second() as u8,
            ) {
                options = options.last_modified_time(date);
            }
        }
        zip.start_file(rel, options)?;
        std::io::copy(&mut std::fs::File::open(entry.path())?, &mut zip)?;
    }
    zip.finish()?.persist_noclobber(out)?;
    Ok(())
}

/// Размер мира и отпечаток состояния: имена, размеры и время файлов
fn state(src: &Path) -> Result<(u64, String)> {
    let mut size = 0;
    let mut hash = Sha1::new();
    for entry in walkdir::WalkDir::new(src).follow_root_links(false).sort_by_file_name() {
        let entry = entry?;
        reject_link(entry.path())?;
        if !entry.file_type().is_file() || entry.file_name() == "session.lock" {
            continue;
        }
        let meta = entry.metadata()?;
        size += meta.len();
        let time = meta.modified()?.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
        hash.update(format!("{}\0{}\0{time}\n", entry.path().strip_prefix(src)?.display(), meta.len()));
    }
    Ok((size, hash.finalize().iter().take(5).map(|b| format!("{b:02x}")).collect()))
}

struct Copy {
    path: PathBuf,
    /// `<мир>` из имени
    world: String,
    state: String,
    time: std::time::SystemTime,
    size: u64,
}

/// Автокопии сборки, новые сверху
fn copies(backups: &Path) -> Vec<Copy> {
    let mut list: Vec<Copy> = std::fs::read_dir(backups)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let mut parts = name.strip_suffix(".zip")?.strip_prefix(PREFIX)?.splitn(3, '_');
            let (world, state) = (parts.next()?.to_string(), parts.next()?.to_string());
            let hex = |s: &str| s.len() == 10 && s.bytes().all(|b| b.is_ascii_hexdigit());
            let meta = e.path().symlink_metadata().ok()?;
            (hex(&world) && hex(&state) && parts.next().is_some() && meta.is_file()).then(|| Copy {
                path: e.path(),
                world,
                state,
                time: meta.modified().unwrap_or(std::time::UNIX_EPOCH),
                size: meta.len(),
            })
        })
        .collect();
    list.sort_by(|a, b| b.time.cmp(&a.time).then_with(|| b.path.cmp(&a.path)));
    list
}

/// Убрать лишние автокопии: больше `keep` на мир и сверх общего лимита
fn prune(backups: &Path, keep: usize, limit: u64) {
    let mut seen = std::collections::HashMap::<String, usize>::new();
    let mut total = 0;
    for copy in copies(backups) {
        let n = seen.entry(copy.world).or_default();
        *n += 1;
        if *n > 1 && (*n > keep || total + copy.size > limit) {
            if let Err(e) = std::fs::remove_file(&copy.path) {
                log::warn!("Старая автокопия не удалена: {e}");
                total += copy.size;
            }
        } else {
            total += copy.size;
        }
    }
}

/// Удалить все автокопии сборки. Возвращает освобождённые байты.
pub fn clear(backups: &Path) -> Result<u64> {
    reject_link(backups)?;
    let mut freed = 0;
    for copy in copies(backups) {
        std::fs::remove_file(&copy.path)?;
        freed += copy.size;
    }
    Ok(freed)
}

/// Скопировать изменённые миры сборки. Возвращает строки для журнала запуска; ошибки одного мира
/// не мешают остальным и не мешают запуску. Вызывать, пока сборка занята подготовкой.
pub fn before_launch(instance_id: &str, keep: usize) -> Result<Vec<String>> {
    if keep == 0 {
        return Ok(vec![]);
    }
    let game = instance_game_dir(instance_id)?;
    let backups = instance_path(instance_id)?.join("backups");
    copy_changed(&game.join("saves"), &backups, keep, crate::engine::core::diskgate::free_space(&game))
}

fn copy_changed(saves: &Path, backups: &Path, keep: usize, mut free: Option<u64>) -> Result<Vec<String>> {
    if !saves.exists() {
        return Ok(vec![]);
    }
    reject_link(saves)?;
    reject_link(backups)?;
    let known = copies(backups);
    let mut log = vec![];
    for entry in std::fs::read_dir(saves)?.flatten() {
        let folder = entry.file_name().to_string_lossy().into_owned();
        let src = entry.path();
        if folder.starts_with(".restore-")
            || reject_link(&src).is_err()
            || !src.join("level.dat").symlink_metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
        {
            continue;
        }
        let world = short_hash(folder.as_bytes());
        let result = (|| -> Result<Option<String>> {
            let (size, state) = state(&src)?;
            if known.iter().find(|c| c.world == world).is_some_and(|c| c.state == state) {
                return Ok(None);
            }
            if size > WORLD_LIMIT {
                return Ok(Some(format!("Мир «{folder}» больше 4 ГБ — автокопия не сделана, сохраните его кнопкой «Копия»")));
            }
            if free.is_some_and(|f| f < size + RESERVE) {
                return Ok(Some(format!("Мало места на диске — автокопия мира «{folder}» не сделана")));
            }
            let stamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
            let out = backups.join(format!("{PREFIX}{world}_{state}_{}_{stamp}.zip", safe_name(&folder)));
            zip_world(&src, backups, &out)?;
            free = free.map(|f| f.saturating_sub(size));
            Ok(Some(format!("Сохранена автокопия мира «{folder}»")))
        })();
        match result {
            Ok(Some(line)) => log.push(line),
            Ok(None) => {}
            Err(e) => log.push(format!("Автокопия мира «{folder}» не сделана: {e:#}")),
        }
    }
    prune(backups, keep, TOTAL_LIMIT);
    Ok(log)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn world(saves: &Path, name: &str, data: &[u8]) {
        fs::create_dir_all(saves.join(name).join("region")).unwrap();
        fs::write(saves.join(name).join("level.dat"), data).unwrap();
        fs::write(saves.join(name).join("region/r.0.0.mca"), data).unwrap();
        fs::write(saves.join(name).join("session.lock"), b"x").unwrap();
    }

    #[test]
    fn copies_only_changed_worlds_and_keeps_manual() {
        let root = tempfile::tempdir().unwrap();
        let (saves, backups) = (root.path().join("saves"), root.path().join("backups"));
        fs::create_dir_all(&backups).unwrap();
        fs::write(backups.join("Дом_2026-01-01.zip"), b"manual").unwrap();
        // Одинаковые после очистки имена — разные миры
        world(&saves, "a!", b"1");
        world(&saves, "a#", b"2");
        assert_eq!(copy_changed(&saves, &backups, 2, None).unwrap().len(), 2);
        assert!(copy_changed(&saves, &backups, 2, None).unwrap().is_empty());
        for i in 3..7usize {
            world(&saves, "a!", &vec![b'x'; i]);
            assert_eq!(copy_changed(&saves, &backups, 2, None).unwrap().len(), 1);
        }
        let left = copies(&backups);
        let id = |n: &str| short_hash(n.as_bytes());
        assert_eq!(left.iter().filter(|c| c.world == id("a!")).count(), 2);
        assert_eq!(left.iter().filter(|c| c.world == id("a#")).count(), 1);
        assert!(backups.join("Дом_2026-01-01.zip").exists());
        let mut zip = zip::ZipArchive::new(fs::File::open(&left[0].path).unwrap()).unwrap();
        assert!(zip.by_name("region/r.0.0.mca").is_ok());
        assert!(zip.by_name("session.lock").is_err());
    }

    #[test]
    fn low_space_and_limits() {
        let root = tempfile::tempdir().unwrap();
        let (saves, backups) = (root.path().join("saves"), root.path().join("backups"));
        world(&saves, "w", b"1");
        let log = copy_changed(&saves, &backups, 5, Some(GB)).unwrap();
        assert!(log[0].contains("Мало места"), "{log:?}");
        assert!(copies(&backups).is_empty());
        for i in 1..4usize {
            world(&saves, "w", &vec![b'x'; i * 10]);
            copy_changed(&saves, &backups, 5, None).unwrap();
        }
        assert_eq!(copies(&backups).len(), 3);
        // Лимит места: последняя копия остаётся, даже если больше лимита
        prune(&backups, 5, 1);
        assert_eq!(copies(&backups).len(), 1);
    }
}
