//! Опись сборки: версия игры, загрузчик и список файлов со ссылками — без самих файлов.
//! Из неё делаются «Поделиться сборкой» по коду (ROADMAP 14) и «Мои сборки» в аккаунте (ROADMAP 17).
//!
//! Опись по коду приходит от незнакомца, поэтому [`check`] пускает только ссылки на Modrinth и CurseForge
//! и простые имена файлов. Аргументы Java в опись не входят никогда: ими можно запустить чужую программу.
//! Свои .jar и файлы вне каталогов в опись не попадают — только их имена (`missing`).

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use futures::StreamExt;
use serde::{Deserialize, Serialize};

use super::store::{self, Instance};
use crate::engine::core::http::{HttpClient, VerifiedDownload};
use crate::engine::core::paths::{instance_mods_dir, instance_resourcepacks_dir, instance_shaderpacks_dir};
use crate::engine::friends::files::hashes;
use crate::engine::friends::pack::{LocalMod, curseforge_urls, modrinth_urls, trusted_cf_url, trusted_url};

/// Те же пределы — на сервере (server/skins/src/packs.ts)
pub const MAX_FILES: usize = 600;
const MAX_FILE_BYTES: u64 = 1 << 30;
pub const KINDS: [&str; 3] = ["mod", "resourcepack", "shader"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShareFile {
    /// mod | resourcepack | shader
    pub kind: String,
    pub name: String,
    pub sha1: String,
    pub size: u64,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub name: String,
    pub mc: String,
    #[serde(default)]
    pub loader: Option<String>,
    /// None — сборку ещё не запускали, подойдёт рекомендуемая
    #[serde(default)]
    pub loader_version: Option<String>,
    #[serde(default)]
    pub accent: Option<String>,
    pub files: Vec<ShareFile>,
    /// Имена файлов, которых нет ни на Modrinth, ни на CurseForge
    #[serde(default)]
    pub missing: Vec<String>,
}

pub fn dir_of(id: &str, kind: &str) -> Result<PathBuf> {
    match kind {
        "mod" => instance_mods_dir(id),
        "resourcepack" => instance_resourcepacks_dir(id),
        "shader" => instance_shaderpacks_dir(id),
        _ => bail!("Неизвестный вид файла"),
    }
}

pub fn ext_of(kind: &str) -> &'static str {
    if kind == "mod" { ".jar" } else { ".zip" }
}

/// Включённые файлы сборки: вид, имя, путь. Мод косметики лаунчер ставит сам
fn local_files(id: &str) -> Vec<(&'static str, String, PathBuf)> {
    let mut out = Vec::new();
    for kind in KINDS {
        let Ok(dir) = dir_of(id, kind) else { continue };
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.ends_with(ext_of(kind)) && name != crate::engine::skins::cosmetics::MOD_FILE && e.path().is_file() {
                out.push((kind, name, e.path()));
            }
        }
    }
    out.sort();
    out
}

/// Подпись сборки: изменилась — опись в аккаунте пора обновить. Файлы не читаем, поэтому быстро
pub fn signature(inst: &Instance) -> String {
    let files: Vec<String> = local_files(&inst.id)
        .into_iter()
        .map(|(kind, name, path)| {
            let meta = path.metadata().ok();
            let at = meta
                .as_ref()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            format!("{kind}:{name}:{}:{at}", meta.map_or(0, |m| m.len()))
        })
        .collect();
    let text = serde_json::json!([inst.name, inst.game_version, inst.loader, inst.loader_version, inst.accent, files]).to_string();
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// Откуда сборка взялась: код и опись, по которой её ставили. По ним видно, какие файлы — от автора
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Origin {
    pub code: String,
    pub from: String,
    /// Какую версию кода поставили; 0 — скачалось не всё, предложим доставить
    #[serde(default)]
    pub rev: u32,
    pub pack: Manifest,
}

fn origin_path(id: &str) -> Result<PathBuf> {
    Ok(crate::engine::core::paths::instance_path(id)?.join("share-origin.json"))
}

pub fn load_origin(id: &str) -> Option<Origin> {
    serde_json::from_slice(&std::fs::read(origin_path(id).ok()?).ok()?).ok()
}

pub fn save_origin(id: &str, origin: &Origin) -> Result<()> {
    let path = origin_path(id)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(origin)?)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

/// Собрать опись. С `token` моды ищутся ещё и на CurseForge (через сервер Hytpotchi)
pub async fn build(http: &HttpClient, inst: &Instance, token: Option<&str>) -> Result<Manifest> {
    let count_id = inst.id.clone();
    if tokio::task::spawn_blocking(move || local_files(&count_id).len()).await? > MAX_FILES {
        bail!("В сборке больше {MAX_FILES} файлов — столько в опись не помещается");
    }
    let id = inst.id.clone();
    let local: Vec<(&'static str, LocalMod)> = tokio::task::spawn_blocking(move || -> Result<_> {
        local_files(&id)
            .into_iter()
            .map(|(kind, name, path)| {
                let (sha1, sha512, size) = hashes(&path)?;
                Ok((kind, LocalMod { name, path, sha1, sha512, size }))
            })
            .collect()
    })
    .await??;

    let mut urls = modrinth_urls(http, &local.iter().map(|(_, m)| m.sha1.as_str()).collect::<Vec<_>>()).await?;
    if let Some(token) = token {
        let rest: Vec<&LocalMod> =
            local.iter().filter(|(kind, m)| *kind == "mod" && !urls.contains_key(&m.sha1)).map(|(_, m)| m).collect();
        match curseforge_urls(http, token, &rest).await {
            Ok(found) => urls.extend(found),
            // Без CurseForge опись была бы неполной молча — лучше попросить повторить
            Err(e) => return Err(e.context("Не удалось проверить моды на CurseForge, попробуйте ещё раз")),
        }
    }
    let (files, missing) = split(local, &urls);
    let manifest = Manifest {
        name: inst.name.clone(),
        mc: inst.game_version.clone(),
        loader: inst.loader.clone(),
        loader_version: inst.loader_version.clone(),
        accent: inst.accent.clone(),
        files,
        missing,
    };
    check(&manifest)?;
    Ok(manifest)
}

fn split(local: Vec<(&'static str, LocalMod)>, urls: &HashMap<String, String>) -> (Vec<ShareFile>, Vec<String>) {
    let mut files = Vec::new();
    let mut missing = Vec::new();
    for (kind, m) in local {
        let file = ShareFile {
            kind: kind.into(),
            url: urls.get(&m.sha1).cloned().unwrap_or_default(),
            name: m.name,
            sha1: m.sha1,
            size: m.size,
        };
        if check_file(&file).is_ok() { files.push(file) } else { missing.push(file.name.chars().take(200).collect()) }
    }
    (files, missing)
}

fn check_file(f: &ShareFile) -> Result<()> {
    if !KINDS.contains(&f.kind.as_str()) {
        bail!("В описи неизвестный вид файла");
    }
    let name_ok = f.name.len() <= 200
        && f.name.len() > 4
        && f.name.ends_with(ext_of(&f.kind))
        && !f.name.starts_with(['.', ' '])
        && !f.name.chars().any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c));
    if !name_ok {
        bail!("В описи подозрительное имя файла: {}", f.name.chars().take(80).collect::<String>());
    }
    if f.sha1.len() != 40 || !f.sha1.bytes().all(|b| b.is_ascii_hexdigit()) || f.size > MAX_FILE_BYTES {
        bail!("В описи испорчены данные файла {}", f.name);
    }
    let url_ok = f.url.len() <= 600 && (trusted_url(&f.url) || (f.kind == "mod" && trusted_cf_url(&f.url)));
    if !url_ok {
        bail!("Ссылка в описи ведёт не на Modrinth и не на CurseForge: {}", f.name);
    }
    Ok(())
}

/// Проверить опись целиком до того, как что-то создавать
pub fn check(m: &Manifest) -> Result<()> {
    let mc_ok = m.mc.len() <= 40
        && m.mc.starts_with(|c: char| c.is_ascii_alphanumeric())
        && !m.mc.contains("..")
        && !m.mc.ends_with(['.', ' '])
        && m.mc.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b' '));
    if !mc_ok {
        bail!("В описи неверная версия игры");
    }
    if m.loader.as_deref().is_some_and(|l| !matches!(l, "fabric" | "quilt" | "forge" | "neoforge")) {
        bail!("В описи неизвестный загрузчик");
    }
    if m.loader_version.as_deref().is_some_and(|v| !crate::engine::game::loaders::valid_loader_version(v)) {
        bail!("В описи неверная версия загрузчика");
    }
    if m.files.len() > MAX_FILES || m.missing.len() > MAX_FILES {
        bail!("В описи слишком много файлов");
    }
    let mut seen = HashSet::new();
    for f in &m.files {
        check_file(f)?;
        if !seen.insert((f.kind.as_str(), f.name.to_lowercase())) {
            bail!("В описи два файла с именем {}", f.name);
        }
    }
    Ok(())
}

fn clean_name(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(48).collect();
    if name.trim().is_empty() { "Сборка по коду".into() } else { name.trim().into() }
}

/// Поставить сборку по описи — всегда новой, свои сборки игрока не трогаем.
/// Возвращает сборку и файлы, которые не скачались (имя, почему).
pub async fn install(
    http: &HttpClient,
    m: &Manifest,
    cloud_id: Option<String>,
    progress: &(dyn Fn(&str, u64, u64) + Send + Sync),
) -> Result<(Instance, Vec<String>)> {
    check(m)?;
    let label = "Скачиваем файлы сборки";
    let total = m.files.len() as u64;
    progress(label, 0, total.max(1));
    let accent = m
        .accent
        .clone()
        .filter(|a| a.len() == 7 && a.starts_with('#') && a[1..].bytes().all(|b| b.is_ascii_hexdigit()));
    let mut inst = store::create(&clean_name(&m.name), &m.mc, m.loader.clone(), 4096, accent)?;
    inst.cloud_id = cloud_id;
    if let (Some(v), true) = (&m.loader_version, inst.loader.is_some()) {
        store::choose_loader_version(&mut inst, v)?;
    }
    store::save(&inst)?;

    let mut jobs = Vec::new();
    for f in &m.files {
        let dir = dir_of(&inst.id, &f.kind)?;
        std::fs::create_dir_all(&dir)?;
        jobs.push((f.name.clone(), f.url.clone(), dir.join(&f.name), VerifiedDownload::new().with_sha1(f.sha1.to_lowercase()).size_opt(Some(f.size))));
    }
    let mut stream = futures::stream::iter(jobs.into_iter().map(|(name, url, dest, expected)| async move {
        (name, http.download_verified(&url, &dest, expected).await)
    }))
    .buffer_unordered(8);
    let mut failed = Vec::new();
    let mut done = 0;
    let mut last = None;
    while let Some((name, result)) = stream.next().await {
        if let Err(e) = result {
            log::warn!("Файл сборки {name} не скачан: {e:#}");
            failed.push(name);
            last = Some(e);
        }
        done += 1;
        progress(label, done, total);
    }
    drop(stream);
    if let Some(e) = last.filter(|_| failed.len() == m.files.len()) {
        // Не скачалось ничего — пустую сборку не оставляем
        let _ = store::remove(&inst.id);
        return Err(e).context("Не удалось скачать файлы сборки, проверьте интернет");
    }
    failed.sort();
    Ok((inst, failed))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(kind: &str, name: &str, url: &str) -> ShareFile {
        ShareFile { kind: kind.into(), name: name.into(), sha1: "a".repeat(40), size: 5, url: url.into() }
    }
    fn manifest(files: Vec<ShareFile>) -> Manifest {
        Manifest {
            name: "P".into(),
            mc: "1.20.1".into(),
            loader: Some("fabric".into()),
            loader_version: Some("0.16.9".into()),
            accent: None,
            files,
            missing: vec![],
        }
    }
    const MR: &str = "https://cdn.modrinth.com/data/x/a.jar";
    const CF: &str = "https://edge.forgecdn.net/files/1/2/a.jar";

    #[test]
    fn good_manifest_passes() {
        let m = manifest(vec![
            file("mod", "sodium.jar", MR),
            file("mod", "jei.jar", CF),
            file("resourcepack", "Faithful 32x.zip", "https://cdn.modrinth.com/data/x/f.zip"),
        ]);
        check(&m).unwrap();
        let back: Manifest = serde_json::from_value(serde_json::to_value(&m).unwrap()).unwrap();
        assert_eq!(back, m);
    }

    #[test]
    fn hostile_manifests_are_rejected() {
        for f in [
            file("mod", "../evil.jar", MR),
            file("mod", "a\\b.jar", MR),
            file("mod", "c:evil.jar", MR),
            file("mod", "run.exe", MR),
            file("config", "a.jar", MR),
            file("mod", "a.jar", "https://evil.example/a.jar"),
            file("mod", "a.jar", "https://cdn.modrinth.com.evil.example/a.jar"),
            file("mod", "a.jar", ""),
            file("resourcepack", "a.zip", CF),
            ShareFile { sha1: "zz".into(), ..file("mod", "a.jar", MR) },
            ShareFile { size: u64::MAX, ..file("mod", "a.jar", MR) },
        ] {
            assert!(check(&manifest(vec![f.clone()])).is_err(), "{f:?}");
        }
        assert!(check(&manifest(vec![file("mod", "a.jar", MR), file("mod", "A.jar", MR)])).is_err(), "одинаковые имена");
        assert!(check(&manifest((0..=MAX_FILES).map(|i| file("mod", &format!("m{i}.jar"), MR)).collect())).is_err());
        for mc in ["", "..", "../1.20", "1.20/..", "1.20.", "a\\b", ".hidden"] {
            assert!(check(&Manifest { mc: mc.into(), ..manifest(vec![]) }).is_err(), "{mc}");
        }
        assert!(check(&Manifest { loader: Some("evil".into()), ..manifest(vec![]) }).is_err());
        assert!(check(&Manifest { loader_version: Some("../1".into()), ..manifest(vec![]) }).is_err());
    }

    #[test]
    fn jvm_args_never_travel() {
        let mut raw = serde_json::to_value(manifest(vec![])).unwrap();
        raw["jvmArgs"] = "-javaagent:evil.jar".into();
        let m: Manifest = serde_json::from_value(raw).unwrap();
        assert!(!serde_json::to_string(&m).unwrap().contains("javaagent"));
    }

    #[test]
    fn files_without_links_are_named() {
        let local = |name: &str, sha: char| LocalMod {
            name: name.into(),
            path: name.into(),
            sha1: sha.to_string().repeat(40),
            sha512: String::new(),
            size: 1,
        };
        let urls = HashMap::from([("a".repeat(40), MR.to_string())]);
        let (files, missing) = split(vec![("mod", local("a.jar", 'a')), ("mod", local("own.jar", 'b'))], &urls);
        assert_eq!(files.len(), 1);
        assert_eq!(missing, ["own.jar"]);
        assert_eq!(clean_name(" \n "), "Сборка по коду");
    }

    /// Настоящая сеть: собрать опись и поставить по ней вторую сборку.
    /// cargo test --lib share_round_trip -- --ignored
    #[tokio::test]
    #[ignore]
    async fn share_round_trip() {
        let home = tempfile::tempdir().unwrap();
        // SAFETY: тест запускается один
        unsafe { std::env::set_var("HYTPOTCHI_HOME", home.path()) };
        let http = HttpClient::new().unwrap();
        let inst = store::create("Обмен", "1.20.1", Some("fabric".into()), 2048, None).unwrap();
        let mods = instance_mods_dir(&inst.id).unwrap();
        std::fs::create_dir_all(&mods).unwrap();
        let versions: serde_json::Value = http
            .client
            .get("https://api.modrinth.com/v2/project/lithium/version?game_versions=%5B%221.20.1%22%5D&loaders=%5B%22fabric%22%5D")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let f = &versions[0]["files"][0];
        http.download_verified(f["url"].as_str().unwrap(), &mods.join(f["filename"].as_str().unwrap()), VerifiedDownload::new())
            .await
            .unwrap();
        std::fs::write(mods.join("own.jar"), b"my own mod").unwrap();
        let m = build(&http, &inst, None).await.unwrap();
        assert_eq!((m.files.len(), m.missing.as_slice()), (1, ["own.jar".to_string()].as_slice()));
        let (copy, failed) = install(&http, &m, Some(inst.id.clone()), &|_, _, _| {}).await.unwrap();
        assert!(failed.is_empty() && copy.id != inst.id);
        let copied = instance_mods_dir(&copy.id).unwrap().join(&m.files[0].name);
        assert_eq!(hashes(&copied).unwrap().0, m.files[0].sha1);
    }
}
