//! «Починить сборку» (ROADMAP 35): проверить файлы игры, Java, моды и настройки, показать
//! найденное простыми словами и исправить отмеченное игроком.
//! Файлы игры и Java чинятся скачиванием заново. Моды и настройки никогда не удаляются —
//! уезжают в `<сборка>/repair-backup/<время>/`, откуда их можно вернуть руками.

use std::collections::{BTreeMap, HashMap, HashSet};
mod diagnostics;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{State, command};

use super::content::{
    compatible_versions, err, install_project, load_index, loaders_for, pick_best, save_index,
};
use crate::engine::core::http::{HttpClient, file_sha1};
use crate::engine::core::paths::{
    instance_game_dir, instance_mods_dir, instance_path, java_runtime_path, libraries_dir, version_jar_path,
};
use crate::engine::game::GameWatcher;
use crate::engine::game::install::ensure_version_files;
use crate::engine::game::java::{ensure_java, managed_runtime, normalize_major, validate_executable};
use crate::engine::game::manifest::{VersionManifest, resolve_version};
use crate::engine::profiles::store::{self, Instance};

type CmdResult<T> = Result<T, String>;

const API: &str = "https://api.modrinth.com/v2";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RepairProblem {
    /// Ключ для «исправить»: files | java | options | config | corrupt:<файл> | wrong:<файл> | dup:<modid> | version:<файл>
    pub id: String,
    /// files | java | mods | config
    pub group: String,
    pub title: String,
    pub detail: String,
    /// Что сделаем, если отметить
    pub fix: String,
    /// Отмечено по умолчанию
    pub recommended: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairReport {
    pub crash: Option<crate::engine::game::crashcause::CrashHint>,
    pub problems: Vec<RepairProblem>,
    /// Что проверили (для «Всё в порядке»)
    pub checked: Vec<String>,
}

/// Проблема вместе с тем, что нужно для исправления (наружу не отдаём)
struct Found {
    problem: RepairProblem,
    /// Файлы, которые уберём в резервную папку (относительно каталога игры)
    move_files: Vec<PathBuf>,
    /// Испорченные файлы игры (удалить и скачать заново)
    broken_game_files: Vec<PathBuf>,
    /// Проект Modrinth, который поставить вместо убранного
    replace_project: Option<String>,
}

impl Found {
    fn new(problem: RepairProblem) -> Self {
        Self { problem, move_files: vec![], broken_game_files: vec![], replace_project: None }
    }
}

struct Context_ {
    instance: Instance,
    manifest: Option<VersionManifest>,
    found: Vec<Found>,
    checked: Vec<String>,
}

fn problem(id: String, group: &str, title: String, detail: String, fix: &str, recommended: bool) -> RepairProblem {
    RepairProblem { id, group: group.into(), title, detail, fix: fix.into(), recommended }
}

// ---------- Проверки ----------

async fn check_all(http: &HttpClient, instance_id: &str) -> Result<Context_> {
    let instance = store::get(instance_id)?;
    let mut ctx = Context_ { instance, manifest: None, found: vec![], checked: vec![] };

    // Файлы игры и Java — только если игра уже ставилась (иначе всё скачается при запуске)
    if let Some(version_id) = ctx.instance.version_id.clone() {
        match resolve_version(http, &version_id).await {
            Ok(manifest) => {
                check_game_files(&mut ctx, &manifest).await;
                check_java(&mut ctx, &manifest);
                ctx.manifest = Some(manifest);
            }
            Err(e) => {
                log::warn!("Починка: манифест {version_id}: {e:#}");
                let mut f = Found::new(problem(
                    "files".into(),
                    "files",
                    "Описание версии игры повреждено или не скачалось".into(),
                    format!("{e:#}"),
                    "Скачаем файлы игры заново",
                    true,
                ));
                f.broken_game_files.push(crate::engine::core::paths::version_json_path(&version_id)?);
                ctx.found.push(f);
            }
        }
    }

    if ctx.instance.loader.is_some() {
        check_mods(http, &mut ctx).await;
    }
    check_configs(&mut ctx);
    Ok(ctx)
}

async fn check_game_files(ctx: &mut Context_, manifest: &VersionManifest) {
    let mut expected: Vec<(PathBuf, String)> = Vec::new();
    if let Some(sha1) = manifest.downloads.as_ref().and_then(|d| d.client.sha1.clone()) {
        if let Ok(p) = version_jar_path(&manifest.jar_id) {
            expected.push((p, sha1));
        }
    }
    if let Ok(root) = libraries_dir() {
        for f in manifest.library_files() {
            if let Some(sha1) = f.sha1 {
                expected.push((root.join(&f.path), sha1));
            }
        }
    }
    let total = expected.len();
    let mut broken = Vec::new();
    for (path, sha1) in expected {
        let ok = path.exists() && file_sha1(&path).await.map(|h| h.eq_ignore_ascii_case(&sha1)).unwrap_or(false);
        if !ok {
            broken.push(path);
        }
    }
    ctx.checked.push(format!("Файлы игры: {total}"));
    if !broken.is_empty() {
        let names: Vec<String> = broken
            .iter()
            .take(5)
            .filter_map(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .collect();
        let more = if broken.len() > 5 { format!(" и ещё {}", broken.len() - 5) } else { String::new() };
        let mut f = Found::new(problem(
            "files".into(),
            "files",
            format!("Повреждены или пропали файлы игры: {} из {total}", broken.len()),
            format!("{}{more}", names.join(", ")),
            "Скачаем их заново",
            true,
        ));
        f.broken_game_files = broken;
        ctx.found.push(f);
    }
}

fn check_java(ctx: &mut Context_, manifest: &VersionManifest) {
    let major = normalize_major(manifest.required_java());
    let Some(rt) = managed_runtime(major) else {
        ctx.checked.push(format!("Java {major}: скачается при запуске"));
        return;
    };
    match validate_executable(&rt.executable) {
        Ok(()) => ctx.checked.push(format!("Java {major}: запускается")),
        Err(e) => ctx.found.push(Found::new(problem(
            "java".into(),
            "java",
            format!("Java {major} не запускается"),
            format!("{e:#}"),
            "Скачаем Java заново",
            true,
        ))),
    }
}

/// Что внутри jar: id мода и для каких загрузчиков он
#[derive(Default, Debug, PartialEq)]
pub struct JarInfo {
    pub mod_id: Option<String>,
    pub loaders: Vec<&'static str>,
    /// Это Sinytra Connector: с ним моды Fabric работают в Forge и NeoForge
    pub connector: bool,
    pub fabric: Option<serde_json::Value>,
}

fn read_entry<R: Read + std::io::Seek>(zip: &mut zip::ZipArchive<R>, name: &str) -> Option<String> {
    let mut file = zip.by_name(name).ok()?;
    let mut s = String::new();
    file.by_ref().take(512 * 1024).read_to_string(&mut s).ok()?;
    Some(s)
}

/// `"id": "x"` из json, даже если в нём комментарии или лишние запятые
fn json_field(text: &str, key: &str) -> Option<String> {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(text) {
        let found = match key {
            "quilt" => v["quilt_loader"]["id"].as_str().map(String::from),
            "modid" => v.as_array().and_then(|a| a.first()).and_then(|m| m["modid"].as_str()).map(String::from)
                .or_else(|| v["modList"][0]["modid"].as_str().map(String::from)),
            k => v[k].as_str().map(String::from),
        };
        if found.is_some() {
            return found;
        }
    }
    let needle = format!("\"{}\"", if key == "quilt" { "id" } else { key });
    let at = text.find(&needle)? + needle.len();
    let rest = text[at..].trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    Some(rest[..rest.find('"')?].to_string())
}

/// Первый `modId="x"` из mods.toml
fn toml_mod_id(text: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let (k, v) = line.trim().split_once('=')?;
        if k.trim() != "modId" {
            return None;
        }
        let v = v.trim().trim_matches(|c| c == '"' || c == '\'');
        let v = v.split(['"', '\'', '#']).next()?.trim();
        (!v.is_empty()).then(|| v.to_string())
    })
}

/// Прочитать jar. Err — файл не открывается как архив (битый).
pub fn inspect_jar(path: &Path) -> Result<JarInfo> {
    let file = std::fs::File::open(path)?;
    if file.metadata()?.len() == 0 {
        anyhow::bail!("пустой файл");
    }
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file)).context("не открывается как архив")?;
    let mut info = JarInfo::default();
    if let Some(t) = read_entry(&mut zip, "fabric.mod.json") {
        info.loaders.push("fabric");
        info.fabric = serde_json::from_str(&t).ok();
        info.mod_id = info.mod_id.or_else(|| json_field(&t, "id"));
    }
    if let Some(t) = read_entry(&mut zip, "quilt.mod.json") {
        info.loaders.push("quilt");
        info.mod_id = info.mod_id.or_else(|| json_field(&t, "quilt"));
    }
    if let Some(t) = read_entry(&mut zip, "META-INF/neoforge.mods.toml") {
        info.loaders.push("neoforge");
        info.mod_id = info.mod_id.or_else(|| toml_mod_id(&t));
    }
    if let Some(t) = read_entry(&mut zip, "META-INF/mods.toml") {
        info.loaders.push("forge");
        info.mod_id = info.mod_id.or_else(|| toml_mod_id(&t));
    }
    if let Some(t) = read_entry(&mut zip, "mcmod.info") {
        info.loaders.push("forge");
        info.mod_id = info.mod_id.or_else(|| json_field(&t, "modid"));
    }
    // Универсальные моды описывают себя для Fabric, а в Forge и NeoForge входят как служба загрузчика
    let services = |maker: &str| zip.file_names().any(|n| n.strip_prefix("META-INF/services/").is_some_and(|s| s.starts_with(maker)));
    let (forge, neoforge) = (services("net.minecraftforge.") || services("cpw.mods.modlauncher."), services("net.neoforged."));
    if forge && !info.loaders.contains(&"forge") {
        info.loaders.push("forge");
    }
    if neoforge && !info.loaders.contains(&"neoforge") {
        info.loaders.push("neoforge");
    }
    info.connector = read_entry(&mut zip, "META-INF/MANIFEST.MF")
        .is_some_and(|t| t.lines().any(|l| l.trim_end() == "Automatic-Module-Name: org.sinytra.connector"));
    Ok(info)
}

/// Подходит ли мод загрузчику сборки (None — не знаем: в jar нет описания, это может быть библиотека)
pub fn fits_loader(info: &JarInfo, loader: &str) -> Option<bool> {
    if info.loaders.is_empty() {
        return None;
    }
    let has = |l: &str| info.loaders.contains(&l);
    Some(match loader {
        "fabric" => has("fabric"),
        "quilt" => has("quilt") || has("fabric"),
        "forge" => has("forge"),
        // NeoForge 1.20.1–1.20.4 читает и mods.toml
        "neoforge" => has("neoforge") || has("forge"),
        _ => true,
    })
}

/// Мод для другого загрузчика: игра его не увидит или не запустится
pub fn wrong_loader(info: &JarInfo, loader: &str, connector: bool) -> bool {
    let bridged = connector && matches!(loader, "forge" | "neoforge") && info.loaders.contains(&"fabric");
    fits_loader(info, loader) == Some(false) && !bridged
}

fn loader_name(l: &str) -> &'static str {
    match l {
        "fabric" => "Fabric",
        "quilt" => "Quilt",
        "forge" => "Forge",
        "neoforge" => "NeoForge",
        _ => "другого загрузчика",
    }
}

async fn check_mods(http: &HttpClient, ctx: &mut Context_) {
    let Ok(dir) = instance_mods_dir(&ctx.instance.id) else { return };
    let Ok(entries) = std::fs::read_dir(&dir) else { return };
    let loader = ctx.instance.loader.clone().unwrap_or_default();
    let mut jars: Vec<(String, PathBuf)> = entries
        .flatten()
        .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
        .filter(|(n, p)| n.to_lowercase().ends_with(".jar") && p.is_file())
        .collect();
    jars.sort();
    ctx.checked.push(format!("Моды: {}", jars.len()));

    let index = load_index(&ctx.instance.id);
    let from_launcher: HashSet<String> = index.entries.values().map(|e| e.filename.clone()).collect();
    let mut by_id: BTreeMap<String, Vec<(String, PathBuf)>> = BTreeMap::new();
    let mut flagged: HashSet<String> = HashSet::new();
    let mut healthy: Vec<(String, PathBuf)> = Vec::new();
    let indexed = index.by_file();

    let mut metadata = BTreeMap::new();
    let mut read = Vec::with_capacity(jars.len());
    for (name, path) in &jars {
        let p = path.clone();
        read.push((name, path, tokio::task::spawn_blocking(move || inspect_jar(&p)).await));
    }
    let connector = read.iter().any(|(_, _, r)| matches!(r, Ok(Ok(i)) if i.connector));
    for (name, path, info) in read {
        match info {
            Ok(Err(e)) => {
                let mut f = Found::new(problem(
                    format!("corrupt:{name}"),
                    "mods",
                    format!("Мод повреждён: {name}"),
                    format!("Файл не читается ({e:#}). Из-за него игра падает при запуске."),
                    "Уберём в резервную папку — потом можно скачать заново из каталога",
                    true,
                ));
                if let Some(entry) = indexed.get(name.as_str()).filter(|e| !e.project_id.starts_with("cf:")) {
                    f.problem.fix = "Сохраним повреждённый файл в резервной папке и установим совместимую версию с Modrinth. Версия может измениться.".into();
                    f.problem.id = format!("reinstall:{}:{name}",entry.project_id);
                    f.replace_project = Some(entry.project_id.clone());
                }
                f.move_files.push(path.clone());
                ctx.found.push(f);
                flagged.insert(name.clone());
            }
            Ok(Ok(info)) => {
                if wrong_loader(&info, &loader, connector) {
                    let other = info.loaders.first().copied().unwrap_or_default();
                    let mut f = Found::new(problem(
                        format!("wrong:{name}"),
                        "mods",
                        format!("Мод для {}, а сборка на {}: {name}", loader_name(other), loader_name(&loader)),
                        "Такой мод в этой сборке не заработает и может сломать запуск.".into(),
                        "Уберём в резервную папку",
                        true,
                    ));
                    f.move_files.push(path.clone());
                    ctx.found.push(f);
                    flagged.insert(name.clone());
                    continue;
                }
                if let Some(data) = info.fabric {
                    metadata.insert(name.clone(),data);
                }
                if let Some(id) = info.mod_id {
                    by_id.entry(id).or_default().push((name.clone(), path.clone()));
                }
                healthy.push((name.clone(), path.clone()));
            }
            Err(_) => {}
        }
    }

    // Medieval's Forge metadata omits the AutoConfig dependency.
    if loader == "forge" && ctx.instance.game_version == "1.20.1"
        && by_id.get("medieval").is_some_and(|files| files.iter().any(|(n, _)| n == "medieval-1.20.1-2.0.6.jar"))
        && !by_id.contains_key("cloth_config") && !by_id.contains_key("cloth-config")
        && !jars.iter().any(|(n, _)| n.to_lowercase().starts_with("cloth-config"))
    {
        let mut f = Found::new(problem(
            "dependency:9s6osm5g".into(), "mods", "Medieval требует Cloth Config API".into(),
            "Без библиотеки AutoConfig игра может закрыться при запуске с ошибкой ConfigData.".into(),
            "Установим Cloth Config API для Forge 1.20.1", true,
        ));
        f.replace_project = Some("9s6osm5g".into());
        ctx.found.push(f);
    }

    // Один и тот же мод дважды (обычно старая и новая версия)
    for (id, files) in by_id.iter().filter(|(_, f)| f.len() > 1) {
        // Оставляем поставленный лаунчером, иначе самый свежий файл
        let keep = files
            .iter()
            .find(|(n, _)| from_launcher.contains(n))
            .or_else(|| {
                files.iter().max_by_key(|(_, p)| std::fs::metadata(p).and_then(|m| m.modified()).ok())
            })
            .map(|(n, _)| n.clone())
            .unwrap_or_default();
        let others: Vec<&(String, PathBuf)> = files.iter().filter(|(n, _)| *n != keep).collect();
        let mut f = Found::new(problem(
            format!("dup:{id}"),
            "mods",
            format!("Мод «{id}» стоит {} раза", files.len()),
            format!(
                "Оставим {keep}, уберём: {}. Две копии одного мода не дают игре запуститься.",
                others.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>().join(", ")
            ),
            "Лишние копии уберём в резервную папку",
            true,
        ));
        f.move_files = others.iter().map(|(_, p)| p.clone()).collect();
        for (n, _) in others {
            flagged.insert(n.clone());
        }
        ctx.found.push(f);
    }

    // Версия игры: спрашиваем Modrinth по хешу (без связи — пропускаем)
    let candidates: Vec<(String, PathBuf)> = healthy.into_iter().filter(|(n, _)| !flagged.contains(n)).collect();
    if !metadata.is_empty() && matches!(loader.as_str(),"fabric"|"quilt") {
        diagnostics::conflicts(&metadata,&candidates,&mut ctx.found);
        ctx.checked.push(format!("Совместимость Fabric · {}", metadata.len()));
    }
    if let Err(e) = check_mod_versions(http, ctx, &candidates).await {
        log::warn!("Починка: версии модов не проверены: {e:#}");
        ctx.checked.push("Версии модов: нет связи с Modrinth, не проверены".into());
    }
}

#[derive(Deserialize)]
struct HashVersion {
    project_id: String,
    #[serde(default)]
    dependencies: Vec<super::content::MrDependency>,
    #[serde(default)]
    game_versions: Vec<String>,
    #[serde(default)]
    loaders: Vec<String>,
}

fn missing_projects(found: &HashMap<String, HashVersion>, game: &str, loaders: &[String]) -> BTreeMap<String, String> {
    let present: HashSet<_> = found.values().map(|v| v.project_id.as_str()).collect();
    let mut missing = BTreeMap::new();
    let mut pinned = HashSet::new();
    for (hash, version) in found {
        if !version.game_versions.iter().any(|g| g == game) || !version.loaders.iter().any(|l| loaders.contains(l)) {
            continue;
        }
        for dep in &version.dependencies {
            let Some(id) = &dep.project_id else { continue };
            if dep.dependency_type != "required" || present.contains(id.as_str()) { continue; }
            if dep.version_id.is_some() {
                pinned.insert(id.clone());
            } else {
                missing.insert(id.clone(), hash.clone());
            }
        }
    }
    missing.retain(|id, _| !pinned.contains(id));
    missing
}

async fn check_mod_versions(http: &HttpClient, ctx: &mut Context_, jars: &[(String, PathBuf)]) -> Result<()> {
    if jars.is_empty() {
        return Ok(());
    }
    let mut by_hash: HashMap<String, (String, PathBuf)> = HashMap::new();
    for (n, p) in jars {
        by_hash.insert(file_sha1(p).await?, (n.clone(), p.clone()));
    }
    let hashes: Vec<&String> = by_hash.keys().collect();
    let found: HashMap<String, HashVersion> = http
        .client
        .post(format!("{API}/version_files"))
        .json(&serde_json::json!({ "hashes": hashes, "algorithm": "sha1" }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let game = ctx.instance.game_version.clone();
    let loaders = loaders_for(&ctx.instance, "mod")?;
    let mut missing = missing_projects(&found, &game, &loaders);
    let index = load_index(&ctx.instance.id);
    missing.retain(|id, _| {
        !ctx.found.iter().any(|f| f.replace_project.as_ref() == Some(id))
            && !index.entries.get(id).is_some_and(|e| jars.iter().any(|(n,_)| n == &e.filename))
    });
    if !missing.is_empty() {
        #[derive(Deserialize)]
        struct Summary { id: String, title: String, project_type: String }
        let ids = serde_json::to_string(&missing.keys().collect::<Vec<_>>())?;
        let url = format!("{API}/projects?ids={}", urlencoding::encode(&ids));
        match http.get_json::<Vec<Summary>>(&url).await {
            Ok(projects) => {
                for project in projects {
                    if project.project_type != "mod" { continue; }
                    let Some(owner) = missing.get(&project.id).and_then(|h| by_hash.get(h)) else { continue };
                    let mut f = Found::new(problem(
                        format!("dependency:{}", project.id), "mods",
                        format!("Не найдена зависимость «{}»", project.title),
                        format!("Нужна для {}. Проверьте, нет ли копии из другого каталога или внутри другого мода.", owner.0),
                        "Подберём подходящую версию на Modrinth и установим", false,
                    ));
                    f.replace_project = Some(project.id);
                    ctx.found.push(f);
                }
            }
            Err(_) => ctx.checked.push("Не удалось получить сведения о зависимостях".into()),
        }
    }
    ctx.checked.push(format!("Распознано модов на Modrinth: {} из {}. Точные привязки версий проверяйте вручную.", found.len(), jars.len()));
    let mut sorted: Vec<(&String, &HashVersion)> = found.iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(b.0));
    for (hash, v) in sorted {
        let Some((name, path)) = by_hash.get(hash) else { continue };
        if v.game_versions.is_empty() || v.game_versions.contains(&game) {
            continue;
        }
        // Мод под другую версию игры. Есть ли подходящая?
        let replacement = compatible_versions(http, &v.project_id, &ctx.instance, &loaders)
            .await
            .ok()
            .and_then(|list| pick_best(&list).map(|b| b.version_number.clone()));
        let made_for = v.game_versions.last().cloned().unwrap_or_default();
        let loader_ok = v.loaders.is_empty() || v.loaders.iter().any(|l| loaders.contains(l));
        let mut f = Found::new(problem(
            format!("version:{name}"),
            "mods",
            format!("Мод для Minecraft {made_for}, а сборка на {game}: {name}"),
            if replacement.is_some() {
                "Есть версия этого мода для вашей игры.".into()
            } else {
                "Подходящей версии на Modrinth нет — мод может не заработать (а может и работать).".into()
            },
            if replacement.is_some() {
                "Заменим на подходящую версию, старую уберём в резервную папку"
            } else {
                "Уберём в резервную папку"
            },
            replacement.is_some() && loader_ok,
        ));
        f.move_files.push(path.clone());
        if replacement.is_some() {
            f.replace_project = Some(v.project_id.clone());
        }
        ctx.found.push(f);
    }
    ctx.checked.push("Версии модов: сверены с Modrinth".into());
    Ok(())
}

/// Битый файл настроек: пустой или забитый нулями (так бывает, если компьютер выключился во время игры)
fn is_broken_text(path: &Path) -> bool {
    match std::fs::read(path) {
        Ok(data) => data.is_empty() || data.iter().take(4096).filter(|b| **b == 0).count() > 0,
        Err(_) => false,
    }
}

fn check_configs(ctx: &mut Context_) {
    let Ok(game) = instance_game_dir(&ctx.instance.id) else { return };
    let options = game.join("options.txt");
    if options.exists() && is_broken_text(&options) {
        let mut f = Found::new(problem(
            "options".into(),
            "config",
            "Файл настроек игры (options.txt) испорчен".into(),
            "Из-за него игра может не запускаться или сбрасывать управление.".into(),
            "Уберём в резервную папку — игра создаст новый с настройками по умолчанию",
            true,
        ));
        f.move_files.push(options);
        ctx.found.push(f);
    }

    let mut broken = Vec::new();
    let mut suspect = Vec::new();
    walk_configs(&game.join("config"), 0, &mut broken, &mut suspect);
    for path in suspect {
        let Ok(rel)=path.strip_prefix(&game) else { continue };
        let mut f=Found::new(problem(format!("syntax:{}",rel.display()),"config",
            format!("Проверьте {}",rel.display()),
            "Файл не прошёл разбор JSON или TOML. Мод может использовать собственный формат.".into(),
            "Уберём только этот файл в резервную папку. Его настройки сбросятся при запуске.",false));
        f.move_files.push(path);
        ctx.found.push(f);
    }
    ctx.checked.push("Настройки игры и модов".into());
    if !broken.is_empty() {
        let names: Vec<String> = broken
            .iter()
            .take(5)
            .filter_map(|p| p.strip_prefix(&game).ok().map(|r| r.display().to_string()))
            .collect();
        let more = if broken.len() > 5 { format!(" и ещё {}", broken.len() - 5) } else { String::new() };
        let mut f = Found::new(problem(
            "config".into(),
            "config",
            format!("Испорчены настройки модов: {}", broken.len()),
            format!("{}{more}", names.join(", ")),
            "Уберём в резервную папку — моды создадут их заново",
            true,
        ));
        f.move_files = broken;
        ctx.found.push(f);
    }
}

fn walk_configs(dir: &Path, depth: u8, out: &mut Vec<PathBuf>, suspect: &mut Vec<PathBuf>) {
    if depth > 3 || dir.is_symlink() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_symlink() { continue; }
        if p.is_dir() {
            walk_configs(&p, depth + 1, out, suspect);
            continue;
        }
        let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if ["json", "json5", "toml", "properties", "cfg", "yml", "yaml", "snbt"].contains(&ext.as_str()) && is_broken_text(&p) {
            out.push(p);
        } else if diagnostics::malformed(&p) {
            suspect.push(p);
        }
    }
}

fn report(ctx: &Context_) -> RepairReport {
    RepairReport {
        crash: instance_game_dir(&ctx.instance.id).ok().and_then(|game| diagnostics::crash(&game, (!ctx.instance.memory_auto).then_some(ctx.instance.memory_mb))),
        problems: ctx.found.iter().map(|f| f.problem.clone()).collect(),
        checked: ctx.checked.clone(),
    }
}

/// Проверить сборку (ничего не меняет)
#[command]
pub async fn repair_check(http: State<'_, HttpClient>, instance_id: String) -> CmdResult<RepairReport> {
    let ctx = check_all(&http, &instance_id).await.map_err(err)?;
    Ok(report(&ctx))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairResult {
    pub done: Vec<String>,
    pub failed: Vec<String>,
    /// Куда уехали убранные файлы
    pub backup_dir: Option<String>,
    /// Проверка после исправления
    pub after: RepairReport,
}

/// Перенести файл в резервную папку, сохранив путь относительно каталога игры
fn move_to_backup(file: &Path, game: &Path, backup: &Path) -> Result<()> {
    let rel = file.strip_prefix(game).unwrap_or_else(|_| Path::new(file.file_name().unwrap_or_default()));
    let dest = backup.join(rel);
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::rename(file, &dest).is_err() {
        std::fs::copy(file, &dest)?;
        std::fs::remove_file(file)?;
    }
    Ok(())
}

// Снимок хранится отдельно от истории Studio. При откате текущее состояние
// становится новой точкой возврата в той же транзакции.
const UNDO: &str = "repair-undo";

fn checkpoint_paths(mods: bool, options: bool) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if mods { paths.extend(["minecraft/mods".into(), "content.json".into(), "share-origin.json".into()]); }
    if options { paths.extend(["minecraft/options.txt".into(),"minecraft/config".into()]); }
    paths
}

fn copy_repair_files(from: &Path, to: &Path, paths: &[PathBuf]) -> Result<()> {
    use crate::engine::profiles::studio_history::{copy_tree, reject_link};
    reject_link(from)?;
    reject_link(&from.join("minecraft"))?;
    std::fs::create_dir_all(to.join("minecraft"))?;
    for rel in paths {
        let path = from.join(rel);
        reject_link(&path)?;
        if path.try_exists()? {
            if path.is_dir() {
                copy_tree(&path, &to.join(rel))?;
            } else {
                std::fs::copy(path, to.join(rel))?;
            }
        }
    }
    Ok(())
}

fn inventory(dir: &Path, paths: &[PathBuf]) -> Result<BTreeMap<PathBuf,u64>> {
    let mut files = BTreeMap::new();
    for rel in paths {
        let path = dir.join(rel);
        if !path.try_exists()? { continue; }
        for item in walkdir::WalkDir::new(path) {
            let item = item?;
            crate::engine::profiles::studio_history::reject_link(item.path())?;
            if item.file_type().is_file() {
                files.insert(item.path().strip_prefix(dir)?.to_owned(), item.metadata()?.len());
            }
        }
    }
    Ok(files)
}

pub(super) fn checkpoint(dir: &Path, mods: bool, options: bool, undo: bool) -> Result<()> {
    use crate::engine::profiles::studio_history::reject_link;
    reject_link(dir)?;
    let stage = tempfile::Builder::new().prefix(".repair-").tempdir_in(dir)?;
    let next = stage.path().join("next");
    let snapshot = next.join(UNDO);
    let mut paths = checkpoint_paths(mods, options);
    anyhow::ensure!(!paths.is_empty(), "Нет изменений для восстановления");
    copy_repair_files(dir, &snapshot, &paths)?;
    // Archive metadata uses this revision to reject a cached pre-repair export,
    // including after relaunch or an undo of an update.
    std::fs::write(snapshot.join("revision"), uuid::Uuid::new_v4().to_string())?;
    std::fs::write(snapshot.join("inventory.json"), serde_json::to_vec(&inventory(&snapshot,&paths)?)?)?;
    std::fs::write(snapshot.join("scope.json"), serde_json::to_vec(&(mods,options))?)?;
    if undo {
        let list = dir.join(UNDO).join("inventory.json");
        reject_link(&list)?;
        let expected: BTreeMap<PathBuf,u64> = serde_json::from_slice(&std::fs::read(list)?)?;
        copy_repair_files(&dir.join(UNDO), &next, &paths)?;
        anyhow::ensure!(inventory(&next,&paths)? == expected, "Точка восстановления неполная. Текущие файлы сохранены.");
    } else {
        paths.clear();
    }
    paths.push(UNDO.into());
    super::studio_advanced::install_staged(dir, stage, &paths)
}

fn scope(dir: &Path) -> Result<(bool,bool)> {
    let snapshot = dir.join(UNDO);
    crate::engine::profiles::studio_history::reject_link(&snapshot)?;
    let marker = snapshot.join("scope.json");
    crate::engine::profiles::studio_history::reject_link(&marker)?;
    Ok(serde_json::from_slice(&std::fs::read(marker)?)?)
}

pub(super) fn revision(dir: &Path) -> Result<Option<String>> {
    let path = dir.join(UNDO).join("revision");
    if !path.try_exists()? {
        return Ok(None);
    }
    crate::engine::profiles::studio_history::reject_link(&dir.join(UNDO))?;
    crate::engine::profiles::studio_history::reject_link(&path)?;
    Ok(Some(std::fs::read_to_string(path)?))
}

#[command]
pub fn repair_checkpoint(instance_id: String) -> CmdResult<Option<(bool,bool)>> {
    Ok(scope(&instance_path(&instance_id).map_err(err)?).ok())
}

#[command]
pub async fn repair_undo(instance_id: String, watcher: State<'_, GameWatcher>) -> CmdResult<()> {
    let guard = watcher.begin_prepare(&instance_id).ok_or("Сначала закройте игру")?;
    let dir = instance_path(&instance_id).map_err(err)?;
    tokio::task::spawn_blocking(move || -> Result<()> {
        let _guard = guard;
        let (mods, options) = scope(&dir)?;
        checkpoint(&dir, mods, options, true)
    }).await.map_err(|e| e.to_string())?.map_err(err)
}

/// Исправить отмеченное. Проверяем заново сами — пути с экрана не принимаем.
#[command]
pub async fn repair_apply(
    http: State<'_, HttpClient>,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    ids: Vec<String>,
) -> CmdResult<RepairResult> {
    let Some(guard) = watcher.begin_prepare(&instance_id) else {
        return Err("Сборка сейчас запущена — закройте игру и попробуйте снова".into());
    };
    let ctx = check_all(&http, &instance_id).await.map_err(err)?;
    let game = instance_game_dir(&instance_id).map_err(err)?;
    let backup = instance_path(&instance_id)
        .map_err(err)?
        .join("repair-backup")
        .join(chrono::Local::now().format("%Y-%m-%d_%H-%M-%S-%f").to_string());
    let chosen = |group: &str| ctx.found.iter().any(|f| f.problem.group == group && ids.contains(&f.problem.id));
    let (mods, options) = (chosen("mods"), chosen("config"));
    let mut planned = HashSet::new();
    for f in ctx.found.iter().filter(|f| ids.contains(&f.problem.id)) {
        if f.move_files.iter().any(|p| !planned.insert(p)) {
            return Err("Для одного файла выбраны два действия. Сначала примените одно из них.".into());
        }
    }
    if mods || options {
        let dir = instance_path(&instance_id).map_err(err)?;
        tokio::task::spawn_blocking(move || checkpoint(&dir, mods, options, false))
            .await.map_err(|e| e.to_string())?.map_err(err)?;
    }
    let mut used_backup = false;
    let mut done = Vec::new();
    let mut failed = Vec::new();
    let mut index = load_index(&instance_id);

    for f in ctx.found.iter().filter(|f| ids.contains(&f.problem.id)) {
        let result: Result<()> = async {
            match f.problem.group.as_str() {
                "files" => {
                    for p in &f.broken_game_files {
                        let _ = std::fs::remove_file(p);
                    }
                    let manifest = match &ctx.manifest {
                        Some(m) => m.clone(),
                        None => {
                            let id = ctx.instance.version_id.clone().unwrap_or_default();
                            resolve_version(&http, &id).await?
                        }
                    };
                    ensure_version_files(&http, &manifest, &|_: &str, _: u64, _: u64| {}).await?;
                }
                "java" => {
                    let manifest = ctx.manifest.as_ref().context("Нет описания версии")?;
                    let major = normalize_major(manifest.required_java());
                    let _ = std::fs::remove_dir_all(java_runtime_path(major)?);
                    ensure_java(&http, major, &|_: u64, _: Option<u64>| {}).await?;
                }
                _ => {
                    if let Some(project) = &f.replace_project {
                        // Keep the original in place until the verified download succeeds.
                        for p in &f.move_files {
                            let dest = backup.join(p.strip_prefix(&game)?);
                            std::fs::create_dir_all(dest.parent().context("Нет резервной папки")?)?;
                            std::fs::copy(p, dest)?;
                            used_backup = true;
                        }
                        let previous = index.entries.remove(project);
                        if let Err(error) = install_project(&http, &ctx.instance, &mut index, project, 0).await {
                            if let Some(entry) = previous {
                                index.entries.entry(project.clone()).or_insert(entry);
                            }
                            return Err(error);
                        }
                        let new_name = index.entries.get(project).context("Нет записи об установленном моде")?.filename.clone();
                        for p in &f.move_files {
                            let old = p.file_name().context("Нет имени файла")?.to_string_lossy();
                            if !old.eq_ignore_ascii_case(&new_name) {
                                std::fs::remove_file(p)?;
                                index.replace_file(&old, &new_name);
                            }
                        }
                        return Ok(());
                    }
                    for p in &f.move_files {
                        move_to_backup(p, &game, &backup)?;
                        used_backup = true;
                        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                        if f.problem.group == "mods" {
                            index.entries.retain(|_, e| e.filename != name);
                        }
                    }
                }
            }
            Ok(())
        }
        .await;
        match result {
            Ok(()) => done.push(f.problem.title.clone()),
            Err(e) => failed.push(format!("{}: {e:#}", f.problem.title)),
        }
    }
    if mods { save_index(&instance_id, &index).map_err(err)?; }
    drop(guard);

    let after = check_all(&http, &instance_id).await.map_err(err)?;
    Ok(RepairResult {
        done,
        failed,
        backup_dir: used_backup.then(|| backup.display().to_string()),
        after: report(&after),
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn repair_undo_can_be_reversed_without_touching_worlds() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path();
        let mods = dir.join("minecraft/mods");
        let world = dir.join("minecraft/saves");
        std::fs::create_dir_all(&mods).unwrap();
        std::fs::create_dir_all(&world).unwrap();
        std::fs::write(world.join("level.dat"), "world").unwrap();
        std::fs::write(mods.join("a.jar"), "before").unwrap();
        super::checkpoint(dir, true, false, false).unwrap();
        assert_eq!(super::scope(dir).unwrap(), (true, false));
        std::fs::write(mods.join("a.jar"), "after").unwrap();
        std::fs::write(mods.join("b.jar"), "added").unwrap();
        super::checkpoint(dir, true, false, true).unwrap();
        assert_eq!(std::fs::read(mods.join("a.jar")).unwrap(), b"before");
        assert!(!mods.join("b.jar").exists());
        super::checkpoint(dir, true, false, true).unwrap();
        assert_eq!(std::fs::read(mods.join("b.jar")).unwrap(), b"added");
        assert_eq!(std::fs::read(world.join("level.dat")).unwrap(), b"world");
    }

    #[test]
    fn required_unpinned_dependencies_only() {
        let found = serde_json::from_value(serde_json::json!({
            "hash":{"project_id":"owner","game_versions":["1.20.1"],"loaders":["forge"],"dependencies":[
              {"project_id":"lib","dependency_type":"required"},
              {"project_id":"installed","dependency_type":"required"},
              {"project_id":"extra","dependency_type":"optional"},
              {"project_id":"exact","dependency_type":"required","version_id":"v1"}
            ]},
            "other":{"project_id":"installed"}
        })).unwrap();
        let loaders = ["forge".to_string()];
        let missing = super::missing_projects(&found, "1.20.1", &loaders);
        assert_eq!(missing.len(), 1);
        assert_eq!(missing["lib"], "hash");
        assert!(super::missing_projects(&found, "1.21", &loaders).is_empty());
    }

    use super::*;
    use std::io::Write;

    fn jar(dir: &Path, name: &str, files: &[(&str, &str)]) -> PathBuf {
        let path = dir.join(name);
        let mut z = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (n, body) in files {
            z.start_file(*n, zip::write::FileOptions::default()).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        path
    }

    #[test]
    fn reads_mod_ids_and_loaders() {
        let dir = std::env::temp_dir().join(format!("hyt-repair-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let fabric = jar(&dir, "a.jar", &[("fabric.mod.json", "{\"schemaVersion\":1,\"id\":\"sodium\",}")]);
        let info = inspect_jar(&fabric).unwrap();
        assert_eq!(info.mod_id.as_deref(), Some("sodium"));
        assert_eq!(fits_loader(&info, "fabric"), Some(true));
        assert_eq!(fits_loader(&info, "quilt"), Some(true));
        assert_eq!(fits_loader(&info, "forge"), Some(false));

        let forge = jar(&dir, "b.jar", &[("META-INF/mods.toml", "modLoader=\"javafml\"\n[[mods]]\nmodId = \"jei\" # comment\n")]);
        let info = inspect_jar(&forge).unwrap();
        assert_eq!(info.mod_id.as_deref(), Some("jei"));
        assert_eq!(fits_loader(&info, "neoforge"), Some(true));
        assert_eq!(fits_loader(&info, "fabric"), Some(false));

        // Connector запускает моды Fabric в Forge, но не наоборот
        let bridge = jar(&dir, "e.jar", &[("META-INF/MANIFEST.MF", "Manifest-Version: 1.0\r\nAutomatic-Module-Name: org.sinytra.connector\r\n")]);
        assert!(inspect_jar(&bridge).unwrap().connector && !inspect_jar(&fabric).unwrap().connector);
        let (fabric, forge) = (inspect_jar(&fabric).unwrap(), info);
        assert!(wrong_loader(&fabric, "forge", false) && !wrong_loader(&fabric, "forge", true));
        assert!(wrong_loader(&forge, "fabric", true) && !wrong_loader(&forge, "forge", false));

        let lib = jar(&dir, "c.jar", &[("x/Y.class", "")]);
        assert_eq!(fits_loader(&inspect_jar(&lib).unwrap(), "fabric"), None);

        let bad = dir.join("d.jar");
        std::fs::write(&bad, b"not a zip").unwrap();
        assert!(inspect_jar(&bad).is_err());
        std::fs::write(&bad, b"").unwrap();
        assert!(inspect_jar(&bad).is_err());

        let cfg = dir.join("x.toml");
        std::fs::write(&cfg, [0u8; 64]).unwrap();
        assert!(is_broken_text(&cfg));
        std::fs::write(&cfg, b"a = 1").unwrap();
        assert!(!is_broken_text(&cfg));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
