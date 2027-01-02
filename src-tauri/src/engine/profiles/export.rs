//! Экспорт сборки в .mrpack (формат Modrinth)
//!
//! Файлы, которые есть на Modrinth, попадают в индекс ссылками (модпак весит мало),
//! остальное — в overrides/. Миры и личные настройки не экспортируются.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::Deserialize;
use sha1::Digest as _;

use crate::engine::core::http::HttpClient;
use crate::engine::core::paths::{instance_game_dir, instance_path};
use crate::engine::game::{install, loaders};
use crate::engine::profiles::store::Instance;
use crate::engine::profiles::studio;

const API: &str = "https://api.modrinth.com/v2";

/// Папки с контентом, который ищем на Modrinth
const CONTENT_DIRS: &[&str] = &["mods", "resourcepacks", "shaderpacks"];
/// Что кладём в overrides целиком
pub(crate) const OVERRIDE_DIRS: &[&str] = &["config", "defaultconfigs", "kubejs"];
pub(crate) const EXTRA_DIRS: &[&str] = &["scripts", "global_packs", "datapacks", "patchouli_books"];

#[derive(Deserialize)]
struct VFile {
    url: String,
    hashes: HashMap<String, String>,
}

#[derive(Deserialize)]
struct Version {
    files: Vec<VFile>,
}

struct LocalFile {
    rel: String,
    path: PathBuf,
    sha1: String,
    sha512: String,
    size: u64,
}

fn hash_file(path: &Path) -> Result<(String, String, u64)> {
    let data = std::fs::read(path)?;
    let sha1 = hex::encode(sha1::Sha1::digest(&data));
    let sha512 = hex::encode(sha2::Sha512::digest(&data));
    Ok((sha1, sha512, data.len() as u64))
}

async fn loader_version(http: &HttpClient, inst: &Instance, loader: &str) -> Result<String> {
    if let Some(v) = &inst.loader_version {
        return Ok(v.clone());
    }
    match loaders::ForgeKind::parse(loader) {
        Some(kind) => loaders::latest_version(http, kind, &inst.game_version).await,
        None => install::latest_loader_version(http, loader, &inst.game_version).await,
    }
}

use tokio::sync::watch;
use std::time::Duration;

fn check(cancel: &watch::Sender<bool>) -> Result<()> {
    anyhow::ensure!(!*cancel.borrow(), "Экспорт отменён");
    Ok(())
}

async fn lookup(client: &reqwest::Client, url: &str, hashes: &[&str]) -> Result<HashMap<String, Version>> {
    for attempt in 0..3 {
        let response = client.post(url).timeout(Duration::from_secs(25))
            .json(&serde_json::json!({"hashes": hashes, "algorithm":"sha1"}))
            .send().await.and_then(reqwest::Response::error_for_status);
        let result = match response {
            Ok(r) => r.bytes().await,
            Err(e) => Err(e),
        };
        match result {
            Ok(bytes) => return serde_json::from_slice(&bytes).context("Modrinth вернул некорректный список версий"),
            Err(e) => {
                let retry = e.is_timeout() || e.is_connect() || e.is_body() || e.is_request() ||
                    e.status().is_some_and(|s| s.is_server_error() || matches!(s.as_u16(),408 | 429));
                if !retry || attempt == 2 {
                    let reason = if e.is_timeout() { "истекло время ожидания".into() }
                        else if let Some(s) = e.status() { format!("HTTP {}",s.as_u16()) }
                        else { "ошибка соединения".into() };
                    anyhow::bail!("Не удалось проверить файлы на Modrinth ({reason}). Повторите экспорт позже.");
                }
                tokio::time::sleep(Duration::from_millis(400 << attempt)).await;
            }
        }
    }
    unreachable!()
}

fn copy_checked(mut input: impl std::io::Read, mut output: impl Write, cancel: &watch::Sender<bool>) -> Result<()> {
    let mut buffer = vec![0; 65536];
    loop {
        check(cancel)?;
        let n = input.read(&mut buffer)?;
        if n == 0 { return Ok(()); }
        output.write_all(&buffer[..n])?;
    }
}

fn commit(tmp: tempfile::NamedTempFile, dest: &Path, cancel: &watch::Sender<bool>) -> Result<()> {
    tmp.as_file().sync_all()?;
    {
        let mut archive = zip::ZipArchive::new(tmp.reopen()?)?;
        let _: serde_json::Value = serde_json::from_reader(archive.by_name("modrinth.index.json")?)?;
        for i in 0..archive.len() {
            copy_checked(archive.by_index(i)?, std::io::sink(), cancel)?;
        }
    }
    check(cancel)?;
    tmp.persist(dest).context("Не удалось сохранить архив")?;
    Ok(())
}

pub async fn export_selected(
    http: &HttpClient, inst: &Instance, dest: &Path,
    progress: &(dyn Fn(&str,u64,u64)+Send+Sync),
    token: Option<&str>, excluded: std::collections::HashSet<String>,
    cancel: watch::Sender<bool>,
) -> Result<()> {
    let game_dir = instance_game_dir(&inst.id)?;
    progress("Считаем хеши файлов", 0, 1);

    // 1. Локальные файлы контента (только включённые)
    let gd = game_dir.clone();
    let skipped = excluded.clone();
    let flag = cancel.clone();
    let mut signal = cancel.subscribe();
    let files: Vec<LocalFile> = tokio::task::spawn_blocking(move || -> Result<Vec<LocalFile>> {
        let mut out = Vec::new();
        for dir in CONTENT_DIRS {
            super::studio_history::reject_link(&gd.join(dir))?;
            if !gd.join(dir).try_exists()? { continue; }
            for entry in std::fs::read_dir(gd.join(dir))? {
                check(&flag)?;
                let e = entry?;
                let name = e.file_name().to_string_lossy().to_string();
                // The launcher provides its own cosmetics mod for the target game version.
                // Never publish that runtime file or look up a file the author excluded.
                let rel = format!("{dir}/{name}");
                if skipped.contains(&rel) || (dir == &"mods" && name.eq_ignore_ascii_case(crate::engine::skins::cosmetics::MOD_FILE))
                    || !(name.ends_with(".jar") || name.ends_with(".zip")) || !e.path().is_file() {
                    continue;
                }
                super::studio_history::reject_link(&e.path())?;
                let (sha1, sha512, size) = hash_file(&e.path())?;
                out.push(LocalFile { rel, path: e.path(), sha1, sha512, size });
            }
        }
        Ok(out)
    })
    .await??;

    // 2. Какие из них есть на Modrinth
    progress("Ищем файлы на Modrinth", 0, 1);
    check(&cancel)?;
    let mut found = HashMap::new();
    let hashes: Vec<_> = files.iter().map(|f| f.sha1.as_str()).collect();
    let url = format!("{API}/version_files");
    for batch in hashes.chunks(100) {
        tokio::select! {
            _ = signal.changed() => anyhow::bail!("Экспорт отменён"),
            result = lookup(&http.client, &url, batch) => found.extend(result?),
        }
    }

    let mut cf = HashMap::new();
    if let Some(token) = token {
        use crate::engine::friends::pack::{LocalMod,curseforge_urls};
        let mods: Vec<_> = files.iter().filter(|f| f.rel.starts_with("mods/") && f.rel.ends_with(".jar") && !found.contains_key(&f.sha1))
            .map(|f| LocalMod{name:f.rel.clone(),path:f.path.clone(),sha1:f.sha1.clone(),sha512:f.sha512.clone(),size:f.size}).collect();
        for batch in mods.chunks(100) {
            let refs:Vec<_>=batch.iter().collect();
            if let Ok(urls)=curseforge_urls(http,token,&refs).await { cf.extend(urls); }
        }
    }
    let mut index_files = Vec::new();
    let mut overrides: Vec<(String, PathBuf)> = Vec::new();
    for f in &files {
        let url = found.get(&f.sha1).and_then(|v| {
            v.files
                .iter()
                .find(|vf| vf.hashes.get("sha1").map(|h| h.eq_ignore_ascii_case(&f.sha1)) == Some(true))
                .map(|vf| vf.url.clone())
        });
        match url.or_else(||cf.get(&f.sha1).cloned()) {
            Some(url) => index_files.push(serde_json::json!({
                "path": f.rel,
                "hashes": { "sha1": f.sha1, "sha512": f.sha512 },
                "env": { "client": "required", "server": if f.rel.starts_with("mods/") { "required" } else { "unsupported" } },
                "downloads": [url],
                "fileSize": f.size,
            })),
            None => overrides.push((format!("overrides/{}", f.rel), f.path.clone())),
        }
    }

    // 3. Зависимости
    let mut deps = serde_json::Map::new();
    deps.insert("minecraft".into(), inst.game_version.clone().into());
    if let Some(loader) = inst.loader.as_deref() {
        let key = match loader {
            "fabric" => "fabric-loader",
            "quilt" => "quilt-loader",
            other => other,
        };
        deps.insert(key.into(), tokio::select! {
            _ = signal.changed() => anyhow::bail!("Экспорт отменён"),
            version = loader_version(http, inst, loader) => version.context("Не удалось определить версию загрузчика")?.into(),
        });
    }

    // Проект Modpack Studio: версия и описание — из него
    let project = studio::read(&instance_path(&inst.id)?).ok().flatten();
    let version_id = project.as_ref().map_or("1.0.0", |p| p.version.as_str());
    let summary = project
        .as_ref()
        .and_then(|p| p.description.lines().next())
        .map_or("Собрано в Hytpotchi".to_string(), |line| line.chars().take(256).collect());

    // Настройки игры проекта — только заданные автором строки, без личных настроек
    let options = project.as_ref().and_then(|p| p.game.as_ref()).map(|g| studio::apply_options("", g));

    let index = serde_json::json!({
        "formatVersion": 1,
        "game": "minecraft",
        "versionId": version_id,
        "name": inst.name,
        "summary": summary,
        "files": index_files,
        "dependencies": deps,
    });

    // 4. Архив
    progress("Упаковываем", 0, 1);
    let dest = dest.to_path_buf();
    tokio::task::spawn_blocking(move || -> Result<()> {
        check(&cancel)?;
        let mut tmp = tempfile::NamedTempFile::new_in(dest.parent().context("Нет папки назначения")?)?;
        let temp_path = tmp.path().to_owned();
        let mut zip = zip::ZipWriter::new(tmp.as_file_mut());
        let opts = zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("modrinth.index.json", opts)?;
        zip.write_all(serde_json::to_string_pretty(&index)?.as_bytes())?;

        if let Some(options) = options.filter(|_| !excluded.contains("options.txt")) {
            zip.start_file("overrides/options.txt", opts)?;
            zip.write_all(options.as_bytes())?;
        }

        for (name, path) in overrides {
            zip.start_file(name, opts)?;
            copy_checked(std::fs::File::open(path)?, &mut zip, &cancel)?;
        }
        for dir in OVERRIDE_DIRS.iter().chain(EXTRA_DIRS) {
            let root = game_dir.join(dir);
            super::studio_history::reject_link(&root)?;
            if !root.is_dir() {
                continue;
            }
            for entry in walkdir::WalkDir::new(&root).follow_root_links(false) {
                check(&cancel)?;
                let e=entry?;
                if e.path() == temp_path || e.path() == dest { continue; }
                super::studio_history::reject_link(e.path())?;
                if !e.file_type().is_file() || e.path().starts_with(game_dir.join("config/hytpotchi/backups")) { continue; }
                let rel = e.path().strip_prefix(&game_dir).context("путь")?.to_string_lossy().replace('\\', "/");
                if excluded.contains(&rel) {continue;}
                zip.start_file(format!("overrides/{rel}"), opts)?;
                copy_checked(std::fs::File::open(e.path())?, &mut zip, &cancel)?;
            }
        }
        zip.finish()?;
        drop(zip);
        commit(tmp, &dest, &cancel)?;
        Ok(())
    })
    .await??;

    progress("Готово", 1, 1);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_export() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let dest = dir.path().join("test.mrpack");
        std::fs::write(&dest, "previous")?;
        let flag = watch::channel(false).0;
        assert!(commit(tempfile::NamedTempFile::new_in(dir.path())?, &dest, &flag).is_err());
        for cancel in [true, false] {
            let mut tmp = tempfile::NamedTempFile::new_in(dir.path())?;
            {
                let mut zip = zip::ZipWriter::new(tmp.as_file_mut());
                zip.start_file("modrinth.index.json", zip::write::FileOptions::default())?;
                zip.write_all(b"{}")?;
                zip.finish()?;
            }
            flag.send_replace(cancel);
            assert_eq!(commit(tmp, &dest, &flag).is_err(), cancel);
            assert_eq!(dir.path().read_dir()?.count(), 1);
            if cancel { assert_eq!(std::fs::read(&dest)?, b"previous"); }
        }
        assert_eq!(zip::ZipArchive::new(std::fs::File::open(dest)?)?.len(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn bounded_lookup() -> Result<()> {
        use tokio::io::{AsyncReadExt,AsyncWriteExt};
        for statuses in [vec![503,200],vec![403],vec![429,429,429]] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            let url = format!("http://{}",listener.local_addr()?);
            let ok = statuses.last()==Some(&200);
            let server = tokio::spawn(async move {
                for code in statuses {
                    let (mut socket,_) = listener.accept().await.unwrap();
                    socket.read(&mut [0;4096]).await.unwrap();
                    socket.write_all(format!("HTTP/1.1 {code} Test\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}").as_bytes()).await.unwrap();
                }
                listener
            });
            let client = reqwest::Client::builder().no_proxy().build()?;
            let result = tokio::time::timeout(Duration::from_secs(5),lookup(&client,&url,&["hash"])).await?;
            assert_eq!(result.is_ok(),ok);
            let _listener = tokio::time::timeout(Duration::from_secs(1),server).await??;
        }
        Ok(())
    }
}
