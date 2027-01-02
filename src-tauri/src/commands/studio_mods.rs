//! Мастер Studio (ROADMAP 48, этап 2): подобрать версии модов с обязательными зависимостями ДО скачивания
//! и поставить ровно то, что игрок увидел в проверке.
//!
//! Подбор — чистая функция [`resolve`] над уже загруженными данными: чего не хватает, она просит, а
//! [`studio_plan`] догружает пачками. Поэтому правила проверяются тестами без сети.

use std::collections::{HashMap, HashSet, VecDeque};

use anyhow::{Context, Result, bail};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State, command};

use super::content::{
    IndexEntry, MrVersion, download_version, err, load_index, loaders_of, pick_best, record_version, save_index,
    versions_for,
};
use super::friends::emit_pack;
use crate::engine::core::http::{HttpClient, NetFault};
use crate::engine::content::mrpack::PackProgress;
use crate::engine::game::GameWatcher;
use crate::engine::profiles::store;

const API: &str = "https://api.modrinth.com/v2";
/// Новая Fabric API работает со старыми модами, а старая с новыми — нет: точную версию из зависимости не берём
const FABRIC_API: &str = "P7dR8mSH";
const MAX_SELECTED: usize = 150;
/// Сколько id помещаем в один запрос, чтобы адрес не вышел слишком длинным
const BATCH: usize = 100;
const PARALLEL: usize = 4;

type CmdResult<T> = Result<T, String>;

#[derive(Deserialize, Clone)]
struct Project {
    id: String,
    slug: String,
    title: String,
    project_type: String,
    #[serde(default)]
    icon_url: Option<String>,
}

/// Что уже загружено с Modrinth. None — спрашивали, но такого нет.
#[derive(Default)]
struct Catalog {
    /// По id; ненайденные — под тем именем, под которым спрашивали
    projects: HashMap<String, Option<Project>>,
    /// Совместимые версии проекта
    versions: HashMap<String, Vec<MrVersion>>,
    /// Точные версии, которых требуют зависимости
    exact: HashMap<String, Option<MrVersion>>,
}

impl Catalog {
    /// Проект по id или короткому имени из адреса
    fn find(&self, key: &str) -> Option<Option<&Project>> {
        if let Some(p) = self.projects.get(key) {
            return Some(p.as_ref());
        }
        self.projects.values().flatten().find(|p| p.slug == key).map(Some)
    }
}

#[derive(Default, Debug, PartialEq)]
struct Need {
    projects: Vec<String>,
    versions: Vec<String>,
    exact: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlannedMod {
    pub(super) project_id: String,
    pub(super) version_id: String,
    pub(super) title: String,
    pub(super) icon_url: Option<String>,
    pub(super) version_number: String,
    pub(super) version_type: String,
    pub(super) size: u64,
    /// Игрок не выбирал — добавили сами
    pub(super) dependency: bool,
    /// Каким модам из списка он нужен
    pub(super) required_by: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RejectedMod {
    /// То, что прислал мастер: id или короткое имя
    pub(super) key: String,
    pub(super) title: String,
    pub(super) reason: String,
}

#[derive(Serialize, Debug, Default)]
pub struct Plan {
    pub(super) mods: Vec<PlannedMod>,
    pub(super) rejected: Vec<RejectedMod>,
}

enum Step {
    Need(Need),
    Ready(Plan),
}

fn push_new(list: &mut Vec<String>, value: &str) {
    if !list.iter().any(|v| v == value) {
        list.push(value.to_string());
    }
}

fn fits(version: &MrVersion, game: &str, loaders: &[String]) -> bool {
    version.file().is_some()
        && version.game_versions.iter().any(|g| g == game)
        && version.loaders.iter().any(|l| loaders.contains(l))
}

/// Один обход выбранных модов и их зависимостей
#[derive(Default)]
struct Walk {
    order: Vec<String>,
    chosen: HashMap<String, MrVersion>,
    needs: HashMap<String, Vec<String>>,
    /// Не подошли: id → причина
    bad: HashMap<String, String>,
}

fn resolve(cat: &Catalog, game: &str, loader: &str, selected: &[String]) -> Result<Step> {
    let loaders = loaders_of(Some(loader), "mod")?;
    let target = format!("{} {game}", loader_title(loader));
    // Точные версии, которых требуют другие моды: они важнее «самой новой»
    let mut pins: HashMap<String, MrVersion> = HashMap::new();
    let mut walk = Walk::default();

    // Точная версия может поменять зависимости уже пройденного мода — тогда обходим заново
    for _ in 0..10 {
        walk = Walk::default();
        let mut need = Need::default();
        let mut pins_changed = false;
        let mut seen = HashSet::new();
        let mut queue: VecDeque<String> = selected.iter().cloned().collect();
        while let Some(key) = queue.pop_front() {
            let project = match cat.find(&key) {
                None => {
                    push_new(&mut need.projects, &key);
                    continue;
                }
                Some(None) => {
                    walk.bad.insert(key, "Такого мода больше нет на Modrinth".into());
                    continue;
                }
                Some(Some(p)) => p,
            };
            if !seen.insert(project.id.clone()) {
                continue;
            }
            if project.project_type != "mod" {
                walk.bad.insert(project.id.clone(), "Это не мод".into());
                continue;
            }
            let Some(versions) = cat.versions.get(&project.id) else {
                push_new(&mut need.versions, &project.id);
                continue;
            };
            let Some(version) = pins.get(&project.id).or_else(|| pick_best(versions)).cloned() else {
                walk.bad.insert(project.id.clone(), format!("Нет версии для {target}"));
                continue;
            };

            let mut needs = Vec::new();
            for dep in version.dependencies.iter().filter(|d| d.dependency_type == "required") {
                let mut dep_project = dep.project_id.clone();
                if let Some(id) = &dep.version_id {
                    match cat.exact.get(id) {
                        None => {
                            push_new(&mut need.exact, id);
                            continue;
                        }
                        Some(Some(v)) => {
                            dep_project = Some(v.project_id.clone());
                            let newer = pins.get(&v.project_id).is_none_or(|old| v.date_published > old.date_published);
                            if v.project_id != FABRIC_API && fits(v, game, &loaders) && newer {
                                pins.insert(v.project_id.clone(), v.clone());
                                pins_changed = true;
                            }
                        }
                        Some(None) => {}
                    }
                }
                if let Some(id) = dep_project {
                    push_new(&mut needs, &id);
                    queue.push_back(id);
                }
            }
            // Medieval 2.0.6 (Forge 1.20.1) loads AutoConfig's ConfigData at startup.
            if project.id == "xtbCwT29" && version.id == "yQaNbV2y"
                && !needs.iter().any(|id| id == "9s6osm5g")
            {
                needs.push("9s6osm5g".into());
                queue.push_back("9s6osm5g".into());
            }
            walk.order.push(project.id.clone());
            walk.needs.insert(project.id.clone(), needs);
            walk.chosen.insert(project.id.clone(), version);
        }
        if need != Need::default() {
            return Ok(Step::Need(need));
        }
        if !pins_changed {
            break;
        }
    }

    let title = |id: &str| match cat.find(id) {
        Some(Some(p)) => p.title.clone(),
        _ => id.to_string(),
    };

    // Мод без обязательной зависимости не ставим (решение владельца), и так дальше по цепочке
    loop {
        let found: Vec<(String, String)> = walk
            .order
            .iter()
            .filter(|id| !walk.bad.contains_key(*id))
            .filter_map(|id| {
                let missing = walk.needs[id].iter().find(|d| walk.bad.contains_key(*d))?;
                let reason = match cat.find(missing) {
                    Some(Some(p)) => format!("Ему нужен мод «{}», а он не подходит для {target}", p.title),
                    _ => "Ему нужен другой мод, которого больше нет на Modrinth".into(),
                };
                Some((id.clone(), reason))
            })
            .collect();
        if found.is_empty() {
            break;
        }
        walk.bad.extend(found);
    }

    let mut plan = Plan::default();
    let mut picked = Vec::new();
    let mut rejected = HashSet::new();
    for key in selected {
        let id = match cat.find(key) {
            Some(Some(p)) => p.id.clone(),
            _ => key.clone(),
        };
        if let Some(reason) = walk.bad.get(&id) {
            if rejected.insert(id.clone()) {
                plan.rejected.push(RejectedMod { key: key.clone(), title: title(&id), reason: reason.clone() });
            }
        } else {
            push_new(&mut picked, &id);
        }
    }
    // Зависимости отвергнутых модов не нужны: идём только от подошедших
    let mut all = picked.clone();
    let mut i = 0;
    while i < all.len() {
        for dep in walk.needs[&all[i]].clone() {
            push_new(&mut all, &dep);
        }
        i += 1;
    }
    for id in &all {
        let version = &walk.chosen[id];
        plan.mods.push(PlannedMod {
            project_id: id.clone(),
            version_id: version.id.clone(),
            title: title(id),
            icon_url: cat.find(id).flatten().and_then(|p| p.icon_url.clone()),
            version_number: version.version_number.clone(),
            version_type: version.version_type.clone(),
            size: version.file().map(|f| f.size).unwrap_or(0),
            dependency: !picked.contains(id),
            required_by: all.iter().filter(|p| *p != id && walk.needs[*p].contains(id)).map(|p| title(p)).collect(),
        });
    }
    Ok(Step::Ready(plan))
}

fn loader_title(loader: &str) -> &str {
    match loader {
        "fabric" => "Fabric",
        "quilt" => "Quilt",
        "forge" => "Forge",
        "neoforge" => "NeoForge",
        other => other,
    }
}

/// Много объектов одним запросом: `projects` или `versions`
pub(super) async fn fetch_many<T: serde::de::DeserializeOwned>(http: &HttpClient, what: &str, ids: &[String]) -> Result<Vec<T>> {
    let mut out = Vec::new();
    for chunk in ids.chunks(BATCH) {
        let url = format!("{API}/{what}?ids={}", urlencoding::encode(&serde_json::to_string(chunk)?));
        out.extend(http.get_json::<Vec<T>>(&url).await.context("Нет связи с каталогом модов Modrinth")?);
    }
    Ok(out)
}

async fn load(http: &HttpClient, cat: &mut Catalog, need: Need, game: &str, loaders: &[String]) -> Result<()> {
    if !need.projects.is_empty() {
        for p in fetch_many::<Project>(http, "projects", &need.projects).await? {
            cat.projects.insert(p.id.clone(), Some(p));
        }
        for key in need.projects {
            if cat.find(&key).is_none() {
                cat.projects.insert(key, None);
            }
        }
    }
    if !need.exact.is_empty() {
        for v in fetch_many::<MrVersion>(http, "versions", &need.exact).await? {
            cat.exact.insert(v.id.clone(), Some(v));
        }
        for id in need.exact {
            cat.exact.entry(id).or_insert(None);
        }
    }
    // Пакетного запроса «версии нескольких проектов под эту игру» у Modrinth нет
    let mut lists = futures::stream::iter(need.versions)
        .map(|id| {
            let (http, game, loaders) = (http.clone(), game.to_string(), loaders.to_vec());
            async move {
                let list = versions_for(&http, &id, &game, &loaders).await;
                (id, list)
            }
        })
        .buffer_unordered(8);
    while let Some((id, list)) = lists.next().await {
        let mut list = list.context("Нет связи с каталогом модов Modrinth")?;
        list.retain(|v| v.file().is_some());
        cat.versions.insert(id, list);
    }
    Ok(())
}

pub(super) async fn make_plan(http: &HttpClient, game: &str, loader: &str, selected: &[String]) -> Result<Plan> {
    if selected.len() > MAX_SELECTED {
        bail!("За один раз можно выбрать не больше {MAX_SELECTED} модов");
    }
    let loaders = loaders_of(Some(loader), "mod")?;
    let mut cat = Catalog::default();
    // Каждый круг что-то догружает; предел — страховка от бесконечной цепочки
    for _ in 0..40 {
        match resolve(&cat, game, loader, selected)? {
            Step::Ready(plan) => return Ok(plan),
            Step::Need(need) => load(http, &mut cat, need, game, &loaders).await?,
        }
    }
    bail!("Слишком длинная цепочка зависимостей — уберите часть модов")
}

/// Подобрать моды для будущей сборки: версии, обязательные зависимости и то, что не подошло
#[command]
pub async fn studio_plan(
    http: State<'_, HttpClient>,
    game_version: String,
    loader: String,
    project_ids: Vec<String>,
) -> CmdResult<Plan> {
    make_plan(http.inner(), &game_version, &loader, &project_ids).await.map_err(err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailedMod {
    version_id: String,
    reason: String,
}

#[derive(Serialize, Default)]
pub struct InstallReport {
    /// id поставленных версий
    installed: Vec<String>,
    failed: Vec<FailedMod>,
}

/// Причина простыми словами; подробности — в логе
pub(super) fn plain_reason(e: &anyhow::Error) -> String {
    let network = e.chain().any(|c| c.is::<reqwest::Error>() || c.is::<NetFault>());
    if network { "Не скачался: нет связи с Modrinth".into() } else { format!("{}", e.root_cause()) }
}

/// Поставить в сборку версии из плана. Что не скачалось — в отчёте; остальное ставится.
#[command]
pub async fn studio_install(
    app: AppHandle,
    http: State<'_, HttpClient>,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    version_ids: Vec<String>,
    job: String,
) -> CmdResult<InstallReport> {
    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err("Сборка сейчас запущена — закройте игру и попробуйте снова".into());
    };
    store::get(&instance_id).map_err(err)?;
    let progress = |label: &str, done: u64, total: u64| emit_pack(&app, &job, label, done, total);
    let pause=super::studio_tools::Pause::start(&job).map_err(err)?;
    install_versions(http.inner(), &instance_id, version_ids, &progress, &pause).await.map_err(err)
}

async fn install_versions(
    http: &HttpClient,
    instance_id: &str,
    version_ids: Vec<String>,
    progress: PackProgress<'_>,
    pause: &super::studio_tools::Pause,
) -> Result<InstallReport> {
    progress("Готовим моды", 0, 1);
    let versions: Vec<MrVersion> = fetch_many(http, "versions", &version_ids).await?;
    let ids: Vec<String> = versions.iter().map(|v| v.project_id.clone()).collect();
    let projects: HashMap<String, Project> = fetch_many::<Project>(http, "projects", &ids)
        .await?
        .into_iter()
        .map(|p| (p.id.clone(), p))
        .collect();

    let mut report = InstallReport::default();
    let mut jobs = Vec::new();
    for id in version_ids {
        let found = versions.iter().find(|v| v.id == id).and_then(|v| Some((v.clone(), projects.get(&v.project_id)?.clone())));
        match found {
            Some(job) => jobs.push(job),
            None => report.failed.push(FailedMod { version_id: id, reason: "Этой версии больше нет на Modrinth".into() }),
        }
    }

    crate::engine::core::diskgate::check(jobs.iter().filter_map(|(v, _)| v.file()).map(|f| f.size).sum())?;

    let total = jobs.len() as u64;
    let mut index = load_index(instance_id);
    let mut downloads = futures::stream::iter(jobs)
        .map(|(version, project)| {
            let (http, instance_id) = (http.clone(), instance_id.to_string());
            async move {
                pause.ready().await;
                let file = download_version(&http, &instance_id, &project.project_type, &version).await;
                (version, project, file)
            }
        })
        .buffer_unordered(PARALLEL);
    let mut done = 0;
    progress("Скачиваем моды", 0, total);
    while let Some((version, project, file)) = downloads.next().await {
        let title = project.title.clone();
        let version_id = version.id.clone();
        // Индекс пишем после каждого мода: если лаунчер закроют, скачанное не потеряется
        let saved = file.and_then(|filename| {
            let entry = IndexEntry {
                project_id: version.project_id,
                title: project.title,
                filename,
                kind: project.project_type,
                icon_url: project.icon_url,
                version_id: Some(version.id),
                version_number: Some(version.version_number),
                version_type: Some(version.version_type),
            };
            record_version(instance_id, &mut index, entry)?;
            save_index(instance_id, &index)
        });
        match saved {
            Ok(()) => report.installed.push(version_id),
            Err(e) => {
                log::warn!("Studio: мод «{title}» не поставлен: {e:#}");
                report.failed.push(FailedMod { version_id, reason: plain_reason(&e) });
            }
        }
        done += 1;
        progress(&title, done, total);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const GAME: &str = "1.21.4";

    fn version(id: &str, project: &str, date: &str, deps: serde_json::Value) -> MrVersion {
        serde_json::from_value(json!({
            "id": id, "project_id": project, "version_number": id, "version_type": "release",
            "date_published": date, "game_versions": [GAME], "loaders": ["fabric"], "dependencies": deps,
            "files": [{ "url": "", "filename": format!("{id}.jar"), "primary": true, "size": 10, "hashes": {} }],
        }))
        .unwrap()
    }

    fn needs(project: &str) -> serde_json::Value {
        json!({ "project_id": project, "dependency_type": "required" })
    }

    fn needs_exact(version: &str) -> serde_json::Value {
        json!({ "version_id": version, "dependency_type": "required" })
    }

    /// Проект id с коротким именем «id-slug» и названием «Мод id»
    fn add(cat: &mut Catalog, id: &str, versions: Vec<MrVersion>) {
        let project = Project {
            id: id.into(),
            slug: format!("{id}-slug"),
            title: format!("Мод {id}"),
            project_type: "mod".into(),
            icon_url: None,
        };
        cat.projects.insert(id.into(), Some(project));
        cat.versions.insert(id.into(), versions);
    }

    fn ready(cat: &Catalog, selected: &[&str]) -> Plan {
        let selected: Vec<String> = selected.iter().map(|s| s.to_string()).collect();
        match resolve(cat, GAME, "fabric", &selected).unwrap() {
            Step::Ready(plan) => plan,
            Step::Need(need) => panic!("не хватает данных: {need:?}"),
        }
    }

    fn picked(plan: &Plan) -> Vec<(&str, bool)> {
        plan.mods.iter().map(|m| (m.version_id.as_str(), m.dependency)).collect()
    }

    #[test]
    fn asks_for_missing_data_first() {
        let mut cat = Catalog::default();
        let Step::Need(need) = resolve(&cat, GAME, "fabric", &["a".into()]).unwrap() else { panic!() };
        assert_eq!(need.projects, ["a"]);
        add(&mut cat, "a", vec![]);
        cat.versions.clear();
        let Step::Need(need) = resolve(&cat, GAME, "fabric", &["a-slug".into()]).unwrap() else { panic!() };
        assert_eq!(need.versions, ["a"]);
        assert!(resolve(&cat, GAME, "vanilla-x", &["a".into()]).is_ok());
    }

    #[test]
    fn medieval_requires_cloth_config_even_without_declared_deps() {
        let mut cat = Catalog::default();
        for (project, id) in [("xtbCwT29", "yQaNbV2y"), ("9s6osm5g", "t8TXrZvZ")] {
            let mut v = version(id, project, "2025-01-01", json!([]));
            v.game_versions = vec!["1.20.1".into()];
            v.loaders = vec!["forge".into()];
            add(&mut cat, project, vec![v]);
        }
        let Step::Ready(plan) = resolve(&cat, "1.20.1", "forge", &["xtbCwT29".into()]).unwrap()
        else { panic!("expected both mods") };
        assert!(picked(&plan).contains(&("t8TXrZvZ", true)));
        assert_eq!(plan.mods.len(), 2);
    }

    #[test]
    fn dependencies_are_added_once() {
        let mut cat = Catalog::default();
        add(&mut cat, "a", vec![version("a1", "a", "1", json!([needs("lib")]))]);
        add(&mut cat, "b", vec![version("b1", "b", "1", json!([needs("lib"), needs("a")]))]);
        add(&mut cat, "lib", vec![version("lib1", "lib", "1", json!([]))]);
        // Один мод выбран дважды: по id и по короткому имени
        let plan = ready(&cat, &["a", "a-slug", "b"]);
        assert_eq!(picked(&plan), [("a1", false), ("b1", false), ("lib1", true)]);
        assert_eq!(plan.mods[2].required_by, ["Мод a", "Мод b"]);
        assert!(plan.rejected.is_empty());
    }

    #[test]
    fn missing_dependency_rejects_the_whole_chain() {
        let mut cat = Catalog::default();
        add(&mut cat, "top", vec![version("t1", "top", "1", json!([needs("mid"), needs("extra")]))]);
        add(&mut cat, "mid", vec![version("m1", "mid", "1", json!([needs("gone")]))]);
        add(&mut cat, "gone", vec![]);
        add(&mut cat, "extra", vec![version("e1", "extra", "1", json!([]))]);
        add(&mut cat, "ok", vec![version("ok1", "ok", "1", json!([]))]);
        cat.projects.insert("deleted".into(), None);
        let plan = ready(&cat, &["top", "ok", "gone", "deleted"]);
        // «extra» нужен был только отвергнутому моду — его тоже не ставим
        assert_eq!(picked(&plan), [("ok1", false)]);
        let reasons: Vec<&str> = plan.rejected.iter().map(|r| r.reason.as_str()).collect();
        assert_eq!(
            reasons,
            [
                "Ему нужен мод «Мод mid», а он не подходит для Fabric 1.21.4",
                "Нет версии для Fabric 1.21.4",
                "Такого мода больше нет на Modrinth",
            ]
        );
    }

    #[test]
    fn cycles_do_not_hang() {
        let mut cat = Catalog::default();
        add(&mut cat, "a", vec![version("a1", "a", "1", json!([needs("b")]))]);
        add(&mut cat, "b", vec![version("b1", "b", "1", json!([needs("a")]))]);
        assert_eq!(picked(&ready(&cat, &["a"])), [("a1", false), ("b1", true)]);
    }

    #[test]
    fn exact_dependency_version_wins_but_must_fit() {
        let mut cat = Catalog::default();
        let old = version("s1", "sodium", "1", json!([needs("lib")]));
        add(&mut cat, "sodium", vec![version("s2", "sodium", "2", json!([])), old.clone()]);
        add(&mut cat, "lib", vec![version("lib1", "lib", "1", json!([]))]);
        add(&mut cat, "iris", vec![version("i1", "iris", "1", json!([needs_exact("s1")]))]);
        cat.exact.insert("s1".into(), Some(old.clone()));
        // Iris просит именно старый Sodium, а тому нужна библиотека
        assert_eq!(picked(&ready(&cat, &["sodium", "iris"])), [("s1", false), ("i1", false), ("lib1", true)]);

        // Точная версия от другой игры не подходит — берём обычную
        let mut foreign = old;
        foreign.game_versions = vec!["1.16.5".into()];
        cat.exact.insert("s1".into(), Some(foreign));
        assert_eq!(picked(&ready(&cat, &["iris"])), [("i1", false), ("s2", true)]);
    }

    #[test]
    fn fabric_api_is_always_the_newest() {
        let mut cat = Catalog::default();
        let old = version("f1", FABRIC_API, "1", json!([]));
        add(&mut cat, FABRIC_API, vec![version("f2", FABRIC_API, "2", json!([])), old.clone()]);
        add(&mut cat, "a", vec![version("a1", "a", "1", json!([needs_exact("f1")]))]);
        cat.exact.insert("f1".into(), Some(old));
        assert_eq!(picked(&ready(&cat, &["a"])), [("a1", false), ("f2", true)]);
    }

    /// Настоящее скачивание по плану во временную папку:
    /// `HYTPOTCHI_HOME=<пустая папка> cargo test --lib live_install -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "ходит в интернет, нужна HYTPOTCHI_HOME"]
    async fn live_install() {
        assert!(std::env::var("HYTPOTCHI_HOME").is_ok(), "без HYTPOTCHI_HOME тест писал бы в папку игрока");
        let http = HttpClient::new().unwrap();
        let inst = store::create("Проверка", GAME, Some("fabric".into()), 2048, None).unwrap();
        let mods = |id: &str| {
            let dir = crate::engine::core::paths::instance_mods_dir(id).unwrap();
            let mut names: Vec<String> =
                std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        };
        let plan = make_plan(&http, GAME, "fabric", &["sodium".into(), "appleskin".into()]).await.unwrap();
        let mut ids: Vec<String> = plan.mods.iter().map(|m| m.version_id.clone()).collect();
        ids.push("AAAAAAAA".into());
        let report = install_versions(&http, &inst.id, ids, &|label, done, total| println!("{label} {done}/{total}"), &crate::commands::studio_tools::Pause::start("test").unwrap()).await.unwrap();
        println!("{:?}", mods(&inst.id));
        assert_eq!(report.installed.len(), 3, "Sodium, AppleSkin и Fabric API");
        assert_eq!(report.failed.len(), 1);
        assert_eq!(mods(&inst.id).len(), 3);
        assert_eq!(load_index(&inst.id).entries.len(), 3);

        // Обычная установка из каталога видит моды мастера и не ставит зависимости второй раз
        let mut index = load_index(&inst.id);
        let added = super::super::content::install_project(&http, &inst, &mut index, "mouse-tweaks", 0).await.unwrap();
        println!("{added:?} {:?}", mods(&inst.id));
        assert_eq!(added.len(), 1);
        assert_eq!(mods(&inst.id).len(), 4);
    }

    /// Живая проверка подбора на Modrinth: `cargo test --lib live_plan -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "ходит в интернет"]
    async fn live_plan() {
        let http = HttpClient::new().unwrap();
        for (loader, game) in [("fabric", "1.21.1"), ("fabric", "1.21.4"), ("forge", "1.20.1"), ("neoforge", "1.21.1")] {
            let selected: Vec<String> = [
                "sodium", "iris", "embeddium", "lithium", "entityculling", "jei", "xaeros-minimap", "terralith", "tectonic",
                "biomes-o-plenty", "net-takogo-moda-xyz",
            ]
            .iter()
            .map(|s| s.to_string())
            .collect();
            let plan = make_plan(&http, game, loader, &selected).await.unwrap();
            println!("== {loader} {game}");
            for m in &plan.mods {
                println!("  {} {}{}", m.title, m.version_number, if m.dependency { format!(" ← {:?}", m.required_by) } else { String::new() });
            }
            for r in &plan.rejected {
                println!("  ✗ {}: {}", r.title, r.reason);
            }
            assert!(plan.mods.iter().any(|m| m.dependency));
        }
    }
}

/// Что поставил набор с CurseForge
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PresetReport {
    /// Названия добавленных модов
    added: Vec<String>,
    /// Мод уже был в сборке — ничего не делали
    already: bool,
}

/// FTB Quests уже лежит в mods/ (в том числе выключенный)
fn has_ftb_quests(mods: &std::path::Path) -> bool {
    std::fs::read_dir(mods).into_iter().flatten().flatten().any(|e| {
        let name = e.file_name().to_string_lossy().to_lowercase();
        (name.ends_with(".jar") || name.ends_with(".jar.disabled"))
            && (name.starts_with("ftb-quests") || name.starts_with("ftbquests"))
    })
}

/// Имя файла с CurseForge без путей и странных символов
fn safe_jar_name(name: &str) -> Option<&str> {
    let ok = name.len() <= 160
        && name.to_lowercase().ends_with(".jar")
        && !name.starts_with('.')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || "._+- ".contains(c));
    ok.then_some(name)
}

fn loader_for_preset(loader: Option<&str>) -> Result<&'static str> {
    match loader.map(str::to_lowercase).as_deref() {
        Some("forge") => Ok("forge"),
        Some("neoforge") => Ok("neoforge"),
        Some("fabric") => Ok("fabric"),
        Some("quilt") => Ok("quilt"),
        _ => bail!("Для квестов FTB нужен загрузчик Forge, NeoForge или Fabric. Смените загрузчик в настройках сборки"),
    }
}

/// Поставить готовый набор с CurseForge (сейчас — FTB Quests с обязательными зависимостями).
/// Файлы подбирает сервер Hytpotchi; лаунчер сверяет размер и SHA-1 перед записью.
#[command]
pub async fn studio_add_preset(
    http: State<'_, HttpClient>,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    preset: String,
) -> CmdResult<PresetReport> {
    add_preset(http.inner(), &watcher, &instance_id, &preset).await.map_err(err)
}

async fn add_preset(http: &HttpClient, watcher: &GameWatcher, instance_id: &str, preset: &str) -> Result<PresetReport> {
    use sha1::{Digest, Sha1};
    anyhow::ensure!(preset == "ftb-quests", "Неизвестный набор модов");
    let inst = store::get(instance_id)?;
    let loader = loader_for_preset(inst.loader.as_deref())?;
    let mods = crate::engine::core::paths::instance_mods_dir(instance_id)?;
    if has_ftb_quests(&mods) {
        return Ok(PresetReport { added: vec![], already: true });
    }
    let Some(_guard) = watcher.begin_prepare(instance_id) else {
        bail!("Сборка сейчас запущена — закройте игру, и FTB Quests добавится");
    };
    let reply = crate::engine::accounts::hytpotchi::post(
        http,
        "/api/studio/curseforge",
        None,
        serde_json::json!({ "preset": preset, "game": inst.game_version, "loader": loader }),
    )
    .await?;
    let files = reply["files"].as_array().context("Сервер не прислал список файлов")?;
    std::fs::create_dir_all(&mods)?;
    let present: HashSet<String> = {
        let dir = mods.clone();
        tokio::task::spawn_blocking(move || {
            std::fs::read_dir(&dir).into_iter().flatten().flatten()
                .filter(|e| e.file_name().to_string_lossy().ends_with(".jar"))
                .filter_map(|e| crate::engine::friends::files::hashes(&e.path()).ok().map(|h| h.0.to_lowercase()))
                .collect()
        })
        .await?
    };
    let mut wanted = Vec::new();
    for f in files {
        let (Some(title), Some(name), Some(size), Some(sha1), Some(url)) =
            (f["title"].as_str(), f["fileName"].as_str(), f["size"].as_u64(), f["sha1"].as_str(), f["url"].as_str())
        else {
            bail!("Сервер прислал неполные данные о файле");
        };
        let name = safe_jar_name(name).context("Недопустимое имя файла с CurseForge")?;
        anyhow::ensure!(crate::engine::friends::pack::trusted_cf_url(url), "Недоверенная ссылка CurseForge");
        anyhow::ensure!(size > 0 && size <= 256 << 20, "Слишком большой файл {name}");
        if present.contains(&sha1.to_lowercase()) {
            continue;
        }
        wanted.push((title.to_string(), name.to_string(), size, sha1.to_lowercase(), url.to_string()));
    }
    crate::engine::core::diskgate::check(wanted.iter().map(|w| w.2).sum())?;
    let mut report = PresetReport::default();
    // The server lists the root first. Install it last so a failed dependency can be retried.
    for (title, name, size, sha1, url) in wanted.into_iter().rev() {
        let bytes = http.client.get(crate::engine::core::mirror::curseforge_url(&url)).send().await
            .with_context(|| format!("Не скачался {title}: нет связи с CurseForge"))?
            .error_for_status()?
            .bytes().await?;
        anyhow::ensure!(bytes.len() as u64 == size, "{title}: размер не совпал с CurseForge");
        anyhow::ensure!(format!("{:x}", Sha1::digest(&bytes)) == sha1, "{title}: файл повреждён при скачивании");
        let target = mods.join(&name);
        let mut part = tempfile::NamedTempFile::new_in(&mods)?;
        std::io::Write::write_all(&mut part, &bytes)?;
        part.persist_noclobber(&target).with_context(|| format!("Не удалось добавить {name} без замены существующего файла"))?;
        report.added.push(title);
    }
    Ok(report)
}

#[cfg(test)]
mod preset_tests {
    use super::*;

    #[test]
    fn ftb_quests_detection_and_names() -> Result<()> {
        let dir = tempfile::tempdir()?;
        assert!(!has_ftb_quests(dir.path()));
        std::fs::write(dir.path().join("ftb-library-forge-2001.2.13.jar"), "x")?;
        assert!(!has_ftb_quests(dir.path()));
        std::fs::write(dir.path().join("ftb-quests-forge-2001.4.22.jar.disabled"), "x")?;
        assert!(has_ftb_quests(dir.path()));
        assert_eq!(safe_jar_name("ftb-quests-forge-2001.4.22.jar"), Some("ftb-quests-forge-2001.4.22.jar"));
        for bad in ["../evil.jar", "a/b.jar", "a\\b.jar", ".hidden.jar", "mod.zip", "мод.jar"] {
            assert_eq!(safe_jar_name(bad), None, "{bad}");
        }
        assert_eq!(loader_for_preset(Some("Forge"))?, "forge");
        assert_eq!(loader_for_preset(Some("quilt"))?, "quilt");
        assert!(loader_for_preset(None).is_err());
        assert!(loader_for_preset(Some("vanilla")).is_err());
        Ok(())
    }
}
