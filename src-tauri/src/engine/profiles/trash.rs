//! Корзина сборок: удалённая сборка вместе с мирами лежит в `<данные>/trash` ещё KEEP_DAYS дней.
//! Папку только переименовываем. Не вышло (файлы заняты) — ошибка, и сборка остаётся на месте.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use super::store::{self, Instance};
use crate::engine::core::paths::{app_dir, instance_path};

pub const KEEP_DAYS: i64 = 7;
const DAY_MS: i64 = 86_400_000;
const META: &str = "trashed.json";

#[derive(Serialize, Deserialize)]
struct Meta {
    /// Когда удалили, мс. Время папки не годится: его меняют антивирус и синхронизация
    at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trashed {
    pub key: String,
    pub name: String,
    pub game_version: String,
    pub loader: Option<String>,
    pub at: i64,
    pub expires: i64,
    pub size: u64,
}

fn root() -> Result<PathBuf> {
    Ok(app_dir()?.join("trash"))
}

/// Ключ — «<id сборки>-<время>»; ничего другого в путь не пускаем
fn entry_dir(key: &str) -> Result<PathBuf> {
    let ok = key.len() > 37
        && key.is_char_boundary(36)
        && uuid::Uuid::parse_str(&key[..36]).is_ok()
        && key[36..].strip_prefix('-').is_some_and(|t| t.bytes().all(|b| b.is_ascii_digit()));
    if !ok {
        bail!("Нет такой сборки в корзине");
    }
    Ok(root()?.join(key))
}

fn read(dir: &Path) -> Option<(Instance, Meta)> {
    let inst = serde_json::from_slice(&std::fs::read(dir.join("instance.json")).ok()?).ok()?;
    let meta = serde_json::from_slice(&std::fs::read(dir.join(META)).ok()?).ok()?;
    Some((inst, meta))
}

/// В корзину. Возвращает ключ, по которому сборку можно вернуть
pub fn put(id: &str) -> Result<String> {
    let dir = instance_path(id)?;
    store::get(id)?;
    let at = chrono::Utc::now().timestamp_millis();
    let key = format!("{id}-{at}");
    let to = entry_dir(&key)?;
    std::fs::create_dir_all(to.parent().unwrap())?;
    // Метку пишем до переноса: в корзине не бывает папок без времени удаления
    std::fs::write(dir.join(META), serde_json::to_vec(&Meta { at })?)?;
    if let Err(e) = std::fs::rename(&dir, &to) {
        let _ = std::fs::remove_file(dir.join(META));
        return Err(e).context("Не удалось перенести сборку в корзину. Закройте открытые файлы и папки этой сборки");
    }
    Ok(key)
}

pub fn list() -> Result<Vec<Trashed>> {
    let mut out: Vec<Trashed> = std::fs::read_dir(root()?)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let key = e.file_name().to_string_lossy().into_owned();
            let dir = entry_dir(&key).ok()?;
            let (inst, meta) = read(&dir)?;
            let size = walkdir::WalkDir::new(&dir).into_iter().flatten().filter(|f| f.file_type().is_file()).filter_map(|f| f.metadata().ok()).map(|m| m.len()).sum();
            Some(Trashed {
                key,
                name: inst.name,
                game_version: inst.game_version,
                loader: inst.loader,
                at: meta.at,
                expires: meta.at + KEEP_DAYS * DAY_MS,
                size,
            })
        })
        .collect();
    out.sort_by_key(|t| -t.at);
    Ok(out)
}

pub fn restore(key: &str) -> Result<Instance> {
    let from = entry_dir(key)?;
    let (mut inst, _) = read(&from).context("Этой сборки в корзине уже нет")?;
    let to = instance_path(&inst.id)?;
    if inst.id != key[..36] || to.exists() {
        bail!("Такая сборка уже есть в списке");
    }
    // Пока сборка лежала в корзине, её могли восстановить из аккаунта. Две сборки с одной записью
    // затирали бы её друг у друга — вернувшаяся получает свою
    let taken = store::list()?.iter().any(|i| i.record_id() == inst.record_id());
    std::fs::create_dir_all(to.parent().unwrap())?;
    std::fs::rename(&from, &to).context("Не удалось вернуть сборку. Закройте открытые файлы и папки корзины")?;
    let _ = std::fs::remove_file(to.join(META));
    if taken {
        inst.cloud_id = Some(uuid::Uuid::new_v4().to_string());
        store::save(&inst)?;
    }
    Ok(inst)
}

/// Удалить навсегда
pub fn remove(key: &str) -> Result<()> {
    let dir = entry_dir(key)?;
    if dir.exists() {
        std::fs::remove_dir_all(dir).context("Не удалось удалить сборку из корзины (файлы заняты?)")?;
    }
    Ok(())
}

/// Стереть то, что лежит дольше KEEP_DAYS. Запускается при старте лаунчера
pub fn purge(now_ms: i64) -> usize {
    let Ok(dir) = root() else { return 0 };
    std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let key = e.file_name().to_string_lossy().into_owned();
            let old = entry_dir(&key).ok().and_then(|d| read(&d)).is_some_and(|(_, m)| m.at + KEEP_DAYS * DAY_MS < now_ms);
            old && remove(&key).is_ok()
        })
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_cannot_leave_the_trash() {
        let id = "6f1c2d3e-0000-4000-8000-123456789abc";
        assert!(entry_dir(&format!("{id}-123")).is_ok());
        for k in ["", "..", id, &format!("{id}-"), &format!("{id}-1/../.."), "../../instances/x", &format!("{id}-1a")] {
            assert!(entry_dir(k).is_err(), "{k}");
        }
    }
    // Перенос, возврат и очистка меняют HYTPOTCHI_HOME: cargo test --lib trash_round_trip -- --ignored
    #[test]
    #[ignore]
    fn trash_round_trip() {
        let home = tempfile::tempdir().unwrap();
        // SAFETY: тест запускается один
        unsafe { std::env::set_var("HYTPOTCHI_HOME", home.path()) };
        let inst = store::create("Мир", "1.20.1", None, 2048, None).unwrap();
        let world = instance_path(&inst.id).unwrap().join("minecraft/saves/w/level.dat");
        std::fs::create_dir_all(world.parent().unwrap()).unwrap();
        std::fs::write(&world, b"world").unwrap();

        // Файл занят — сборка остаётся на месте целой
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&world).unwrap();
            assert!(put(&inst.id).is_err());
            drop(held);
            assert_eq!(std::fs::read(&world).unwrap(), b"world");
            assert!(!instance_path(&inst.id).unwrap().join(META).exists());
        }
        let key = put(&inst.id).unwrap();
        assert!(store::list().unwrap().is_empty());
        assert_eq!(list().unwrap()[0].name, "Мир");
        // Тем временем ту же сборку восстановили из аккаунта
        let mut twin = store::create("Мир", "1.20.1", None, 2048, None).unwrap();
        twin.cloud_id = Some(inst.id.clone());
        store::save(&twin).unwrap();
        let back = restore(&key).unwrap();
        assert_eq!(back.id, inst.id);
        assert_ne!(store::get(&inst.id).unwrap().record_id(), twin.record_id());
        assert_eq!(std::fs::read(&world).unwrap(), b"world");

        let key = put(&inst.id).unwrap();
        let now = chrono::Utc::now().timestamp_millis();
        assert_eq!(purge(now + 6 * DAY_MS), 0);
        assert_eq!(purge(now + 8 * DAY_MS), 1);
        assert!(restore(&key).is_err() && list().unwrap().is_empty());
    }
}
