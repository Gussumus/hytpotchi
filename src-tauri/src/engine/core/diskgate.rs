//! Хватит ли места на диске, прежде чем ставить сборку

use std::path::{Path, PathBuf};

use anyhow::{Result, bail};

/// Запас сверх самой сборки: при первом запуске скачаются игра, Java и её ресурсы
pub const RESERVE: u64 = 1536 * 1024 * 1024;

/// Проверить диск, где лежат сборки. `need` — сколько займёт сама сборка.
/// Если место узнать не удалось, установку не блокируем.
pub fn check(need: u64) -> Result<()> {
    let free = free_space(&crate::engine::core::paths::instances_dir()?);
    verdict(free, need)
}

fn verdict(free: Option<u64>, need: u64) -> Result<()> {
    let total = need.saturating_add(RESERVE);
    match free {
        Some(free) if free < total => bail!(
            "Мало места на диске: нужно около {} свободных, а есть {}. Освободите место (например, удалите ненужные сборки) и попробуйте снова.",
            gb(total),
            gb(free)
        ),
        _ => Ok(()),
    }
}

fn gb(bytes: u64) -> String {
    format!("{:.1} ГБ", bytes as f64 / (1024.0 * 1024.0 * 1024.0)).replace('.', ",")
}

pub fn free_space(path: &Path) -> Option<u64> {
    // Папки может ещё не быть: берём ближайшую существующую (и заодно проходим через ярлыки-junction)
    let real = path.ancestors().find_map(|p| std::fs::canonicalize(p).ok())?;
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let list: Vec<(PathBuf, u64)> =
        disks.iter().map(|d| (d.mount_point().to_path_buf(), d.available_space())).collect();
    pick_disk(&plain(&real), &list)
}

/// Windows после canonicalize приписывает `\\?\` — без него пути сравниваются с дисками
fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// Свободное место на диске, в котором лежит путь: самая длинная точка подключения
fn pick_disk(path: &Path, disks: &[(PathBuf, u64)]) -> Option<u64> {
    disks
        .iter()
        .filter(|(mount, _)| path.starts_with(mount))
        .max_by_key(|(mount, _)| mount.components().count())
        .map(|(_, free)| *free)
}

#[cfg(test)]
mod tests {
    use super::*;

    const GB: u64 = 1024 * 1024 * 1024;

    #[test]
    fn blocks_only_when_pack_and_reserve_do_not_fit() {
        assert!(verdict(Some(10 * GB), GB).is_ok());
        let msg = verdict(Some(2 * GB), GB).unwrap_err().to_string();
        assert!(msg.contains("нужно около 2,5 ГБ") && msg.contains("есть 2,0 ГБ"), "{msg}");
        assert!(verdict(None, 100 * GB).is_ok());
        assert!(verdict(Some(0), u64::MAX).is_err());
    }

    #[test]
    fn takes_the_disk_that_holds_the_folder() {
        let disks = [(PathBuf::from("/"), 1), (PathBuf::from("/games"), 2)];
        assert_eq!(pick_disk(Path::new("/games/hytpotchi"), &disks), Some(2));
        assert_eq!(pick_disk(Path::new("/home/me"), &disks), Some(1));
        assert_eq!(pick_disk(Path::new("relative"), &disks), None);
    }

    #[test]
    fn real_disk_is_found() {
        let dir = tempfile::tempdir().unwrap();
        assert!(free_space(&dir.path().join("ещё-нет")).is_some());
    }
}
