//! Перетаскивание файлов в окно лаунчера: мод (.jar) — в сборку, модпак (.mrpack) — новой
//! сборкой, скин (.png) — в библиотеку.
//!
//! Пути запоминает сам бэкенд в момент броска (событие окна), интерфейс получает только их
//! номера. Так интерфейс не может попросить прочитать произвольный файл с диска — только то,
//! что игрок сам бросил в окно.

use std::io::Read as _;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use parking_lot::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, command};

use crate::engine::content::mrpack;
use crate::engine::core::http::HttpClient;
use crate::engine::core::paths::instance_mods_dir;
use crate::engine::profiles::store::{self, Instance};

/// Больше файлов за один бросок не берём
const MAX_FILES: usize = 20;
/// Самый большой мод, который примем (обычные — до 50 МБ)
const MAX_MOD: u64 = 256 * 1024 * 1024;

/// Что лежит в брошенном файле — по расширению
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DropKind {
    Mod,
    Modpack,
    Skin,
    Unknown,
}

pub fn kind_of(path: &Path) -> DropKind {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("jar") => DropKind::Mod,
        Some("mrpack") => DropKind::Modpack,
        Some("png") => DropKind::Skin,
        _ => DropKind::Unknown,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedFile {
    /// Номер в последнем броске — по нему интерфейс просит установить файл
    pub index: usize,
    pub name: String,
    pub kind: DropKind,
}

/// Файлы последнего броска
#[derive(Default)]
pub struct DroppedFiles(Mutex<Vec<PathBuf>>);

impl DroppedFiles {
    /// Запомнить бросок и описать его для интерфейса (папки и лишние файлы отбрасываем)
    pub fn remember(&self, paths: &[PathBuf]) -> Vec<DroppedFile> {
        let files: Vec<PathBuf> = paths.iter().filter(|p| p.is_file()).take(MAX_FILES).cloned().collect();
        let described = files
            .iter()
            .enumerate()
            .map(|(index, p)| DroppedFile {
                index,
                name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                kind: kind_of(p),
            })
            .collect();
        *self.0.lock() = files;
        described
    }

    fn path(&self, index: usize) -> Result<PathBuf> {
        self.0.lock().get(index).cloned().context("Файл уже недоступен — перетащите его ещё раз")
    }
}

/// Событие окна «файлы брошены»: запоминаем и сообщаем интерфейсу
pub fn on_drop(app: &AppHandle, paths: &[PathBuf]) {
    let Some(state) = app.try_state::<DroppedFiles>() else { return };
    let files = state.remember(paths);
    if !files.is_empty() {
        let _ = app.emit("files-dropped", files);
    }
}

/// Похоже ли на мод: jar-архив с описанием мода хотя бы одного загрузчика
fn check_mod(path: &Path) -> Result<()> {
    let size = std::fs::metadata(path)?.len();
    if size > MAX_MOD {
        bail!("Файл больше 256 МБ — это не похоже на мод");
    }
    let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?).context("Файл повреждён или это не мод")?;
    const MARKERS: [&str; 5] = [
        "fabric.mod.json",
        "quilt.mod.json",
        "META-INF/mods.toml",
        "META-INF/neoforge.mods.toml",
        "mcmod.info",
    ];
    if MARKERS.iter().any(|m| zip.by_name(m).is_ok()) {
        return Ok(());
    }
    // Старые моды Forge без описания: хотя бы классы внутри
    for i in 0..zip.len().min(2000) {
        let mut f = zip.by_index(i)?;
        if f.name().ends_with(".class") {
            let mut probe = [0u8; 4];
            if f.read_exact(&mut probe).is_ok() && probe == [0xCA, 0xFE, 0xBA, 0xBE] {
                return Ok(());
            }
        }
    }
    bail!("Это не мод Minecraft")
}

/// Положить мод в папку mods сборки. Возвращает имя файла
pub fn install_mod(src: &Path, inst: &Instance) -> Result<String> {
    if inst.loader.is_none() {
        bail!("«{}» — ванильная сборка, моды в неё не ставятся", inst.name);
    }
    check_mod(src)?;
    let name = src.file_name().and_then(|n| n.to_str()).context("Странное имя файла")?.to_string();
    crate::engine::core::paths::validate_segment(&name)?;
    let dir = instance_mods_dir(&inst.id)?;
    std::fs::create_dir_all(&dir)?;
    let dest = dir.join(&name);
    if dest.exists() || dir.join(format!("{name}.disabled")).exists() {
        bail!("{name} уже есть в «{}»", inst.name);
    }
    // Сначала во временный файл: оборванное копирование не оставит битый мод
    let part = dir.join(format!(".{name}.part"));
    let copied = std::fs::copy(src, &part)
        .context("Не удалось скопировать файл")
        .and_then(|_| std::fs::rename(&part, &dest).context("Не удалось положить мод в папку"));
    if let Err(e) = copied {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    Ok(name)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DropResult {
    /// Мод положен в сборку
    Mod { name: String, instance: String },
    /// Модпак установлен новой сборкой
    Modpack { instance: Box<Instance> },
    /// Скин добавлен в библиотеку
    Skin { id: String, name: String },
}

/// Установить файл номер `index` из последнего броска.
/// `instance_id` — сборка для мода; `variant` — модель скина (classic / slim)
#[command]
pub async fn drop_import(
    app: AppHandle,
    http: State<'_, HttpClient>,
    dropped: State<'_, DroppedFiles>,
    index: usize,
    instance_id: Option<String>,
    variant: Option<String>,
    accent: Option<String>,
    memory_mb: Option<u32>,
) -> Result<DropResult, String> {
    let path = dropped.path(index).map_err(|e| format!("{e:#}"))?;
    let run = async {
        match kind_of(&path) {
            DropKind::Mod => {
                let id = instance_id.context("Сначала выберите сборку, в которую ставить мод")?;
                let inst = store::get(&id)?;
                let instance = inst.name.clone();
                let name = tokio::task::spawn_blocking(move || install_mod(&path, &inst)).await??;
                Ok(DropResult::Mod { name, instance })
            }
            DropKind::Modpack => {
                let progress = |label: &str, done: u64, total: u64| {
                    let _ = app.emit(
                        "modpack-progress",
                        serde_json::json!({ "label": label, "done": done, "total": total }),
                    );
                };
                let instance = mrpack::install_mrpack(&http, &path, accent, memory_mb.unwrap_or(6144), &progress).await?;
                Ok(DropResult::Modpack { instance: Box::new(instance) })
            }
            DropKind::Skin => {
                let bytes = std::fs::read(&path)?;
                let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Скин".into());
                let skin = super::skins::add_to_library(&bytes, &name, variant.as_deref().unwrap_or("classic"))?;
                Ok(DropResult::Skin { id: skin.id, name: skin.name })
            }
            DropKind::Unknown => bail!("Такие файлы лаунчер не принимает — только .jar, .mrpack и .png"),
        }
    };
    run.await.map_err(|e: anyhow::Error| format!("{e:#}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    fn jar(dir: &Path, name: &str, entries: &[(&str, &[u8])]) -> PathBuf {
        let path = dir.join(name);
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (entry, data) in entries {
            zip.start_file(*entry, zip::write::FileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn kinds_by_extension() {
        assert_eq!(kind_of(Path::new("Sodium.JAR")), DropKind::Mod);
        assert_eq!(kind_of(Path::new("pack.mrpack")), DropKind::Modpack);
        assert_eq!(kind_of(Path::new("me.png")), DropKind::Skin);
        assert_eq!(kind_of(Path::new("virus.exe")), DropKind::Unknown);
        assert_eq!(kind_of(Path::new("noext")), DropKind::Unknown);
    }

    #[test]
    fn mods_are_recognised() {
        let dir = tempfile::tempdir().unwrap();
        let fabric = jar(dir.path(), "a.jar", &[("fabric.mod.json", b"{}")]);
        let old_forge = jar(dir.path(), "b.jar", &[("net/x/Mod.class", &[0xCA, 0xFE, 0xBA, 0xBE, 0, 0])]);
        let junk = jar(dir.path(), "c.jar", &[("readme.txt", b"hi")]);
        let not_zip = dir.path().join("d.jar");
        std::fs::write(&not_zip, b"not a zip").unwrap();
        assert!(check_mod(&fabric).is_ok());
        assert!(check_mod(&old_forge).is_ok());
        assert!(check_mod(&junk).is_err());
        assert!(check_mod(&not_zip).is_err());
    }

    #[test]
    fn only_dropped_files_are_reachable() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("skin.png");
        std::fs::write(&file, b"x").unwrap();
        let state = DroppedFiles::default();
        // Папку и несуществующий файл отбрасываем
        let described = state.remember(&[dir.path().to_path_buf(), file.clone(), dir.path().join("missing.jar")]);
        assert_eq!(described.len(), 1);
        assert_eq!(described[0].kind, DropKind::Skin);
        assert_eq!(state.path(0).unwrap(), file);
        assert!(state.path(1).is_err());
    }
}
