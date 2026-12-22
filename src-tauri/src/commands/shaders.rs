//! «Шейдеры» в один клик (ROADMAP 16): Iris или Oculus под версию и загрузчик сборки, шейдерпак и включение.
//! Что поменяли, записываем в `<сборка>/shaders-backup.json`, «Убрать шейдеры» возвращает прежнее состояние.
//! Всё готовим в стороне и сверяем с модами сборки: не подошло — сборка не меняется.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State, command};

use super::boost::RENDERER_MARKERS;
use super::content::{IndexEntry, MrVersion, download_to, err, load_index, loaders_for, pick_best, versions_for};
use super::curseforge::mod_ids;
use super::studio_mods::{fetch_many, make_plan};
use super::{repair, studio_advanced, studio_tools};
use crate::engine::core::http::HttpClient;
use crate::engine::core::paths::instance_path;
use crate::engine::game::GameWatcher;
use crate::engine::profiles::store::{self, Instance};
use crate::engine::profiles::studio_history;

type CmdResult<T> = Result<T, String>;

const BACKUP: &str = "shaders-backup.json";
const PREVIOUS: &str = "shaders-previous";
const OFF: &str = ".disabled";

struct Pack {
    slug: &'static str,
    title: &'static str,
    level: &'static str,
    about: &'static str,
}

/// Набор выбрал владелец 22.12.2026
const PACKS: [Pack; 3] = [
    Pack { slug: "makeup-ultra-fast-shaders", title: "MakeUp Ultra Fast", level: "Слабый компьютер", about: "Мягкий свет и вода, меньше всего нагружает видеокарту" },
    Pack { slug: "complementary-reimagined", title: "Complementary Reimagined", level: "Средний компьютер", about: "Тени, свет и вода в стиле самой игры" },
    Pack { slug: "bsl-shaders", title: "BSL", level: "Мощный компьютер", about: "Яркое кинематографичное освещение, нужна хорошая видеокарта" },
];

/// Мод, который включает шейдеры
struct Core {
    /// Проект на Modrinth
    project: &'static str,
    /// Id внутри .jar
    id: &'static str,
    title: &'static str,
    config: &'static str,
}

const IRIS: Core = Core { project: "YL57xq9U", id: "iris", title: "Iris", config: "iris.properties" };
const OCULUS: Core = Core { project: "GchcoXML", id: "oculus", title: "Oculus", config: "oculus.properties" };

fn cores(loader: &str) -> &'static [Core] {
    match loader {
        "fabric" | "quilt" => &[IRIS],
        "neoforge" => &[IRIS, OCULUS],
        "forge" => &[OCULUS],
        _ => &[],
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Backup {
    /// Моды, которых раньше не было
    added: Vec<String>,
    /// Заменённые моды: прежние файлы лежат в shaders-previous
    replaced: Vec<Replaced>,
    /// Шейдерпаки, которых раньше не было
    packs: Vec<String>,
    config: String,
    /// Прежний файл настроек; None — его не было
    config_before: Option<String>,
    /// Какой набор включён сейчас
    active: String,
    core: String,
}

#[derive(Serialize, Deserialize)]
struct Replaced {
    old: String,
    new: String,
    /// Что было записано о прежнем файле
    entries: Vec<IndexEntry>,
}

fn read_backup(dir: &Path) -> Option<Backup> {
    serde_json::from_slice(&std::fs::read(dir.join(BACKUP)).ok()?).ok()
}

/// Стоят ли шейдеры, поставленные кнопкой: от модов «Ускорить» зависит их работа
pub(super) fn active(dir: &Path) -> bool {
    read_backup(dir).is_some()
}

/// Поменять ключи в .properties, остальное не трогать
fn set_props(text: &str, values: &[(&str, Option<&str>)]) -> String {
    let key_of = |line: &str| line.split_once('=').map(|(k, _)| k.trim().to_string());
    let mut out: Vec<String> =
        text.lines().filter(|l| !key_of(l).is_some_and(|k| values.iter().any(|(v, _)| *v == k))).map(str::to_string).collect();
    out.extend(values.iter().filter_map(|(k, v)| Some(format!("{k}={}", (*v)?))));
    out.join("\n") + "\n"
}

fn prop<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    text.lines().filter_map(|l| l.split_once('=')).find(|(k, _)| k.trim() == key).map(|(_, v)| v.trim())
}

fn jars(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir.join("minecraft/mods")).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()
}

/// Почему шейдеры поставить нельзя
fn blocked(inst: &Instance, files: &[String]) -> Option<String> {
    if cores(inst.loader.as_deref().unwrap_or_default()).is_empty() {
        return Some("Шейдеры работают только в сборке с загрузчиком Fabric, Quilt, Forge или NeoForge".into());
    }
    let optifine = files.iter().map(|f| f.to_lowercase()).any(|f| f.ends_with(".jar") && (f.contains("optifine") || f.contains("optifabric")));
    optifine.then(|| "В сборке стоит OptiFine, он сам умеет шейдеры и с Iris не работает. Скачайте шейдер в «Каталоге» и включите его в настройках графики игры".into())
}

#[derive(Serialize)]
pub struct ShaderOption {
    slug: &'static str,
    title: &'static str,
    level: &'static str,
    about: &'static str,
    available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShaderPlan {
    unsupported: Option<String>,
    options: Vec<ShaderOption>,
    active: Option<String>,
    core: String,
}

async fn pack_version(http: &HttpClient, slug: &str, game: &str) -> Result<Option<MrVersion>> {
    Ok(pick_best(&versions_for(http, slug, game, &["iris".into()]).await?).cloned())
}

/// Файлы модов и id внутри них. По id узнаём мод, откуда бы он ни пришёл: с Modrinth, с CurseForge или вручную
type Installed = Vec<(String, Option<String>)>;

async fn installed(dir: &Path) -> Result<Installed> {
    let mods = dir.join("minecraft/mods");
    Ok(tokio::task::spawn_blocking(move || mod_ids(&mods)).await?)
}

/// Файл мода: включённый, а если такого нет — выключенный
fn find<'a>(mods: &'a Installed, id: &str) -> Option<&'a str> {
    mods.iter().filter(|(_, m)| m.as_deref() == Some(id)).map(|(f, _)| f.as_str()).min_by_key(|f| f.ends_with(OFF))
}

/// Чем включать шейдеры: тем, что уже стоит, иначе тем, что вышло для этой версии игры
async fn pick_core(http: &HttpClient, inst: &Instance, mods: &Installed) -> Result<Option<&'static Core>> {
    let cores = cores(inst.loader.as_deref().unwrap_or_default());
    if let Some(core) = cores.iter().find(|c| find(mods, c.id).is_some()) {
        return Ok(Some(core));
    }
    let loaders = loaders_for(inst, "mod")?;
    for core in cores {
        if !versions_for(http, core.project, &inst.game_version, &loaders).await?.is_empty() {
            return Ok(Some(core));
        }
    }
    Ok(None)
}

#[command]
pub async fn shaders_plan(http: State<'_, HttpClient>, instance_id: String) -> CmdResult<ShaderPlan> {
    plan(&http, &instance_id).await.map_err(err)
}

async fn plan(http: &HttpClient, id: &str) -> Result<ShaderPlan> {
    let inst = store::get(id)?;
    let dir = instance_path(id)?;
    let backup = read_backup(&dir);
    let mut out = ShaderPlan { unsupported: blocked(&inst, &jars(&dir)), options: vec![], active: backup.as_ref().map(|b| b.active.clone()), core: String::new() };
    if out.unsupported.is_some() {
        return Ok(out);
    }
    let offline = "Нет связи с каталогом Modrinth";
    match pick_core(http, &inst, &installed(&dir).await?).await.context(offline)? {
        Some(core) => out.core = core.title.into(),
        None => {
            out.unsupported = Some(format!("Для Minecraft {} пока нет мода, который включает шейдеры", inst.game_version));
            return Ok(out);
        }
    }
    let found = futures::future::join_all(PACKS.iter().map(|p| pack_version(http, p.slug, &inst.game_version))).await;
    for (p, v) in PACKS.iter().zip(found) {
        out.options.push(ShaderOption { slug: p.slug, title: p.title, level: p.level, about: p.about, available: v.context(offline)?.is_some() });
    }
    Ok(out)
}

fn is_renderer(name: &str) -> bool {
    let name = name.to_lowercase();
    RENDERER_MARKERS.iter().any(|m| name.contains(m))
}

async fn apply(http: &HttpClient, id: &str, slug: &str, progress: &(dyn Fn(u64, u64) + Send + Sync)) -> Result<()> {
    let pack = PACKS.iter().find(|p| p.slug == slug).context("Нет такого шейдера")?;
    let inst = store::get(id)?;
    let dir = instance_path(id)?;
    if let Some(why) = blocked(&inst, &jars(&dir)) {
        bail!(why);
    }
    progress(0, 1);
    let installed = installed(&dir).await?;
    let core = pick_core(http, &inst, &installed).await?.context("Для этой версии игры нет мода, который включает шейдеры")?;
    let off = |title: &str| format!("{title} в этой сборке выключен. Включите его во вкладке «Моды» и попробуйте снова");
    let core_file = find(&installed, core.id);
    ensure!(!core_file.is_some_and(|f| f.ends_with(OFF)), off(core.title));
    let shader = pack_version(http, slug, &inst.game_version).await?.with_context(|| format!("{} не вышел для Minecraft {}", pack.title, inst.game_version))?;
    let mut index = load_index(id);

    let stage = tempfile::Builder::new().prefix(".shaders-").tempdir_in(&dir)?;
    let next = stage.path().join("next");
    let downloads = stage.path().join("downloads");
    std::fs::create_dir_all(&downloads)?;
    let (mods, next_mods) = (dir.join("minecraft/mods"), next.join("minecraft/mods"));
    std::fs::create_dir_all(&next_mods)?;
    std::fs::create_dir_all(&mods)?;
    studio_history::copy_tree(&mods, &next_mods)?;

    let mut backup = read_backup(&dir).unwrap_or_default();
    let first = backup.config.is_empty();
    let mut paths: Vec<PathBuf> = vec![BACKUP.into()];
    if core_file.is_none() {
        let wanted = make_plan(http, &inst.game_version, inst.loader.as_deref().unwrap_or_default(), &[core.project.to_string()]).await?;
        if let Some(r) = wanted.rejected.first() {
            bail!("{}: {}", r.title, r.reason);
        }
        let ids: Vec<String> = wanted.mods.iter().map(|m| m.version_id.clone()).collect();
        let versions: Vec<MrVersion> = fetch_many(http, "versions", &ids).await?;
        ensure!(versions.len() == ids.len(), "Modrinth отдал не все нужные моды, попробуйте позже");
        let own_renderer = installed.iter().any(|(f, _)| f.ends_with(".jar") && is_renderer(f));
        let total = versions.len() as u64 + 1;
        let entry = |v: &MrVersion, filename: String| {
            let m = wanted.mods.iter().find(|m| m.version_id == v.id);
            IndexEntry {
                project_id: v.project_id.clone(),
                title: m.map_or_else(|| filename.clone(), |m| m.title.clone()),
                filename,
                kind: "mod".into(),
                icon_url: m.and_then(|m| m.icon_url.clone()),
                version_id: Some(v.id.clone()),
                version_number: Some(v.version_number.clone()),
                version_type: Some(v.version_type.clone()),
            }
        };
        // Сначала только добавляем недостающее. Не подошло к стоящему Sodium — берём ту версию, которую просит Iris
        let (mut entries, mut swap) = (vec![], vec![]);
        for (i, v) in versions.iter().enumerate() {
            let name = download_to(http, &downloads, v).await.context("Не скачался мод для шейдеров. Сборка не изменилась")?;
            progress(i as u64 + 1, total);
            let mod_id = repair::inspect_jar(&downloads.join(&name))?.mod_id.unwrap_or_default();
            let new = entry(v, name.clone());
            match find(&installed, &mod_id) {
                Some(old) if old.ends_with(OFF) => bail!(off(&new.title)),
                Some(old) => swap.push((old, new)),
                // Похожий движок отрисовки уже стоит, второй не нужен
                None if own_renderer && is_renderer(&name) => {}
                None => {
                    ensure!(!next_mods.join(&name).try_exists()?, "В сборке уже есть файл {name}");
                    std::fs::rename(downloads.join(&name), next_mods.join(&name))?;
                    backup.added.push(name);
                    entries.push(new);
                }
            }
        }
        if !studio_tools::new_problems(&inst, &mods, &next_mods)?.is_empty() {
            let keep = next.join(PREVIOUS);
            std::fs::create_dir_all(&keep)?;
            for (old, new) in swap.into_iter().filter(|(old, new)| *old != new.filename) {
                std::fs::rename(next_mods.join(old), keep.join(old))?;
                std::fs::rename(downloads.join(&new.filename), next_mods.join(&new.filename))?;
                let known = index.entries.values().filter(|e| e.filename == old).cloned().collect();
                backup.replaced.push(Replaced { old: old.into(), new: new.filename.clone(), entries: known });
                index.entries.retain(|_, e| e.filename != old);
                entries.push(new);
            }
            let broken = studio_tools::new_problems(&inst, &mods, &next_mods)?;
            ensure!(broken.is_empty(), "Шейдеры не подойдут к модам этой сборки: {}. Сборка не изменилась", broken.join("; "));
            paths.push(PREVIOUS.into());
        }
        for e in entries {
            index.entries.insert(e.project_id.clone(), e);
        }
        std::fs::write(next.join("content.json"), serde_json::to_vec_pretty(&index)?)?;
        paths.extend(["minecraft/mods".into(), "content.json".into()]);
    }

    let name = download_to(http, &downloads, &shader).await.context("Не скачался шейдер. Сборка не изменилась")?;
    let rel = PathBuf::from("minecraft/shaderpacks").join(&name);
    if !dir.join(&rel).try_exists()? {
        std::fs::create_dir_all(next.join("minecraft/shaderpacks"))?;
        std::fs::rename(downloads.join(&name), next.join(&rel))?;
        backup.packs.push(name.clone());
        paths.push(rel);
    }
    let config = PathBuf::from("minecraft/config").join(core.config);
    let before = std::fs::read_to_string(dir.join(&config)).ok();
    std::fs::create_dir_all(next.join("minecraft/config"))?;
    std::fs::write(next.join(&config), set_props(before.as_deref().unwrap_or_default(), &[("shaderPack", Some(&name)), ("enableShaders", Some("true"))]))?;
    paths.push(config);
    if first {
        backup.config = core.config.into();
        backup.config_before = before;
        backup.core = core.project.into();
    }
    backup.active = slug.into();
    std::fs::write(next.join(BACKUP), serde_json::to_vec_pretty(&backup)?)?;
    for rel in &paths {
        std::fs::create_dir_all(dir.join(rel).parent().unwrap())?;
    }
    studio_advanced::install_staged(&dir, stage, &paths)?;
    progress(1, 1);
    Ok(())
}

fn undo(id: &str) -> Result<()> {
    let inst = store::get(id)?;
    let dir = instance_path(id)?;
    let backup = read_backup(&dir).context("Шейдеры этой кнопкой не ставили")?;
    let safe = |n: &String| !n.contains(['/', '\\', ':']) && !n.contains("..");
    ensure!(backup.added.iter().chain(&backup.packs).chain([&backup.config]).all(safe) && backup.replaced.iter().all(|r| safe(&r.old) && safe(&r.new)), "Запись о шейдерах повреждена");
    let mut index = load_index(id);
    let stage = tempfile::Builder::new().prefix(".shaders-").tempdir_in(&dir)?;
    let next = stage.path().join("next");
    let mods = dir.join("minecraft/mods");
    let core_file = index.entries.get(&backup.core).map(|e| e.filename.clone());

    // Полный возврат. Если на Sodium уже опираются другие моды игрока — убираем только сам Iris
    let mut gone: Vec<String> = Vec::new();
    let mut restored: Vec<IndexEntry> = Vec::new();
    let next_mods = next.join("minecraft/mods");
    for full in [true, false] {
        let _ = std::fs::remove_dir_all(&next);
        std::fs::create_dir_all(&next_mods)?;
        studio_history::copy_tree(&mods, &next_mods)?;
        (gone, restored) = (vec![], vec![]);
        for f in backup.added.iter().filter(|f| full || Some(*f) == core_file.as_ref()) {
            for name in [f.clone(), format!("{f}{OFF}")] {
                if next_mods.join(&name).try_exists()? {
                    std::fs::remove_file(next_mods.join(name))?;
                    gone.push(f.clone());
                }
            }
        }
        for r in backup.replaced.iter().filter(|_| full) {
            let saved = dir.join(PREVIOUS).join(&r.old);
            // Игрок уже обновил мод сам — его версию не трогаем
            if next_mods.join(&r.new).try_exists()? && saved.try_exists()? {
                std::fs::remove_file(next_mods.join(&r.new))?;
                std::fs::copy(saved, next_mods.join(&r.old))?;
                gone.push(r.new.clone());
                restored.extend(r.entries.iter().cloned());
            }
        }
        if studio_tools::new_problems(&inst, &mods, &next_mods)?.is_empty() {
            break;
        }
    }
    index.entries.retain(|_, e| !gone.contains(&e.filename));
    for e in restored {
        index.entries.insert(e.project_id.clone(), e);
    }
    std::fs::write(next.join("content.json"), serde_json::to_vec_pretty(&index)?)?;

    let config = PathBuf::from("minecraft/config").join(&backup.config);
    if let Some(before) = &backup.config_before {
        let now = std::fs::read_to_string(dir.join(&config)).unwrap_or_default();
        std::fs::create_dir_all(next.join("minecraft/config"))?;
        std::fs::write(next.join(&config), set_props(&now, &[("shaderPack", prop(before, "shaderPack")), ("enableShaders", prop(before, "enableShaders"))]))?;
    }
    // Чего нет в подготовленной папке, install_staged убирает
    let mut paths: Vec<PathBuf> = vec!["minecraft/mods".into(), "content.json".into(), config, BACKUP.into(), PREVIOUS.into()];
    paths.extend(backup.packs.iter().map(|p| PathBuf::from("minecraft/shaderpacks").join(p)));
    studio_advanced::install_staged(&dir, stage, &paths)
}

#[command]
pub async fn shaders_apply(app: AppHandle, http: State<'_, HttpClient>, watcher: State<'_, GameWatcher>, instance_id: String, slug: String, job: String) -> CmdResult<()> {
    let _guard = watcher.begin_prepare(&instance_id).ok_or("Сначала закройте игру")?;
    let progress = |done: u64, total: u64| super::friends::emit_pack(&app, &job, "Ставим шейдеры", done, total);
    apply(&http, &instance_id, &slug, &progress).await.map_err(err)
}

#[command]
pub async fn shaders_undo(watcher: State<'_, GameWatcher>, instance_id: String) -> CmdResult<()> {
    let guard = watcher.begin_prepare(&instance_id).ok_or("Сначала закройте игру")?;
    tokio::task::spawn_blocking(move || {
        let _guard = guard;
        undo(&instance_id)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::content::save_index;

    #[test]
    fn properties_keep_other_lines() {
        let text = "#Iris\nmaxShadowRenderDistance=32\nenableShaders=false\n";
        let on = set_props(text, &[("shaderPack", Some("A b.zip")), ("enableShaders", Some("true"))]);
        assert_eq!(on, "#Iris\nmaxShadowRenderDistance=32\nshaderPack=A b.zip\nenableShaders=true\n");
        assert_eq!(set_props(&on, &[("shaderPack", None), ("enableShaders", prop(text, "enableShaders"))]), "#Iris\nmaxShadowRenderDistance=32\nenableShaders=false\n");
    }

    /// Поставить, сменить и убрать шейдеры в настоящих наборах модов. Сеть нужна.
    /// cargo test --lib shaders_live -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn shaders_live() {
        let home = tempfile::tempdir().unwrap();
        // SAFETY: тест запускается один
        unsafe { std::env::set_var("HYTPOTCHI_HOME", home.path()) };
        let http = HttpClient::new().unwrap();
        for (mc, loader, old_sodium) in [("1.21.1", "fabric", true), ("1.20.1", "fabric", false), ("1.20.1", "forge", false), ("1.21.1", "neoforge", false), ("1.21.1", "quilt", false)] {
            let inst = store::create("Ш", mc, Some(loader.into()), 2048, None).unwrap();
            let dir = instance_path(&inst.id).unwrap();
            std::fs::create_dir_all(dir.join("minecraft/mods")).unwrap();
            if old_sodium {
                // Старый Sodium с CurseForge, с которым новый Iris не запустится
                let list = versions_for(&http, "sodium", mc, &["fabric".into()]).await.unwrap();
                let name = download_to(&http, &dir.join("minecraft/mods"), list.last().unwrap()).await.unwrap();
                let entry = serde_json::json!({"entries": {"cf:394468": {"projectId": "cf:394468", "title": "Sodium", "filename": name, "kind": "mod"}}});
                save_index(&inst.id, &serde_json::from_value(entry).unwrap()).unwrap();
            }
            let records = || serde_json::to_value(load_index(&inst.id)).unwrap();
            let known = records();
            let sorted = || {
                let mut j = jars(&dir);
                j.sort();
                j
            };
            let before = sorted();
            let p = plan(&http, &inst.id).await.unwrap();
            assert!(p.unsupported.is_none() && p.options.iter().all(|o| o.available), "{mc} {loader}");
            apply(&http, &inst.id, "makeup-ultra-fast-shaders", &|_, _| {}).await.unwrap();
            println!("{mc} {loader}: {before:?} -> {:?}", sorted());
            let audit = studio_tools::audit(&inst, &dir.join("minecraft/mods")).unwrap();
            assert!(audit.problems.is_empty(), "{:?}", audit.problems);
            apply(&http, &inst.id, "bsl-shaders", &|_, _| {}).await.unwrap();
            let b = read_backup(&dir).unwrap();
            let conf = std::fs::read_to_string(dir.join("minecraft/config").join(&b.config)).unwrap();
            assert_eq!((prop(&conf, "enableShaders"), prop(&conf, "shaderPack")), (Some("true"), Some(b.packs[1].as_str())));
            undo(&inst.id).unwrap();
            assert_eq!((sorted(), records()), (before, known), "{mc} {loader}");
            assert!(!active(&dir) && !dir.join(PREVIOUS).exists() && !dir.join("minecraft/config").join(&b.config).exists());
            assert_eq!(std::fs::read_dir(dir.join("minecraft/shaderpacks")).unwrap().count(), 0);

            // Те же моды игрок поставил сам с CurseForge: второй раз не ставим и не убираем
            apply(&http, &inst.id, "makeup-ultra-fast-shaders", &|_, _| {}).await.unwrap();
            let mut index = load_index(&inst.id);
            let renamed = index.entries.into_values().enumerate().map(|(i, e)| IndexEntry { project_id: format!("cf:{i}"), ..e });
            index.entries = renamed.map(|e| (e.project_id.clone(), e)).collect();
            save_index(&inst.id, &index).unwrap();
            std::fs::remove_file(dir.join(BACKUP)).unwrap();
            let own = (sorted(), records());
            apply(&http, &inst.id, "bsl-shaders", &|_, _| {}).await.unwrap();
            assert_eq!((sorted(), records()), own, "{mc} {loader}");
            undo(&inst.id).unwrap();
            assert_eq!((sorted(), records()), own, "{mc} {loader}");
            let conf = std::fs::read_to_string(dir.join("minecraft/config").join(&b.config)).unwrap();
            assert_eq!(prop(&conf, "shaderPack"), Some(b.packs[0].as_str()));
        }
    }

    /// Настоящая игра: ставим шейдеры кнопкой, заходим в копию мира и ждём, что Iris включит набор без ошибок.
    /// HYTPOTCHI_HOME=<отдельная папка> HYT_WORLD=<папка мира> HYT_CASES="neoforge:1.21.1:bsl-shaders" \
    ///   cargo test --lib shaders_in_game -- --ignored --nocapture
    #[tokio::test]
    #[ignore = "запускает игру — только вручную"]
    async fn shaders_in_game() {
        std::env::var("HYTPOTCHI_HOME").expect("нужна отдельная папка данных");
        let world = std::env::var("HYT_WORLD").unwrap();
        let http = HttpClient::new().unwrap();
        for case in std::env::var("HYT_CASES").unwrap().split_whitespace() {
            let [loader, mc, slug] = case.split(':').collect::<Vec<_>>()[..] else { panic!("загрузчик:версия:шейдер") };
            let inst = store::create("Ш", mc, Some(loader.into()), 2048, None).unwrap();
            let dir = instance_path(&inst.id).unwrap();
            apply(&http, &inst.id, slug, &|_, _| {}).await.unwrap();
            let pack = read_backup(&dir).unwrap().packs[0].clone();
            studio_history::copy_tree(Path::new(&world), &dir.join("minecraft/saves/w")).unwrap();
            let options = "soundCategory_master:0.0\npauseOnLostFocus:false\nonboardAccessibility:false\ntutorialStep:none\n";
            std::fs::write(dir.join("minecraft/options.txt"), options).unwrap();
            // Набор собирается в потоке отрисовки. Строка о достижениях из того же потока значит, что он справился
            let ready: (&[&str], _) = (&["Creating pipeline for dimension", " advancements"], std::time::Duration::from_secs(20));
            let info = crate::engine::game::loader_matrix::run_case(&http, loader, mc, &dir, Some("w"), ready).await;
            println!("{case} · {pack}: {info:?}\n  {}", dir.display());
            info.unwrap();
            let log = std::fs::read_to_string(dir.join("run.log")).unwrap();
            assert!(log.contains(&format!("Using shaderpack: {pack}")), "{case}: набор не включился");
            for bad in ["Failed to create shader rendering pipeline", "Failed to compile", "Shaders are disabled", "Failed to load the shaderpack"] {
                assert!(!log.contains(bad), "{case}: {bad}");
            }
            let conf = dir.join("minecraft/config").join(read_backup(&dir).unwrap().config);
            let conf = std::fs::read_to_string(conf).unwrap();
            assert_eq!((prop(&conf, "enableShaders"), prop(&conf, "shaderPack")), (Some("true"), Some(pack.as_str())), "{case}: игра сбросила выбор");
        }
    }
}
