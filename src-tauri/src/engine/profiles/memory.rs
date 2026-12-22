//! «Память подбирается сама» (ROADMAP 42): сколько дать игре — по числу модов, версии игры
//! и памяти компьютера. Считается перед каждым запуском, поэтому добавил модов — памяти больше.

use std::sync::OnceLock;

use super::store::Instance;
use crate::commands::boost::suggest_memory;
use crate::engine::core::paths::instance_mods_dir;

/// Память компьютера, МБ (за время работы лаунчера не меняется)
fn total_mb() -> u64 {
    static TOTAL: OnceLock<u64> = OnceLock::new();
    *TOTAL.get_or_init(|| {
        let mut sys = sysinfo::System::new();
        sys.refresh_memory();
        sys.total_memory() / 1024 / 1024
    })
}

/// С 1.18 мир выше и глубже, игре нужно больше даже без модов. Новые номера («26.1») — тоже новые версии
fn modern(mc: &str) -> bool {
    let mut parts = mc.split(['.', '-', ' ']).map(|p| p.parse::<u32>().ok());
    match (parts.next().flatten(), parts.next().flatten()) {
        (Some(1), Some(minor)) => minor >= 18,
        (Some(major), _) => major > 1,
        // Снимки и старые альфы: «24w14a», «b1.7.3»
        _ => mc.get(..2).and_then(|y| y.parse::<u32>().ok()).is_some_and(|y| y >= 22),
    }
}

/// Сколько дать. Больше половины памяти компьютера не берём (suggest_memory)
pub fn pick(mods: usize, mc: &str, total_mb: u64) -> u32 {
    let base = suggest_memory(mods, 0, total_mb);
    if mods <= 40 && modern(mc) {
        let cap = suggest_memory(usize::MAX, 0, total_mb);
        return (base + 1024).min(cap);
    }
    base
}

/// Память для запуска: своя, если игрок выбрал её сам, иначе подобранная
pub fn effective(inst: &Instance) -> u32 {
    if !inst.memory_auto {
        return inst.memory_mb;
    }
    let mods = instance_mods_dir(&inst.id)
        .ok()
        .and_then(|d| std::fs::read_dir(d).ok())
        .map(|dir| dir.flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".jar")).count())
        .unwrap_or(0);
    pick(mods, &inst.game_version, total_mb())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_follows_pack_and_pc() {
        let gb16 = 16_000;
        assert_eq!(pick(0, "1.12.2", gb16), 2048);
        assert_eq!(pick(0, "1.21.4", gb16), 3072);
        assert_eq!(pick(0, "26.1", gb16), 3072);
        assert_eq!(pick(30, "1.20.1", gb16), 4096);
        assert_eq!(pick(80, "1.20.1", gb16), 4096);
        assert_eq!(pick(150, "1.20.1", gb16), 6144);
        // Не больше половины памяти компьютера
        assert_eq!(pick(300, "1.20.1", 8_000), 3584);
        assert_eq!(pick(0, "1.21.4", 4_000), 1536);
    }

    #[test]
    fn modern_versions() {
        for v in ["1.18", "1.21.11", "26.1", "24w14a", "1.20.1-pre1"] {
            assert!(modern(v), "{v}");
        }
        for v in ["1.7.10", "1.17.1", "b1.7.3", "13w16a"] {
            assert!(!modern(v), "{v}");
        }
    }
}
