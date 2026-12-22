//! Место на диске (ROADMAP 33) и проверка компьютера для помощника (ROADMAP 46).
//! Всё считается локально и никуда не отправляется.

use std::path::Path;
use std::time::{Duration, SystemTime};

use serde::Serialize;
use tauri::{State, command};

use crate::engine::core::{diskgate, paths};
use crate::engine::game::GameWatcher;
use crate::engine::game::java;
use crate::engine::profiles::{store, world_copy};

type CmdResult<T> = Result<T, String>;

const GB: u64 = 1024 * 1024 * 1024;

// ---------- Место на диске ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceUsage {
    id: String,
    name: String,
    total: u64,
    mods: u64,
    worlds: u64,
    copies: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskUsage {
    free: Option<u64>,
    instances: Vec<InstanceUsage>,
    /// Версии, библиотеки, ресурсы и Java: общие для всех сборок, нужны для игры без сети
    shared: u64,
    /// Что можно удалить без последствий
    cache: u64,
}

/// Размер папки; по ссылкам не ходим
fn size(path: &Path) -> u64 {
    walkdir::WalkDir::new(path)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

/// Что чистит кнопка: только то, что скачается заново. `creator` (незаконченные публикации),
/// `authlib-injector` и `cosmetics` (нужны без сети) сюда не входят.
const CLEARABLE: [&str; 3] = ["shots", "modpacks", "installers"];
/// Свежие файлы не трогаем: их может использовать идущая установка
const FRESH: Duration = Duration::from_secs(3600);

fn clearable(cache: &Path, now: SystemTime) -> Vec<(std::path::PathBuf, u64)> {
    CLEARABLE
        .iter()
        .map(|dir| cache.join(dir))
        .filter(|dir| crate::engine::profiles::studio_history::reject_link(dir).is_ok())
        .flat_map(|dir| walkdir::WalkDir::new(dir).into_iter().flatten())
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let old = now.duration_since(meta.modified().ok()?).is_ok_and(|age| age > FRESH);
            old.then(|| (e.path().to_path_buf(), meta.len()))
        })
        .collect()
}

#[command]
pub async fn disk_usage() -> CmdResult<DiskUsage> {
    tokio::task::spawn_blocking(|| -> anyhow::Result<DiskUsage> {
        let mut instances = vec![];
        for inst in store::list()? {
            let dir = paths::instance_path(&inst.id)?;
            let game = paths::instance_game_dir(&inst.id)?;
            instances.push(InstanceUsage {
                total: size(&dir),
                mods: size(&game.join("mods")),
                worlds: size(&game.join("saves")),
                copies: size(&dir.join("backups")),
                id: inst.id,
                name: inst.name,
            });
        }
        instances.sort_by(|a, b| b.total.cmp(&a.total));
        let shared = [paths::versions_dir()?, paths::libraries_dir()?, paths::assets_dir()?, paths::java_dir()?];
        Ok(DiskUsage {
            free: diskgate::free_space(&paths::app_dir()?),
            instances,
            shared: shared.iter().map(|p| size(p)).sum(),
            cache: clearable(&paths::cache_dir()?, SystemTime::now()).iter().map(|(_, n)| n).sum(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

/// Очистить кэш. Возвращает, сколько байт освободили.
#[command]
pub async fn cache_clear(watcher: State<'_, GameWatcher>) -> CmdResult<u64> {
    if watcher.any_busy() {
        return Err("Сначала закройте игру и дождитесь окончания установки".into());
    }
    let cache = paths::cache_dir().map_err(|e| format!("{e:#}"))?;
    tokio::task::spawn_blocking(move || {
        clearable(&cache, SystemTime::now())
            .into_iter()
            .filter(|(path, _)| std::fs::remove_file(path).is_ok())
            .map(|(_, n)| n)
            .sum()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Удалить автокопии миров сборки. Ручные копии и сами миры остаются.
#[command]
pub async fn world_copies_clear(id: String, watcher: State<'_, GameWatcher>) -> CmdResult<u64> {
    let guard = watcher.begin_prepare(&id).ok_or("Сборка занята. Завершите игру или дождитесь окончания операции.")?;
    let backups = paths::instance_path(&id).map_err(|e| format!("{e:#}"))?.join("backups");
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        world_copy::clear(&backups)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{e:#}"))
}

// ---------- Проверка компьютера ----------

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    name: String,
    driver: Option<String>,
    /// ГГГГ-ММ-ДД
    driver_date: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcReport {
    os: Option<String>,
    cpu: Option<String>,
    cores: usize,
    memory_mb: u64,
    recommended_memory_mb: u64,
    gpus: Vec<Gpu>,
    java: Vec<u32>,
    free: Option<u64>,
    /// weak | medium | strong
    level: &'static str,
    /// Какие сборки потянет
    summary: &'static str,
    advice: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum GpuKind {
    Missing,
    Integrated,
    Discrete,
}

fn gpu_kind(gpus: &[Gpu]) -> GpuKind {
    let real: Vec<String> = gpus
        .iter()
        .map(|g| g.name.to_lowercase())
        .filter(|n| !n.contains("basic") && !n.contains("remote") && !n.contains("virtual"))
        .collect();
    if real.is_empty() {
        return GpuKind::Missing;
    }
    let discrete = |n: &String| {
        ["geforce", "quadro", "rtx", "gtx", "radeon rx", "radeon pro", "radeon(tm) rx"].iter().any(|k| n.contains(k))
            || (n.contains("arc") && n.contains("intel") && n.chars().any(|c| c.is_ascii_digit()))
    };
    if real.iter().any(discrete) { GpuKind::Discrete } else { GpuKind::Integrated }
}

fn verdict(memory_mb: u64, cores: usize, kind: GpuKind) -> (&'static str, &'static str) {
    // Windows видит чуть меньше памяти, чем стоит: 8 ГБ — это около 7,8
    if memory_mb < 7_000 || cores < 4 || kind == GpuKind::Missing {
        ("weak", "Подойдут обычный Minecraft и лёгкие сборки до 40–50 модов. Дальность прорисовки — 6–8 чанков.")
    } else if memory_mb < 15_000 || kind == GpuKind::Integrated {
        ("medium", "Подойдут сборки примерно до 150 модов. С шейдерами игра может заметно замедлиться.")
    } else {
        ("strong", "Подойдут большие сборки на 200 и больше модов, можно пробовать шейдеры.")
    }
}

fn advice(gpus: &[Gpu], kind: GpuKind, memory_mb: u64, free: Option<u64>, today: chrono::NaiveDate) -> Vec<String> {
    let mut out = vec![];
    if kind == GpuKind::Missing {
        out.push("Не нашли драйвер видеокарты. Установите его с сайта производителя, иначе Minecraft может не запуститься.".into());
    }
    for g in gpus {
        let date = g.driver_date.as_deref().and_then(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
        // Дата 2006 года — заглушка Microsoft, а не возраст драйвера
        if let Some(d) = date.filter(|d| *d > chrono::NaiveDate::from_ymd_opt(2010, 1, 1).unwrap()) {
            let years = (today - d).num_days() / 365;
            if years >= 2 {
                out.push(format!("Драйвер «{}» выпущен {}. Обновите его: старый драйвер — частая причина вылетов.", g.name, d.format("%d.%m.%Y")));
            }
        }
    }
    if gpus.len() > 1 && kind == GpuKind::Discrete {
        out.push("В компьютере две видеокарты. Если FPS низкий, выберите для Java мощную: «Параметры Windows» → «Дисплей» → «Графика».".into());
    }
    if memory_mb < 7_000 {
        out.push("Мало оперативной памяти. Перед игрой закройте браузер и другие программы.".into());
    }
    if free.is_some_and(|f| f < 10 * GB) {
        out.push("На диске меньше 10 ГБ. Посмотрите, что занимает место: «Настройки» → «Данные».".into());
    }
    out
}

/// Видеокарты и драйверы из реестра: без запуска посторонних программ
#[cfg(windows)]
fn gpus() -> Vec<Gpu> {
    use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
    const CLASS: &str = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let read = |key: &str, value: &str| -> Option<String> {
        let (key, value) = (wide(key), wide(value));
        let mut buf = [0u16; 512];
        let mut len = std::mem::size_of_val(&buf) as u32;
        // SAFETY: строки завершены нулём, размер буфера передан в байтах
        let code = unsafe {
            RegGetValueW(
                HKEY_LOCAL_MACHINE,
                key.as_ptr(),
                value.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast(),
                &mut len,
            )
        };
        let text = String::from_utf16_lossy(&buf[..(len as usize / 2).min(buf.len())]);
        let text = text.trim_end_matches('\0').trim();
        (code == 0 && !text.is_empty()).then(|| text.to_string())
    };
    let mut list: Vec<Gpu> = vec![];
    for i in 0..16 {
        let key = format!(r"{CLASS}\{i:04}");
        let Some(name) = read(&key, "DriverDesc") else { continue };
        if list.iter().any(|g| g.name == name) {
            continue;
        }
        // В реестре дата «месяц-день-год»
        let driver_date = read(&key, "DriverDate")
            .and_then(|d| chrono::NaiveDate::parse_from_str(&d, "%m-%d-%Y").ok())
            .map(|d| d.format("%Y-%m-%d").to_string());
        list.push(Gpu { name, driver: read(&key, "DriverVersion"), driver_date });
    }
    list
}

#[cfg(not(windows))]
fn gpus() -> Vec<Gpu> {
    vec![]
}

/// Половина ОЗУ, но в разумных рамках 2–8 ГБ
pub fn recommended_memory(total_mb: u64) -> u64 {
    (total_mb / 2).clamp(2048, 8192) / 512 * 512
}

#[command]
pub async fn pc_check() -> CmdResult<PcReport> {
    tokio::task::spawn_blocking(|| {
        let mut sys = sysinfo::System::new();
        sys.refresh_memory();
        sys.refresh_cpu_all();
        let memory_mb = sys.total_memory() / 1024 / 1024;
        let cores = sys.cpus().len();
        let gpus = gpus();
        let kind = gpu_kind(&gpus);
        let free = paths::app_dir().ok().and_then(|p| diskgate::free_space(&p));
        let (level, summary) = verdict(memory_mb, cores, kind);
        PcReport {
            os: sysinfo::System::long_os_version(),
            cpu: sys.cpus().first().map(|c| c.brand().trim().to_string()).filter(|s| !s.is_empty()),
            cores,
            memory_mb,
            recommended_memory_mb: recommended_memory(memory_mb),
            advice: advice(&gpus, kind, memory_mb, free, chrono::Local::now().date_naive()),
            gpus,
            java: java::list_managed().iter().map(|j| j.major_version).collect(),
            free,
            level,
            summary,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gpu(name: &str, date: &str) -> Gpu {
        Gpu { name: name.into(), driver: None, driver_date: Some(date.into()) }
    }

    #[test]
    fn cache_keeps_uploads_and_fresh_files() {
        let root = tempfile::tempdir().unwrap();
        for f in ["creator/upload.part", "authlib-injector/a.jar", "cosmetics/x", "modpacks/a.mrpack", "shots/1.jpg"] {
            let p = root.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, b"12345").unwrap();
        }
        assert!(clearable(root.path(), SystemTime::now()).is_empty());
        let later = clearable(root.path(), SystemTime::now() + FRESH * 2);
        assert_eq!(later.len(), 2);
        assert!(later.iter().all(|(p, n)| *n == 5 && !p.to_string_lossy().contains("creator")));
    }

    #[test]
    fn verdicts() {
        assert_eq!(gpu_kind(&[gpu("Microsoft Basic Display Adapter", "2006-06-21")]), GpuKind::Missing);
        assert_eq!(gpu_kind(&[gpu("Intel(R) UHD Graphics 620", "2024-01-01")]), GpuKind::Integrated);
        assert_eq!(gpu_kind(&[gpu("AMD Radeon(TM) Graphics", "2024-01-01")]), GpuKind::Integrated);
        assert_eq!(gpu_kind(&[gpu("NVIDIA GeForce RTX 3060", "2024-01-01")]), GpuKind::Discrete);
        assert_eq!(verdict(16_000, 12, GpuKind::Discrete).0, "strong");
        assert_eq!(verdict(16_000, 12, GpuKind::Integrated).0, "medium");
        assert_eq!(verdict(7_900, 8, GpuKind::Discrete).0, "medium");
        assert_eq!(verdict(4_000, 8, GpuKind::Discrete).0, "weak");
    }

    #[test]
    fn old_driver_advice() {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
        let check = |date| advice(&[gpu("GeForce", date)], GpuKind::Discrete, 16_000, None, today).len();
        assert_eq!(check("2021-03-01"), 1);
        assert_eq!(check("2026-10-01"), 0);
        assert_eq!(check("2006-06-21"), 0);
    }

    #[cfg(windows)]
    #[test]
    fn registry_read_does_not_fail() {
        for g in gpus() {
            assert!(!g.name.is_empty());
        }
    }
}
