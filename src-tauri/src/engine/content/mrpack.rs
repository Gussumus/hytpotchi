//! Модпаки Modrinth (.mrpack): создать сборку, скачать моды, распаковать overrides

use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use anyhow::{Context, Result, bail};
use futures::StreamExt;
use serde::{Deserialize, Serialize};

use crate::engine::core::http::{HttpClient, VerifiedDownload};
use crate::engine::core::paths::{cache_dir, instance_game_dir};
use crate::engine::profiles::store::{self, Instance};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Index {
    name: String,
    #[serde(default)]
    files: Vec<PackFile>,
    dependencies: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackFile {
    path: String,
    hashes: HashMap<String, String>,
    #[serde(default)]
    env: Option<HashMap<String, String>>,
    downloads: Vec<String>,
    #[serde(default)]
    file_size: Option<u64>,
}

/// Относительный путь из архива без выхода за пределы папки
pub(crate) fn safe_relative(path: &str) -> Result<PathBuf> {
    let p = Path::new(path);
    if p.components().all(|c| matches!(c, Component::Normal(_))) && !path.is_empty() {
        Ok(p.to_path_buf())
    } else {
        bail!("Опасный путь в модпаке: {path}")
    }
}

/// Сколько файлов модпака качать одновременно
const PACK_CONCURRENCY: usize = 16;

/// Прогресс установки модпака: (подпись, сделано, всего)
pub type PackProgress<'a> = &'a (dyn Fn(&str, u64, u64) + Send + Sync);

/// Сколько весят моды модпака (только те, что нужны игроку)
fn pack_size(index: &Index) -> u64 {
    index
        .files
        .iter()
        .filter(|f| f.env.as_ref().and_then(|e| e.get("client")).map(String::as_str) != Some("unsupported"))
        .fold(0u64, |sum, f| sum.saturating_add(f.file_size.unwrap_or(0)))
}

/// Установить .mrpack как новую сборку
pub async fn install_mrpack(
    http: &HttpClient,
    file: &Path,
    accent: Option<String>,
    memory_mb: u32,
    progress: PackProgress<'_>,
) -> Result<Instance> {
    Ok(install_mrpack_with(http, file, accent, memory_mb, progress, false).await?.0)
}

/// Как [`install_mrpack`], но с `skip_failed` файл, который не скачался или не прошёл
/// проверку хеша, не срывает установку: он попадает во второй элемент ответа.
/// Нужно для модпаков CurseForge, где отдельные файлы бывают недоступны на CDN.
pub async fn install_mrpack_with(
    http: &HttpClient,
    file: &Path,
    accent: Option<String>,
    memory_mb: u32,
    progress: PackProgress<'_>,
    skip_failed: bool,
) -> Result<(Instance, Vec<String>)> {
    let pause=crate::commands::studio_tools::Pause::start("mrpack")?;
    progress("Читаем модпак", 0, 1);
    let path = file.to_path_buf();
    let (index, unpacked): (Index, u64) = tokio::task::spawn_blocking(move || -> Result<(Index, u64)> {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(&path)?)?;
        let mut buf = Vec::new();
        zip.by_name("modrinth.index.json")
            .context("Это не модпак Modrinth (нет modrinth.index.json)")?
            .read_to_end(&mut buf)?;
        let mut unpacked = 0u64;
        for i in 0..zip.len() {
            let entry = zip.by_index_raw(i)?;
            if entry.name().starts_with("overrides/") || entry.name().starts_with("client-overrides/") {
                unpacked = unpacked.saturating_add(entry.size());
            }
        }
        Ok((serde_json::from_slice(&buf)?, unpacked))
    })
    .await??;
    crate::engine::core::diskgate::check(pack_size(&index).saturating_add(unpacked))?;

    let game_version = index
        .dependencies
        .get("minecraft")
        .context("В модпаке не указана версия Minecraft")?
        .clone();
    let (loader, loader_version) = [
        ("fabric-loader", "fabric"),
        ("quilt-loader", "quilt"),
        ("forge", "forge"),
        ("neoforge", "neoforge"),
    ]
    .iter()
    .find_map(|(key, name)| index.dependencies.get(*key).map(|v| (Some(name.to_string()), Some(v.clone()))))
    .unwrap_or((None, None));

    let mut instance = store::create(&index.name, &game_version, loader, memory_mb, accent)?;
    instance.loader_version = loader_version;
    store::save(&instance)?;
    let game_dir = instance_game_dir(&instance.id)?;

    let mut failed: Vec<String> = Vec::new();
    let result: Result<()> = async {
        // Файлы модпака
        let mut jobs: Vec<(Vec<String>, PathBuf, VerifiedDownload)> = Vec::new();
        for f in &index.files {
            let client_env = f.env.as_ref().and_then(|e| e.get("client")).map(String::as_str);
            if client_env == Some("unsupported") {
                continue;
            }
            if f.downloads.is_empty() {
                bail!("У файла {} нет ссылки", f.path);
            }
            let mut expected = VerifiedDownload::new().size_opt(f.file_size);
            if let Some(sha1) = f.hashes.get("sha1") {
                expected = expected.with_sha1(sha1);
            }
            if let Some(sha512) = f.hashes.get("sha512") {
                expected = expected.with_sha512(sha512);
            }
            // В .mrpack у файла может быть несколько ссылок — все идут в запас
            jobs.push((f.downloads.clone(), game_dir.join(safe_relative(&f.path)?), expected));
        }
        let total = jobs.len() as u64;
        progress("Скачиваем моды", 0, total);
        let span = crate::engine::core::pace::Span::start("моды модпака");
        let mut done = 0u64;
        let mut stream = futures::stream::iter(jobs.into_iter().map(|(urls, dest, expected)| {
            let http = http.clone();
            let gate=&pause;
            async move {
                gate.ready().await;
                let result = http.download_any(&urls, &dest, expected).await;
                (dest, result)
            }
        }))
        .buffer_unordered(PACK_CONCURRENCY);
        while let Some((dest, r)) = stream.next().await {
            if let Err(e) = r {
                if !skip_failed {
                    return Err(e);
                }
                let name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                log::warn!("Модпак: файл {name} пропущен: {e:#}");
                let _ = std::fs::remove_file(&dest);
                failed.push(format!("{name} (не скачался: {e})"));
            }
            done += 1;
            progress("Скачиваем моды", done, total);
        }
        span.finish(total);

        // overrides и client-overrides
        progress("Распаковываем настройки", 0, 1);
        let path = file.to_path_buf();
        let target = game_dir.clone();
        tokio::task::spawn_blocking(move || -> Result<()> {
            let mut zip = zip::ZipArchive::new(std::fs::File::open(&path)?)?;
            for prefix in ["overrides/", "client-overrides/"] {
                for i in 0..zip.len() {
                    let mut entry = zip.by_index(i)?;
                    let Some(rel) = entry.name().strip_prefix(prefix).map(str::to_string) else {
                        continue;
                    };
                    if rel.is_empty() || entry.is_dir() {
                        continue;
                    }
                    let out = target.join(safe_relative(&rel)?);
                    if let Some(parent) = out.parent() {
                        std::fs::create_dir_all(parent)?;
                    }
                    std::io::copy(&mut entry, &mut std::fs::File::create(&out)?)?;
                }
            }
            Ok(())
        })
        .await??;
        Ok(())
    }
    .await;

    if let Err(e) = result {
        let _ = store::remove(&instance.id);
        return Err(e);
    }
    instance = store::get(&instance.id)?;
    progress("Готово", 1, 1);
    Ok((instance, failed))
}

/// Скачать последнюю версию модпака с Modrinth
#[derive(Deserialize)]
struct MrVersion {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    version_number: String,
    #[serde(default)]
    game_versions: Vec<String>,
    #[serde(default)]
    loaders: Vec<String>,
    #[serde(default)]
    version_type: String,
    #[serde(default)]
    date_published: String,
    files: Vec<VFile>,
}
#[derive(Deserialize)]
struct VFile {
    url: String,
    filename: String,
    primary: bool,
    size: u64,
    hashes: HashMap<String, String>,
}

impl MrVersion {
    fn mrpack(&self) -> Option<&VFile> {
        self.files
            .iter()
            .find(|f| f.primary && f.filename.ends_with(".mrpack"))
            .or_else(|| self.files.iter().find(|f| f.filename.ends_with(".mrpack")))
    }
}

const API: &str = "https://api.modrinth.com/v2";

/// Версия модпака для выбора: под какие версии игры и загрузчик
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackVersion {
    pub id: String,
    pub name: String,
    pub number: String,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,
    pub version_type: String,
    pub date: String,
}

/// Все версии модпака с файлом .mrpack, новые первыми (так их отдаёт Modrinth)
pub async fn pack_versions(http: &HttpClient, project_id: &str) -> Result<Vec<PackVersion>> {
    let id = urlencoding::encode(project_id);
    let versions: Vec<MrVersion> = http.get_json(&format!("{API}/project/{id}/version")).await?;
    Ok(versions
        .into_iter()
        .filter(|v| v.mrpack().is_some())
        .map(|v| PackVersion {
            id: v.id,
            name: v.name,
            number: v.version_number,
            game_versions: v.game_versions,
            loaders: v.loaders,
            version_type: v.version_type,
            date: v.date_published,
        })
        .collect())
}

/// Карточка модпака для «Рекомендуем» (ROADMAP 12)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackInfo {
    pub project_id: String,
    pub title: String,
    pub description: String,
    pub icon: String,
}

/// Какие из модпаков есть на Modrinth сейчас (по id или slug) — одним запросом. Удалённые и не-модпаки
/// в ответ не попадают
pub async fn pack_infos(http: &HttpClient, ids: &[String]) -> Result<Vec<PackInfo>> {
    #[derive(Deserialize)]
    struct Project {
        id: String,
        title: String,
        #[serde(default)]
        description: String,
        icon_url: Option<String>,
        project_type: String,
    }

    let ids: Vec<&String> = ids
        .iter()
        .filter(|id| !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        .take(12)
        .collect();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let list = serde_json::to_string(&ids)?;
    let found: Vec<Project> = http.get_json(&format!("{API}/projects?ids={}", urlencoding::encode(&list))).await?;
    Ok(found
        .into_iter()
        .filter(|p| p.project_type == "modpack")
        .map(|p| PackInfo { project_id: p.id, title: p.title, description: p.description, icon: p.icon_url.unwrap_or_default() })
        .collect())
}

/// Скачать .mrpack: выбранную версию модпака или самую новую
pub async fn download_from_modrinth(http: &HttpClient, project_id: &str, version_id: Option<&str>) -> Result<(PathBuf, String)> {
    #[derive(Deserialize)]
    struct Project {
        title: String,
    }

    let id = urlencoding::encode(project_id);
    let project: Project = http.get_json(&format!("{API}/project/{id}")).await?;
    let versions: Vec<MrVersion> = match version_id {
        Some(v) => vec![http.get_json(&format!("{API}/version/{}", urlencoding::encode(v))).await?],
        None => http.get_json(&format!("{API}/project/{id}/version")).await?,
    };
    let file = versions.iter().find_map(|v| v.mrpack()).context("У модпака нет файла .mrpack")?;
    crate::engine::core::diskgate::check(file.size)?;

    let dest = cache_dir()?.join("modpacks").join(format!("{}.mrpack", uuid::Uuid::new_v4()));
    let mut expected = VerifiedDownload::new().with_size(file.size);
    if let Some(sha1) = file.hashes.get("sha1") {
        expected = expected.with_sha1(sha1);
    }
    if let Some(sha512) = file.hashes.get("sha512") {
        expected = expected.with_sha512(sha512);
    }
    http.download_verified(&file.url, &dest, expected).await?;
    Ok((dest, project.title))
}
