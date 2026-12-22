//! Миры, скриншоты, новости Minecraft, модпаки

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State, command};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::engine::content::mrpack;
use crate::engine::core::http::HttpClient;
use crate::engine::core::paths::{instance_game_dir, instance_path, validate_segment};
use crate::engine::profiles::store::Instance;
use crate::engine::profiles::studio_history::reject_link;
use crate::engine::game::GameWatcher;

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

fn modified_iso(meta: &std::fs::Metadata) -> Option<String> {
    let t: chrono::DateTime<chrono::Utc> = meta.modified().ok()?.into();
    Some(t.to_rfc3339())
}

fn dir_size(path: &Path) -> u64 {
    walkdir::WalkDir::new(path)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

// ---------- Миры ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldInfo {
    pub folder: String,
    pub size: u64,
    pub last_played: Option<String>,
    /// icon.png как data URL
    pub icon: Option<String>,
}

#[command]
pub async fn world_list(id: String) -> CmdResult<Vec<WorldInfo>> {
    let saves = instance_game_dir(&id).map_err(err)?.join("saves");
    tokio::task::spawn_blocking(move || {
        let mut worlds: Vec<WorldInfo> = std::fs::read_dir(&saves)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| !e.file_name().to_string_lossy().starts_with(".restore-")
                && e.file_type().is_ok_and(|t| t.is_dir())
                && reject_link(&e.path()).is_ok()
                && e.path().join("level.dat").symlink_metadata().is_ok_and(|m| m.is_file()))
            .map(|e| {
                let path = e.path();
                let icon = std::fs::read(path.join("icon.png"))
                    .ok()
                    .filter(|b| b.len() < 256 * 1024)
                    .map(|b| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(b)));
                WorldInfo {
                    folder: e.file_name().to_string_lossy().into_owned(),
                    size: dir_size(&path),
                    last_played: std::fs::metadata(path.join("level.dat")).ok().and_then(|m| modified_iso(&m)),
                    icon,
                }
            })
            .collect();
        worlds.sort_by(|a, b| b.last_played.cmp(&a.last_played));
        worlds
    })
    .await
    .map_err(|e| e.to_string())
}

fn world_path(id: &str, folder: &str) -> anyhow::Result<PathBuf> {
    // Имя папки мира может содержать почти что угодно, кроме разделителей и «..»
    if folder.is_empty() || folder.contains(['/', '\\', ':']) || folder.ends_with(['.', ' ']) {
        anyhow::bail!("Недопустимое имя мира");
    }
    let game = instance_game_dir(id)?;
    let saves = game.join("saves");
    let path = saves.join(folder);
    for entry in [&game, &saves, &path] { reject_link(entry)?; }
    if !path.join("level.dat").symlink_metadata().is_ok_and(|m|m.is_file()) {
        anyhow::bail!("Мир не найден");
    }
    Ok(path)
}

#[command]
pub async fn recent_world(id: String) -> CmdResult<Option<String>> {
    let dir = instance_game_dir(&id).map_err(err)?.join("saves");
    tokio::task::spawn_blocking(move || {
        std::fs::read_dir(dir).ok()?.flatten().filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if !entry.file_type().ok()?.is_dir() || name.starts_with(['.', '-']) { return None; }
            reject_link(&entry.path()).ok()?;
            let level = entry.path().join("level.dat").symlink_metadata().ok()?;
            if !level.is_file() || level.len() == 0 { return None; }
            Some((level.modified().ok()?, name))
        }).max().map(|(_,name)| name)
    }).await.map_err(|e| e.to_string())
}

#[command]
pub async fn world_archives(id: String) -> CmdResult<Vec<String>> {
    let dir = instance_path(&id).map_err(err)?.join("backups");
    reject_link(&dir).map_err(err)?;
    if !dir.exists() { return Ok(vec![]); }
    let mut files = vec![];
    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".zip") && entry.file_type().is_ok_and(|t| t.is_file()) {
            files.push((entry.metadata().ok().and_then(|m| m.modified().ok()), name));
        }
    }
    files.sort_unstable_by(|a,b| b.cmp(a));
    Ok(files.into_iter().map(|(_,n)| n).collect())
}

fn restore_copy(src: &Path, saves: &Path) -> anyhow::Result<String> {
    use anyhow::ensure;
    use std::io::Read;
    ensure!(src.symlink_metadata()?.is_file(), "Ожидается ZIP-файл");
    let mut zip = zip::ZipArchive::new(std::fs::File::open(src)?)?;
    ensure!(zip.len() <= 200_000, "Слишком много файлов");
    std::fs::create_dir_all(saves)?;
    reject_link(saves)?;
    let stage = tempfile::Builder::new().prefix(".restore-").tempdir_in(saves)?;
    let mut remaining = 32u64 * 1024 * 1024 * 1024;
    for i in 0..zip.len() {
        let mut file = zip.by_index(i)?;
        let rel = file.enclosed_name().ok_or_else(|| anyhow::anyhow!("Недопустимый путь в архиве"))?;
        ensure!(rel.components().all(|p| matches!(p, std::path::Component::Normal(_)))
            && !file.name().contains([':', '\\']), "Неверное имя файла");
        let out = stage.path().join(rel);
        if file.is_dir() { std::fs::create_dir_all(out)?; continue; }
        if file.name() == "session.lock" { continue; }
        let size = file.size();
        ensure!(size <= remaining, "Мир больше 32 ГиБ");
        std::fs::create_dir_all(out.parent().unwrap())?;
        let mut dst = std::fs::File::create_new(out)?;
        let copied = std::io::copy(&mut (&mut file).take(size+1), &mut dst)?;
        ensure!(copied == size, "Ошибка размера файла");
        if file.name() == "level.dat" {
            // Unpacking an older save isn't a play session. Keep the date recorded
            // by the launcher (ZIP stores whole even seconds).
            use chrono::TimeZone;
            let t = file.last_modified();
            if let Some(date) = chrono::Utc.with_ymd_and_hms(
                t.year().into(),t.month().into(),t.day().into(),t.hour().into(),
                t.minute().into(),t.second().into()
            ).single() {
                dst.set_modified(std::time::SystemTime::from(date).min(std::time::SystemTime::now()))?;
            }
        }
        remaining -= copied;
    }
    ensure!(stage.path().join("level.dat").metadata().is_ok_and(|m| m.is_file() && m.len()>0),
        "В архиве отсутствует level.dat или файл пуст");
    let name = format!("Recovered-{}-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"), &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let dest = saves.join(&name);
    ensure!(!dest.exists(), "Папка уже существует");
    std::fs::rename(stage.path(), dest)?;
    Ok(name)
}

#[command]
pub async fn world_restore(id: String, archive: String, watcher: State<'_, crate::engine::game::GameWatcher>) -> CmdResult<String> {
    let guard = watcher.begin_prepare(&id).ok_or("Сборка занята. Завершите игру или дождитесь окончания операции.")?;
    if !world_archives(id.clone()).await?.contains(&archive) { return Err("Архив не найден".into()); }
    let src = instance_path(&id).map_err(err)?.join("backups").join(archive);
    let game = instance_game_dir(&id).map_err(err)?;
    reject_link(&game).map_err(err)?;
    let saves = game.join("saves");
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        restore_copy(&src, &saves)
    }).await.map_err(|e| e.to_string())?.map_err(err)
}

/// Резервная копия мира в zip (instances/<id>/backups)
#[command]
pub async fn world_backup(id: String, folder: String, watcher: State<'_, GameWatcher>) -> CmdResult<String> {
    backup_world(id, folder, &watcher).await
}

async fn backup_world(id: String, folder: String, watcher: &GameWatcher) -> CmdResult<String> {
    let guard = watcher.begin_prepare(&id).ok_or("Сборка занята. Завершите игру или дождитесь окончания операции.")?;
    let src = world_path(&id, &folder).map_err(err)?;
    let backups = instance_path(&id).map_err(err)?.join("backups");
    reject_link(&backups).map_err(err)?;
    let stamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S");
    let safe: String = folder.chars().take(80).map(|c| if c.is_alphanumeric() { c } else { '_' }).collect();
    let dest = backups.join(format!("{safe}_{stamp}_{}.zip",&uuid::Uuid::new_v4().simple().to_string()[..8]));
    let out = dest.clone();
    tokio::task::spawn_blocking(move || -> anyhow::Result<()> {
        let _guard = guard;
        use chrono::{Datelike,Timelike};
        std::fs::create_dir_all(&backups)?;
        anyhow::ensure!(src.join("level.dat").metadata()?.len()>0, "Пустой level.dat. Сохраните копию папки мира вручную.");
        let temp = tempfile::NamedTempFile::new_in(&backups)?;
        let mut zip = zip::ZipWriter::new(temp);
        let opts = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for entry in walkdir::WalkDir::new(&src).follow_root_links(false) {
            let entry = entry?;
            reject_link(entry.path())?;
            let rel = entry.path().strip_prefix(&src)?.to_string_lossy().replace('\\', "/");
            if rel.is_empty() || rel == "session.lock" {
                continue;
            }
            if entry.file_type().is_dir() {
                zip.add_directory(rel, opts)?;
            } else {
                let mut options = opts;
                if rel == "level.dat" {
                    let t: chrono::DateTime<chrono::Utc> = entry.metadata()?.modified()?.into();
                    if let Ok(date) = zip::DateTime::from_date_and_time(
                        t.year() as u16,t.month() as u8,t.day() as u8,t.hour() as u8,t.minute() as u8,t.second() as u8
                    ) { options = options.last_modified_time(date); }
                }
                zip.start_file(rel, options)?;
                std::io::copy(&mut std::fs::File::open(entry.path())?, &mut zip)?;
            }
        }
        zip.finish()?.persist_noclobber(&out)?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(err)?;
    Ok(dest.to_string_lossy().into_owned())
}

#[command]
pub async fn world_delete(id: String, folder: String, watcher: State<'_, GameWatcher>) -> CmdResult<()> {
    let _guard = watcher.begin_prepare(&id).ok_or("Сборка занята. Завершите игру или дождитесь окончания операции.")?;
    let path = world_path(&id, &folder).map_err(err)?;
    std::fs::remove_dir_all(path).map_err(|e| e.to_string())
}

/// Открыть подпапку сборки в проводнике (saves, screenshots, mods, backups…)
#[command]
pub async fn instance_open_subfolder(app: AppHandle, id: String, sub: String) -> CmdResult<()> {
    validate_segment(&sub).map_err(err)?;
    let dir = if sub == "backups" {
        instance_path(&id).map_err(err)?.join("backups")
    } else {
        instance_game_dir(&id).map_err(err)?.join(&sub)
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

// ---------- Скриншоты ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screenshot {
    pub name: String,
    pub path: String,
    pub taken_at: Option<String>,
    pub size: u64,
}

#[command]
pub async fn screenshot_list(id: String) -> CmdResult<Vec<Screenshot>> {
    let dir = instance_game_dir(&id).map_err(err)?.join("screenshots");
    let mut shots: Vec<Screenshot> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x.eq_ignore_ascii_case("png")))
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            Some(Screenshot {
                name: e.file_name().to_string_lossy().into_owned(),
                path: e.path().to_string_lossy().into_owned(),
                taken_at: modified_iso(&meta),
                size: meta.len(),
            })
        })
        .collect();
    shots.sort_by(|a, b| b.taken_at.cmp(&a.taken_at));
    Ok(shots)
}

#[command]
pub async fn screenshot_delete(id: String, name: String) -> CmdResult<()> {
    validate_segment(&name).map_err(err)?;
    let path = instance_game_dir(&id).map_err(err)?.join("screenshots").join(name);
    std::fs::remove_file(path).map_err(|e| e.to_string())
}

#[command]
pub async fn open_file(app: AppHandle, path: String) -> CmdResult<()> {
    // Открываем только файлы внутри каталога данных лаунчера
    let root = crate::engine::core::paths::app_dir().map_err(err)?;
    let canon = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    if !canon.starts_with(&root) {
        return Err("Файл вне папки лаунчера".into());
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

// ---------- Новости ----------

#[derive(Deserialize)]
struct PatchNotes {
    entries: Vec<PatchEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchEntry {
    title: String,
    version: String,
    #[serde(rename = "type")]
    kind: String,
    image: PatchImage,
    #[serde(default)]
    date: Option<String>,
    #[serde(default)]
    short_text: Option<String>,
}

#[derive(Deserialize)]
struct PatchImage {
    url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsItem {
    pub title: String,
    pub version: String,
    pub kind: String,
    pub image: String,
    pub date: Option<String>,
    pub summary: Option<String>,
    pub url: String,
}

#[command]
pub async fn mc_news(http: State<'_, HttpClient>) -> CmdResult<Vec<NewsItem>> {
    let notes: PatchNotes = http
        .get_json("https://launchercontent.mojang.com/v2/javaPatchNotes.json")
        .await
        .map_err(err)?;
    Ok(notes
        .entries
        .into_iter()
        .take(10)
        .map(|e| NewsItem {
            url: format!(
                "https://www.minecraft.net/ru-ru/article/minecraft-java-edition-{}",
                e.version.replace('.', "-")
            ),
            image: format!("https://launchercontent.mojang.com{}", e.image.url),
            title: e.title,
            version: e.version,
            kind: e.kind,
            date: e.date,
            summary: e.short_text,
        })
        .collect())
}

// ---------- Модпаки ----------

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PackProgressEvent {
    label: String,
    done: u64,
    total: u64,
}

fn emit_pack(app: &AppHandle, label: &str, done: u64, total: u64) {
    let _ = app.emit("modpack-progress", PackProgressEvent { label: label.into(), done, total });
}

/// Версии модпака: игрок выбирает версию игры (1.20.1, 1.21.1…) и версию модпака под неё
#[command]
pub async fn modpack_versions(http: State<'_, HttpClient>, project_id: String) -> CmdResult<Vec<mrpack::PackVersion>> {
    mrpack::pack_versions(&http, &project_id).await.map_err(err)
}

/// Карточки модпаков по id или ссылке-имени; пропавших с Modrinth в ответе нет (ROADMAP 12)
#[command]
pub async fn modpack_infos(http: State<'_, HttpClient>, ids: Vec<String>) -> CmdResult<Vec<mrpack::PackInfo>> {
    mrpack::pack_infos(&http, &ids).await.map_err(err)
}

/// Установить модпак с Modrinth как новую сборку
#[command]
pub async fn modpack_install(
    app: AppHandle,
    http: State<'_, HttpClient>,
    project_id: String,
    accent: Option<String>,
    memory_mb: Option<u32>,
    version_id: Option<String>,
) -> CmdResult<Instance> {
    let progress = |label: &str, done: u64, total: u64| emit_pack(&app, label, done, total);
    progress("Скачиваем модпак", 0, 1);
    let (file, _title) = mrpack::download_from_modrinth(&http, &project_id, version_id.as_deref()).await.map_err(err)?;
    let result = mrpack::install_mrpack(&http, &file, accent, memory_mb.unwrap_or(6144), &progress).await;
    let _ = tokio::fs::remove_file(&file).await;
    result.map_err(err)
}

/// Выбрать .mrpack на диске и установить
#[command]
pub async fn mrpack_import(
    app: AppHandle,
    http: State<'_, HttpClient>,
    accent: Option<String>,
    memory_mb: Option<u32>,
) -> CmdResult<Option<Instance>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Выберите модпак")
        .add_filter("Модпак Modrinth", &["mrpack"])
        .blocking_pick_file();
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let progress = |label: &str, done: u64, total: u64| emit_pack(&app, label, done, total);
    mrpack::install_mrpack(&http, &path, accent, memory_mb.unwrap_or(6144), &progress)
        .await
        .map(Some)
        .map_err(err)
}

// ---------- Импорт из других лаунчеров ----------

use crate::engine::profiles::{export, imports, store};

/// Выбрать папку сборки другого лаунчера, перенести её как новую сборку
#[command]
pub async fn import_instance(
    app: AppHandle,
    http: State<'_, HttpClient>,
    accent: Option<String>,
    memory_mb: Option<u32>,
) -> CmdResult<Option<Instance>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Папка сборки Prism, MultiMC, CurseForge или .minecraft")
        .blocking_pick_folder();
    let Some(picked) = picked else { return Ok(None) };
    let dir = picked.into_path().map_err(|e| e.to_string())?;
    let detected = imports::detect(&dir).map_err(err)?;

    // Версию не удалось определить (например, профиль «последний релиз») — берём последний релиз
    let game_version = match &detected.game_version {
        Some(v) => v.clone(),
        None => crate::engine::game::manifest::fetch_version_list(&http)
            .await
            .map_err(err)?
            .latest
            .release,
    };

    emit_pack(&app, &format!("Переносим из {}", detected.source_label), 0, 1);
    let app2 = app.clone();
    let inst = tokio::task::spawn_blocking(move || {
        let progress = |done: u64, total: u64| emit_pack(&app2, "Копируем файлы", done, total);
        imports::import(&detected, &game_version, memory_mb.unwrap_or(4096), accent, &progress)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(err)?;
    Ok(Some(inst))
}

/// Экспорт сборки в .mrpack (диалог сохранения)
#[command]
pub async fn export_instance(app: AppHandle, http: State<'_, HttpClient>, id: String) -> CmdResult<Option<String>> {
    let inst = store::get(&id).map_err(err)?;
    let safe: String = inst
        .name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' })
        .collect();
    let picked = app
        .dialog()
        .file()
        .set_title("Сохранить модпак")
        .set_file_name(format!("{}.mrpack", safe.trim()))
        .add_filter("Модпак Modrinth", &["mrpack"])
        .blocking_save_file();
    let Some(picked) = picked else { return Ok(None) };
    let dest = picked.into_path().map_err(|e| e.to_string())?;
    let progress = |label: &str, done: u64, total: u64| emit_pack(&app, label, done, total);
    export::export_mrpack(&http, &inst, &dest, &progress).await.map_err(err)?;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

/// Сохранить текстовый файл (выгрузка CSV из админки) через диалог «Сохранить как»
#[command]
pub async fn save_text_file(app: AppHandle, name: String, text: String) -> CmdResult<Option<String>> {
    let safe: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.') { c } else { '_' })
        .take(120)
        .collect();
    let ext = safe.rsplit('.').next().filter(|e| *e == "csv" || *e == "txt").unwrap_or("txt").to_string();
    let picked = app
        .dialog()
        .file()
        .set_title("Сохранить файл")
        .set_file_name(&safe)
        .add_filter(ext.to_uppercase(), &[ext.as_str()])
        .blocking_save_file();
    let Some(picked) = picked else { return Ok(None) };
    let dest = picked.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&dest, text.as_bytes()).map_err(|e| format!("Не удалось сохранить файл: {e}"))?;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

// ---------- Обложки ----------

#[command]
pub async fn instance_set_cover(app: AppHandle, id: String) -> CmdResult<Option<Instance>> {
    let picked = app
        .dialog()
        .file()
        .set_title("Картинка для обложки")
        .add_filter("Изображения", &["png", "jpg", "jpeg", "webp", "gif"])
        .blocking_pick_file();
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    store::set_cover(&id, &path).map(Some).map_err(err)
}

#[command]
pub async fn instance_clear_cover(id: String) -> CmdResult<Instance> {
    store::clear_cover(&id).map_err(err)
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    use std::{fs,io::Write};

    #[tokio::test]
    #[ignore = "Требуется отдельная HYTPOTCHI_HOME и тестовый мир в instances/qa310"]
    async fn saved_world_round_trip() {
        let home = std::env::var("HYTPOTCHI_HOME").expect("требуется отдельная папка");
        let dir = Path::new(&home).join("instances/qa310/minecraft/saves");
        let original = dir.join("Original");
        let level = fs::read(original.join("level.dat")).unwrap();
        let watcher = GameWatcher::new();
        let guard = watcher.begin_prepare("qa310").unwrap();
        assert!(backup_world("qa310".into(),"Original".into(),&watcher).await.is_err());
        drop(guard);
        let archive = backup_world("qa310".into(),"Original".into(),&watcher).await.unwrap();
        let name = restore_copy(Path::new(&archive), &dir).unwrap();
        let restored_at = fs::metadata(dir.join(&name).join("level.dat")).unwrap().modified().unwrap();
        let original_at = fs::metadata(original.join("level.dat")).unwrap().modified().unwrap();
        assert!(original_at.duration_since(restored_at).unwrap().as_secs()<2);
        for entry in walkdir::WalkDir::new(&original) {
            let item = entry.unwrap();
            if !item.file_type().is_file() || item.file_name() == "session.lock" { continue; }
            let rel = item.path().strip_prefix(&original).unwrap();
            assert_eq!(fs::read(item.path()).unwrap(), fs::read(dir.join(&name).join(rel)).unwrap(), "{}", rel.display());
        }
        assert_eq!(fs::read(original.join("level.dat")).unwrap(),level);
        assert!(!dir.join(name).join("session.lock").exists());
    }

    #[test]
    fn restores_separately_and_discards_invalid_archives() {
        let root = tempfile::tempdir().unwrap();
        let saves = root.path().join("saves");
        fs::create_dir_all(saves.join("original")).unwrap();
        fs::write(saves.join("original/level.dat"), b"keep").unwrap();
        let src = root.path().join("world.zip");
        for (entry, valid) in [("../escape", false), ("region/file", false), ("level.dat", true)] {
            let mut zip = zip::ZipWriter::new(fs::File::create(&src).unwrap());
            zip.start_file(entry, zip::write::FileOptions::default()).unwrap();
            zip.write_all(b"archive").unwrap();
            zip.finish().unwrap();
            let result = restore_copy(&src, &saves);
            if valid {
                assert_eq!(fs::read(saves.join(result.unwrap()).join("level.dat")).unwrap(), b"archive");
            } else {
                assert!(result.is_err());
                assert_eq!(fs::read_dir(&saves).unwrap().count(), 1);
            }
            assert_eq!(fs::read(saves.join("original/level.dat")).unwrap(), b"keep");
        }
    }
}
