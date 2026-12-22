//! Каталог CurseForge: поиск, установка в сборку и модпаки.
//! Ключ API есть только на сервере Hytpotchi; лаунчер получает от него ссылки на CDN CurseForge
//! и сам сверяет размер и SHA-1 каждого файла.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, State, command};

use super::content::{IndexEntry, err, load_index, record_version, save_index, world_dir};
use crate::engine::accounts::hytpotchi;
use crate::engine::content::mrpack;
use crate::engine::core::http::{HttpClient, VerifiedDownload};
use crate::engine::core::paths::{instance_mods_dir, instance_resourcepacks_dir, instance_shaderpacks_dir};
use crate::engine::core::safepath::safe_file_name;
use crate::engine::profiles::store::{self, Instance};

type CmdResult<T> = Result<T, String>;

/// Файл с CurseForge, как его отдаёт сервер
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CfFile {
    pub(crate) mod_id: u64,
    pub(crate) file_id: u64,
    title: String,
    pub(crate) file_name: String,
    size: u64,
    sha1: Option<String>,
    url: Option<String>,
    #[serde(rename = "type")]
    pub(super) kind: String,
}

/// Ссылки только на CDN CurseForge: архивы модов, паков и модпаков
pub(crate) fn trusted_cf_file(url: &str) -> bool {
    let lower = url.to_lowercase();
    (url.starts_with("https://edge.forgecdn.net/files/") || url.starts_with("https://mediafilez.forgecdn.net/files/"))
        && (lower.ends_with(".jar") || lower.ends_with(".zip"))
        && !url.contains(['?', '#', ' ', '\\'])
        && !url.contains("/../")
}

/// Оба адреса CDN CurseForge для файла модпака: сначала рабочий mediafilez,
/// edge.forgecdn.net (сейчас отвечает 404) — запасной. Хеш проверяется в любом случае.
fn cdn_urls(url: &str) -> Vec<String> {
    use crate::engine::core::mirror::{CF_EDGE, CF_MEDIA};
    let main = crate::engine::core::mirror::curseforge_url(url);
    let spare = main.strip_prefix(CF_MEDIA).map(|rest| format!("{CF_EDGE}{rest}"));
    std::iter::once(main).chain(spare).collect()
}

/// «cf:123» → 123
fn cf_id(project_id: &str) -> Result<u64> {
    project_id
        .strip_prefix("cf:")
        .and_then(|n| n.parse().ok())
        .filter(|n: &u64| *n > 0)
        .context("Неверный проект CurseForge")
}

async fn server(http: &HttpClient, path: &str, body: Value) -> Result<Value> {
    hytpotchi::post(http, path, None, body).await
}

#[command]
#[allow(clippy::too_many_arguments)]
pub async fn cf_search(
    http: State<'_, HttpClient>,
    query: String,
    project_type: String,
    game_version: Option<String>,
    loader: Option<String>,
    sort: Option<String>,
    offset: Option<u32>,
    category: Option<u32>,
) -> CmdResult<Value> {
    server(&http, "/api/cf/search", json!({
        "type": project_type, "query": query, "gameVersion": game_version, "loader": loader,
        "sort": sort, "offset": offset.unwrap_or(0), "category": category,
    }))
    .await
    .map_err(err)
}

#[command]
pub async fn cf_categories(http: State<'_, HttpClient>, project_type: String) -> CmdResult<Value> {
    server(&http, "/api/cf/categories", json!({ "type": project_type })).await.map(|v| v["categories"].clone()).map_err(err)
}

pub(crate) async fn resolve(http: &HttpClient, mod_id: u64, game: Option<&str>, loader: Option<&str>) -> Result<Vec<CfFile>> {
    let reply = server(http, "/api/cf/resolve", json!({ "modId": mod_id, "gameVersion": game, "loader": loader })).await?;
    serde_json::from_value(reply["files"].clone()).context("Сервер прислал неверный список файлов")
}

/// Проверенная загрузка файла CurseForge в папку
pub(super) async fn fetch(http: &HttpClient, file: &CfFile, dir: &Path) -> Result<String> {
    let url = file.url.as_deref().with_context(|| format!("{}: автор запретил скачивание в сторонних лаунчерах", file.title))?;
    let sha1 = file.sha1.as_deref().context("Нет хеша файла")?;
    ensure!(trusted_cf_file(url), "Недоверенная ссылка CurseForge");
    ensure!(file.size > 0 && file.size <= 1 << 30, "{}: неверный размер файла", file.title);
    let name = safe_file_name(&file.file_name)?;
    std::fs::create_dir_all(dir)?;
    // Запасной хост CDN подставляет mirror::candidates
    http.download_any(&cdn_urls(url), &dir.join(&name), VerifiedDownload::new().with_size(file.size).with_sha1(sha1)).await?;
    Ok(name)
}

fn dir_for(instance_id: &str, kind: &str) -> Result<PathBuf> {
    match kind {
        "mod" => instance_mods_dir(instance_id),
        "resourcepack" => instance_resourcepacks_dir(instance_id),
        "shader" => instance_shaderpacks_dir(instance_id),
        other => bail!("Неподдерживаемый тип: {other}"),
    }
}

#[derive(Serialize)]
pub struct CfInstallResult {
    installed: Vec<String>,
}

/// Поставить проект CurseForge в сборку: мод с обязательными зависимостями, ресурспак, шейдер или датапак (в мир)
#[command]
pub async fn cf_install(
    http: State<'_, HttpClient>,
    project_id: String,
    instance_id: String,
    any_version: Option<bool>,
    world: Option<String>,
) -> CmdResult<CfInstallResult> {
    install(&http, &project_id, &instance_id, any_version.unwrap_or(false), world.as_deref()).await.map_err(err)
}

pub(crate) async fn install(http: &HttpClient, project_id: &str, instance_id: &str, any_version: bool, world: Option<&str>) -> Result<CfInstallResult> {
    let id = cf_id(project_id)?;
    let inst: Instance = store::get(instance_id)?;
    // Сначала под версию игры; «Все версии» (паки) — если подходящей нет, берём самую новую
    let files = match resolve(http, id, Some(&inst.game_version), inst.loader.as_deref()).await {
        Err(_) if any_version => resolve(http, id, None, inst.loader.as_deref()).await?,
        other => other?,
    };
    let root = files.first().context("Пустой ответ сервера")?;
    if root.kind == "mod" && inst.loader.is_none() {
        bail!("Для модов нужен загрузчик — создайте сборку с Fabric, Forge, NeoForge или Quilt");
    }
    if root.kind == "modpack" {
        bail!("Модпак ставится как отдельная сборка — вкладка «Модпаки» в каталоге");
    }
    let mut index = load_index(instance_id);
    let mut installed = Vec::new();
    crate::engine::core::diskgate::check(files.iter().map(|f| f.size).sum())?;
    // id модов, что уже лежат в сборке (в том числе с Modrinth): второй такой же jar ломает запуск
    let mods_dir = instance_mods_dir(instance_id)?;
    let present = if files.iter().any(|f| f.kind == "mod") { mod_ids(&mods_dir) } else { Vec::new() };
    for file in &files {
        let key = format!("cf:{}", file.mod_id);
        if file.kind == "datapack" {
            let world = world.context("Выберите мир для датапака")?;
            fetch(http, file, &world_dir(instance_id, world)?.join("datapacks")).await?;
            installed.push(file.title.clone());
            continue;
        }
        // Зависимость уже стоит (этой или другой версии) — не трогаем
        if file.mod_id != id && index.entries.contains_key(&key) {
            continue;
        }
        if index.entries.get(&key).and_then(|e| e.version_id.clone()) == Some(format!("cf:{}", file.file_id)) {
            continue;
        }
        let own = index.entries.get(&key).map(|e| e.filename.clone());
        let name = fetch(http, file, &dir_for(instance_id, &file.kind)?).await?;
        if file.kind == "mod" {
            let path = mods_dir.join(&name);
            let new_id = crate::commands::repair::inspect_jar(&path).ok().and_then(|i| i.mod_id);
            // Тот же мод из другого источника (Modrinth, вручную): зависимость пропускаем, основной не ставим
            let clash = new_id.as_deref().and_then(|nid| {
                present.iter().find(|(f, pid)| f != &name && Some(f) != own.as_ref() && pid.as_deref() == Some(nid))
            });
            if let Some((other, _)) = clash {
                let _ = std::fs::remove_file(&path);
                if file.mod_id != id {
                    continue;
                }
                bail!("{} уже стоит в сборке ({other}) — второй такой же мод сломает запуск", file.title);
            }
        }
        record_version(instance_id, &mut index, IndexEntry {
            project_id: key,
            title: file.title.clone(),
            filename: name,
            kind: file.kind.clone(),
            icon_url: None,
            version_id: Some(format!("cf:{}", file.file_id)),
            version_number: Some(file.file_name.clone()),
            version_type: Some("release".into()),
        })?;
        save_index(instance_id, &index)?;
        installed.push(file.title.clone());
    }
    Ok(CfInstallResult { installed })
}

/// Моды в папке: (файл, id мода из jar) — чтобы не поставить тот же мод второй раз из другого источника
pub(super) fn mod_ids(dir: &Path) -> Vec<(String, Option<String>)> {
    let Ok(read) = std::fs::read_dir(dir) else { return Vec::new() };
    read.flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(".jar") || n.ends_with(".jar.disabled"))
        .map(|n| {
            let id = crate::commands::repair::inspect_jar(&dir.join(&n)).ok().and_then(|i| i.mod_id);
            (n, id)
        })
        .collect()
}

// ---------- Модпаки ----------

#[derive(Deserialize)]
struct Manifest {
    minecraft: ManifestGame,
    #[serde(default)]
    name: String,
    #[serde(default)]
    version: String,
    files: Vec<ManifestFile>,
    #[serde(default = "overrides_dir")]
    overrides: String,
}
fn overrides_dir() -> String {
    "overrides".into()
}
#[derive(Deserialize)]
struct ManifestGame {
    version: String,
    #[serde(default, rename = "modLoaders")]
    mod_loaders: Vec<ManifestLoader>,
}
#[derive(Deserialize)]
struct ManifestLoader {
    id: String,
    #[serde(default)]
    primary: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestFile {
    #[serde(rename = "projectID")]
    _project: u64,
    #[serde(rename = "fileID")]
    file: u64,
    #[serde(default = "yes")]
    required: bool,
}
fn yes() -> bool {
    true
}

/// «forge-47.2.0» → ключ зависимости .mrpack и версия загрузчика
fn loader_dependency(id: &str) -> Option<(&'static str, String)> {
    let (name, version) = id.split_once('-')?;
    let key = match name {
        "forge" => "forge",
        "neoforge" => "neoforge",
        "fabric" => "fabric-loader",
        "quilt" => "quilt-loader",
        _ => return None,
    };
    (!version.is_empty()).then(|| (key, version.to_string()))
}

/// Папка внутри сборки для файла модпака
fn pack_folder(kind: &str) -> Option<&'static str> {
    match kind {
        "mod" => Some("mods"),
        "resourcepack" => Some("resourcepacks"),
        "shader" => Some("shaderpacks"),
        _ => None,
    }
}

/// Собрать .mrpack из модпака CurseForge: индекс по ответу сервера и overrides из архива.
/// Возвращает файлы, которые придётся поставить вручную.
fn convert_pack(src: &Path, dest: &Path, files: &[CfFile]) -> Result<Vec<String>> {
    let mut zip = zip::ZipArchive::new(std::fs::File::open(src)?)?;
    let manifest: Manifest = {
        let mut buf = Vec::new();
        zip.by_name("manifest.json").context("Это не модпак CurseForge (нет manifest.json)")?.read_to_end(&mut buf)?;
        serde_json::from_slice(&buf).context("Неверный manifest.json")?
    };
    let mut deps = serde_json::Map::new();
    deps.insert("minecraft".into(), json!(manifest.minecraft.version));
    let loader = manifest.minecraft.mod_loaders.iter().find(|l| l.primary).or(manifest.minecraft.mod_loaders.first());
    if let Some(l) = loader {
        let (key, version) = loader_dependency(&l.id).with_context(|| format!("Неизвестный загрузчик {}", l.id))?;
        deps.insert(key.into(), json!(version));
    }
    let mut index_files = Vec::new();
    let mut missing = Vec::new();
    let mut paths = std::collections::HashSet::new();
    for f in manifest.files.iter().filter(|f| f.required) {
        let Some(info) = files.iter().find(|i| i.file_id == f.file) else {
            missing.push(format!("файл {}", f.file));
            continue;
        };
        let (Some(url), Some(sha1), Some(folder)) = (info.url.as_deref(), info.sha1.as_deref(), pack_folder(&info.kind)) else {
            missing.push(info.title.clone());
            continue;
        };
        if !trusted_cf_file(url) {
            missing.push(info.title.clone());
            continue;
        }
        // Неудобное имя одного файла не должно срывать установку всего модпака
        let Ok(name) = safe_file_name(&info.file_name) else {
            missing.push(info.title.clone());
            continue;
        };
        let path = format!("{folder}/{name}");
        if !paths.insert(path.to_lowercase()) {
            continue;
        }
        index_files.push(json!({
            "path": path, "hashes": { "sha1": sha1 }, "downloads": cdn_urls(url), "fileSize": info.size,
        }));
    }
    let name = if manifest.name.trim().is_empty() { "Модпак CurseForge".to_string() } else { manifest.name.chars().take(80).collect() };
    let index = json!({
        "formatVersion": 1, "game": "minecraft", "versionId": manifest.version, "name": name,
        "files": index_files, "dependencies": deps,
    });
    let mut out = zip::ZipWriter::new(std::fs::File::create(dest)?);
    let opts = zip::write::FileOptions::default();
    out.start_file("modrinth.index.json", opts)?;
    out.write_all(&serde_json::to_vec(&index)?)?;
    let prefix = format!("{}/", manifest.overrides.trim_end_matches(['/', '\\']));
    let mut written = std::collections::HashSet::new();
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        // Архивы, собранные на Windows, иногда хранят пути с «\»
        let name = entry.name().replace('\\', "/");
        let Some(rel) = name.strip_prefix(&prefix).map(str::to_owned) else { continue };
        if rel.is_empty() || entry.is_dir() || name.ends_with('/') {
            continue;
        }
        // Не выходим за overrides/. Файл с опасным путём пропускаем, а не срываем установку.
        if mrpack::safe_relative(&rel).is_err() || rel.contains(':') {
            log::warn!("Модпак CurseForge: пропущен файл с недопустимым путём {rel}");
            continue;
        }
        if !written.insert(rel.to_lowercase()) {
            continue;
        }
        out.start_file(format!("overrides/{rel}"), opts)?;
        std::io::copy(&mut entry, &mut out)?;
    }
    out.finish()?;
    Ok(missing)
}

fn manifest_file_ids(src: &Path) -> Result<Vec<u64>> {
    let mut zip = zip::ZipArchive::new(std::fs::File::open(src)?)?;
    let mut buf = Vec::new();
    zip.by_name("manifest.json").context("Это не модпак CurseForge (нет manifest.json)")?.read_to_end(&mut buf)?;
    let manifest: Manifest = serde_json::from_slice(&buf).context("Неверный manifest.json")?;
    ensure!(manifest.files.len() <= 2000, "Слишком много файлов в модпаке");
    Ok(manifest.files.iter().filter(|f| f.required).map(|f| f.file).collect())
}

#[derive(Serialize)]
pub struct CfPackResult {
    instance: Instance,
    /// Моды, которые автор не разрешил раздавать: их нужно скачать с сайта CurseForge вручную
    missing: Vec<String>,
}

fn emit(app: &AppHandle, label: &str, done: u64, total: u64) {
    let _ = tauri::Emitter::emit(app, "modpack-progress", json!({ "label": label, "done": done, "total": total }));
}

/// Установить модпак CurseForge как новую сборку
#[command]
pub async fn cf_modpack_install(
    app: AppHandle,
    http: State<'_, HttpClient>,
    project_id: String,
    accent: Option<String>,
    memory_mb: Option<u32>,
) -> CmdResult<CfPackResult> {
    let progress = |label: &str, done: u64, total: u64| emit(&app, label, done, total);
    modpack(&http, &project_id, accent, memory_mb.unwrap_or(6144), &progress).await.map_err(err)
}

async fn modpack(http: &HttpClient, project_id: &str, accent: Option<String>, memory_mb: u32, progress: mrpack::PackProgress<'_>) -> Result<CfPackResult> {
    progress("Ищем модпак на CurseForge", 0, 1);
    let files = resolve(http, cf_id(project_id)?, None, None).await?;
    let pack = files.first().context("Пустой ответ сервера")?;
    ensure!(pack.kind == "modpack", "Это не модпак");
    let tmp = tempfile::tempdir()?;
    progress("Скачиваем модпак", 0, 1);
    let name = fetch(http, pack, tmp.path()).await?;
    let src = tmp.path().join(name);
    let ids = {
        let src = src.clone();
        tokio::task::spawn_blocking(move || manifest_file_ids(&src)).await??
    };
    progress("Ищем файлы модпака", 0, 1);
    let mut infos: Vec<CfFile> = Vec::new();
    for chunk in ids.chunks(200) {
        let reply = server(http, "/api/cf/files", json!({ "fileIds": chunk })).await?;
        infos.extend(serde_json::from_value::<Vec<CfFile>>(reply["files"].clone()).context("Сервер прислал неверный список файлов")?);
    }
    let dest = tmp.path().join("pack.mrpack");
    let mut missing = {
        let (src, dest) = (src.clone(), dest.clone());
        tokio::task::spawn_blocking(move || convert_pack(&src, &dest, &infos)).await??
    };
    let (instance, failed) = mrpack::install_mrpack_with(http, &dest, accent, memory_mb, progress, true).await?;
    missing.extend(failed);
    Ok(CfPackResult { instance, missing })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_urls_and_loaders() {
        assert_eq!(cf_id("cf:238222").unwrap(), 238222);
        for bad in ["238222", "cf:", "cf:0", "cf:-1", "mr:5"] {
            assert!(cf_id(bad).is_err(), "{bad}");
        }
        assert!(trusted_cf_file("https://edge.forgecdn.net/files/1/2/pack.zip"));
        assert!(trusted_cf_file("https://mediafilez.forgecdn.net/files/1/2/Mod.JAR"));
        assert!(!trusted_cf_file("https://edge.forgecdn.net/files/1/2/x.exe"));
        assert!(!trusted_cf_file("https://edge.forgecdn.net/files/1/../x.jar"));
        assert!(!trusted_cf_file("https://evil.example/files/1/2/x.jar"));
        assert_eq!(loader_dependency("forge-47.2.0"), Some(("forge", "47.2.0".into())));
        assert_eq!(loader_dependency("neoforge-20.4.80-beta"), Some(("neoforge", "20.4.80-beta".into())));
        assert_eq!(loader_dependency("fabric-0.15.7"), Some(("fabric-loader", "0.15.7".into())));
        assert_eq!(loader_dependency("liteloader-1"), None);
    }

    #[test]
    fn reads_ids_of_installed_mods() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for (name, entry, body) in [
            ("fabric-api-0.92.jar", "fabric.mod.json", r#"{"id":"fabric-api"}"#),
            ("jei.jar.disabled", "META-INF/mods.toml", "[[mods]]\nmodId=\"jei\"\n"),
        ] {
            let mut zip = zip::ZipWriter::new(std::fs::File::create(dir.path().join(name))?);
            zip.start_file(entry, zip::write::FileOptions::default())?;
            zip.write_all(body.as_bytes())?;
            zip.finish()?;
        }
        std::fs::write(dir.path().join("notes.txt"), "x")?;
        let mut ids = mod_ids(dir.path());
        ids.sort();
        assert_eq!(ids, vec![
            ("fabric-api-0.92.jar".to_string(), Some("fabric-api".to_string())),
            ("jei.jar.disabled".to_string(), Some("jei".to_string())),
        ]);
        Ok(())
    }

    #[test]
    fn curseforge_pack_becomes_mrpack() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("cf.zip");
        {
            let mut zip = zip::ZipWriter::new(std::fs::File::create(&src)?);
            let opts = zip::write::FileOptions::default();
            zip.start_file("manifest.json", opts)?;
            zip.write_all(serde_json::to_string(&json!({
                "minecraft": { "version": "1.20.1", "modLoaders": [{ "id": "forge-47.2.0", "primary": true }] },
                "manifestType": "minecraftModpack", "name": "Тест", "version": "1.0", "overrides": "overrides",
                "files": [
                    { "projectID": 1, "fileID": 10, "required": true },
                    { "projectID": 2, "fileID": 20, "required": true },
                    { "projectID": 3, "fileID": 30, "required": false },
                    { "projectID": 4, "fileID": 40, "required": true }
                ]
            }))?.as_bytes())?;
            zip.start_file("overrides/config/a.toml", opts)?;
            zip.write_all(b"a = 1")?;
            zip.start_file("other/ignored.txt", opts)?;
            zip.write_all(b"x")?;
            zip.finish()?;
        }
        assert_eq!(manifest_file_ids(&src)?, vec![10, 20, 40]);
        let file = |id: u64, kind: &str, url: Option<&str>| CfFile {
            mod_id: id, file_id: id * 10, title: format!("Mod {id}"), file_name: format!("m{id}.jar"), size: 5,
            sha1: Some("a".repeat(40)), url: url.map(str::to_owned), kind: kind.into(),
        };
        let infos = vec![
            file(1, "mod", Some("https://edge.forgecdn.net/files/1/2/m1.jar")),
            file(2, "mod", None),
            file(4, "resourcepack", Some("https://edge.forgecdn.net/files/1/2/m4.zip")),
        ];
        let dest = dir.path().join("out.mrpack");
        let missing = convert_pack(&src, &dest, &infos)?;
        assert_eq!(missing, vec!["Mod 2"]);
        let mut out = zip::ZipArchive::new(std::fs::File::open(&dest)?)?;
        let index: Value = serde_json::from_reader(out.by_name("modrinth.index.json")?)?;
        assert_eq!(index["dependencies"], json!({ "minecraft": "1.20.1", "forge": "47.2.0" }));
        assert_eq!(index["files"][0]["path"], "mods/m1.jar");
        assert_eq!(index["files"][1]["path"], "resourcepacks/m4.jar");
        assert_eq!(index["files"].as_array().unwrap().len(), 2);
        assert!(out.by_name("overrides/config/a.toml").is_ok());
        assert!(out.by_name("overrides/other/ignored.txt").is_err());
        assert_eq!(index["files"][0]["downloads"], json!([
            "https://mediafilez.forgecdn.net/files/1/2/m1.jar", "https://edge.forgecdn.net/files/1/2/m1.jar"
        ]));
        Ok(())
    }

    #[test]
    fn one_bad_file_does_not_abort_curseforge_pack() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("cf.zip");
        {
            let mut zip = zip::ZipWriter::new(std::fs::File::create(&src)?);
            let opts = zip::write::FileOptions::default();
            zip.start_file("manifest.json", opts)?;
            zip.write_all(serde_json::to_string(&json!({
                "minecraft": { "version": "1.20.1", "modLoaders": [{ "id": "neoforge-47.1.106", "primary": true }] },
                "name": "Тест", "version": "1.0",
                "files": [
                    { "projectID": 1, "fileID": 10 }, { "projectID": 2, "fileID": 20 }, { "projectID": 3, "fileID": 30 }
                ]
            }))?.as_bytes())?;
            zip.start_file("overrides\\config\\win.toml", opts)?;
            zip.write_all(b"w = 1")?;
            zip.start_file("overrides/config/a:b.toml", opts)?;
            zip.write_all(b"x")?;
            zip.finish()?;
        }
        let file = |id: u64, name: &str| CfFile {
            mod_id: id, file_id: id * 10, title: format!("Mod {id}"), file_name: name.into(), size: 5,
            sha1: Some("a".repeat(40)), url: Some(format!("https://mediafilez.forgecdn.net/files/1/{id}/m.jar")), kind: "mod".into(),
        };
        let infos = vec![file(1, "same.jar"), file(2, "SAME.jar"), file(3, "bad\u{7}.jar")];
        let dest = dir.path().join("out.mrpack");
        let missing = convert_pack(&src, &dest, &infos)?;
        assert_eq!(missing, vec!["Mod 3"]);
        let mut out = zip::ZipArchive::new(std::fs::File::open(&dest)?)?;
        let index: Value = serde_json::from_reader(out.by_name("modrinth.index.json")?)?;
        assert_eq!(index["files"].as_array().unwrap().len(), 1);
        assert_eq!(index["dependencies"]["neoforge"], "47.1.106");
        assert_eq!(index["files"][0]["downloads"][1], "https://edge.forgecdn.net/files/1/1/m.jar");
        assert!(out.by_name("overrides/config/win.toml").is_ok());
        assert_eq!(out.len(), 2);
        Ok(())
    }
}
