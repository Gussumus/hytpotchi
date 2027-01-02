//! «Ускорить игру» (ROADMAP 31): одной кнопкой поставить проверенные моды оптимизации под
//! версию и загрузчик сборки и подобрать память. Всё, что поменяли, записываем в
//! `<сборка>/speedup-backup.json` — «Вернуть как было» убирает ровно это.
//!
//! Режимы: «Супер» — все моды и графика на минимум (options.txt), «Среднее» — все моды и мягкие
//! ограничения графики, «Красиво» — только моды, которые не меняют картинку, графику не трогаем.

use std::collections::HashSet;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use tauri::{State, command};

use super::content::{
    compatible_versions, err, identify_unknown, install_project, load_index, loaders_for, save_index,
};
use crate::engine::core::http::HttpClient;
use crate::engine::core::paths::{instance_mods_dir, instance_path};
use crate::engine::game::GameWatcher;
use crate::engine::profiles::store::{self, Instance};

type CmdResult<T> = Result<T, String>;

const API: &str = "https://api.modrinth.com/v2";
const BACKUP: &str = "speedup-backup.json";

/// Мод оптимизации: slug на Modrinth и простое объяснение для игрока
struct Candidate {
    slug: &'static str,
    about: &'static str,
    /// Заменяет движок отрисовки — несовместим с OptiFine и другими такими же модами
    renderer: bool,
    /// Работает незаметно (картинка не меняется) — ставим и в режиме «Красиво»
    quiet: bool,
}

const SODIUM: Candidate = Candidate { slug: "sodium", about: "Новый движок отрисовки — обычно FPS вырастает в 2–3 раза", renderer: true, quiet: false };
const EMBEDDIUM: Candidate = Candidate { slug: "embeddium", about: "Движок отрисовки как Sodium, но для Forge — заметно больше FPS", renderer: true, quiet: false };
const LITHIUM: Candidate = Candidate { slug: "lithium", about: "Ускоряет мир: мобов, механизмы, физику — меньше лагов", renderer: false, quiet: true };
const FERRITE: Candidate = Candidate { slug: "ferrite-core", about: "Игра занимает меньше памяти — реже подвисает", renderer: false, quiet: true };
const MODERNFIX: Candidate = Candidate { slug: "modernfix", about: "Быстрее запуск и меньше памяти, особенно в больших сборках", renderer: false, quiet: true };
const CULLING: Candidate = Candidate { slug: "entityculling", about: "Не рисует мобов и сундуки за стенами — больше FPS", renderer: false, quiet: false };
const IMMEDIATELY: Candidate = Candidate { slug: "immediatelyfast", about: "Быстрее рисует интерфейс, текст и карты", renderer: false, quiet: false };

fn candidates(loader: &str) -> Vec<Candidate> {
    match loader {
        "fabric" | "quilt" => vec![SODIUM, LITHIUM, FERRITE, MODERNFIX, CULLING, IMMEDIATELY],
        "forge" => vec![EMBEDDIUM, FERRITE, MODERNFIX, CULLING, IMMEDIATELY],
        // У NeoForge есть и Sodium (новые версии), и Embeddium (1.20–1.21.1): возьмём что найдётся
        "neoforge" => vec![SODIUM, EMBEDDIUM, LITHIUM, FERRITE, MODERNFIX, CULLING, IMMEDIATELY],
        _ => vec![],
    }
}

/// Файлы, при которых свой движок отрисовки ставить нельзя (или он уже есть)
pub(super) const RENDERER_MARKERS: &[&str] = &["optifine", "optifabric", "sodium", "embeddium", "rubidium", "magnesium"];

/// Режим ускорения
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Super,
    Medium,
    Pretty,
}

impl Mode {
    pub fn parse(s: Option<&str>) -> Mode {
        match s {
            Some("super") => Mode::Super,
            Some("pretty") => Mode::Pretty,
            _ => Mode::Medium,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Mode::Super => "super",
            Mode::Medium => "medium",
            Mode::Pretty => "pretty",
        }
    }
}

/// Режимы, в которые входит мод
fn modes_for(c: &Candidate) -> Vec<String> {
    let mut m = vec![Mode::Super.name().to_string(), Mode::Medium.name().to_string()];
    if c.quiet {
        m.push(Mode::Pretty.name().to_string());
    }
    m
}

/// Как поменять строку options.txt
#[derive(Clone, Copy)]
enum Want {
    /// Не больше
    AtMost(f64),
    /// Не меньше (частицы: больше число — меньше частиц)
    AtLeast(f64),
    /// Вкл/выкл (старые версии хранят часть флагов числами: 0 — выкл)
    Flag(bool),
    /// Слово (облака: false / fast / true); кавычки — как в файле
    Word(&'static str),
}

/// Что меняет режим в настройках игры. Трогаем только строки, которые уже есть в options.txt этой
/// версии, — так у каждой версии меняется только то, что она понимает
fn graphics(mode: Mode) -> &'static [(&'static str, Want)] {
    match mode {
        Mode::Super => &[
            ("renderDistance", Want::AtMost(6.0)),
            ("simulationDistance", Want::AtMost(5.0)),
            ("graphicsMode", Want::AtMost(0.0)),
            ("fancyGraphics", Want::Flag(false)),
            ("particles", Want::AtLeast(2.0)),
            ("ao", Want::Flag(false)),
            ("renderClouds", Want::Word("false")),
            ("clouds", Want::Word("false")),
            ("entityShadows", Want::Flag(false)),
            ("biomeBlendRadius", Want::AtMost(0.0)),
            ("mipmapLevels", Want::AtMost(0.0)),
            ("entityDistanceScaling", Want::AtMost(0.5)),
            ("enableVsync", Want::Flag(false)),
        ],
        Mode::Medium => &[
            ("renderDistance", Want::AtMost(12.0)),
            ("simulationDistance", Want::AtMost(8.0)),
            ("graphicsMode", Want::AtMost(1.0)),
            ("particles", Want::AtLeast(1.0)),
            ("renderClouds", Want::Word("fast")),
            ("clouds", Want::Word("fast")),
            ("biomeBlendRadius", Want::AtMost(2.0)),
        ],
        Mode::Pretty => &[],
    }
}

fn num(v: &str) -> Option<f64> {
    v.trim_matches('"').parse().ok()
}

fn fmt_num(old: &str, n: f64) -> String {
    let s = if old.contains('.') { format!("{n:.1}") } else { format!("{}", n as i64) };
    if old.starts_with('"') { format!("\"{s}\"") } else { s }
}

/// Новое значение строки или None — уже как надо / формат не тот
fn adjust(old: &str, want: Want) -> Option<String> {
    let new = match want {
        Want::AtMost(n) => (num(old)? > n).then(|| fmt_num(old, n))?,
        Want::AtLeast(n) => (num(old)? < n).then(|| fmt_num(old, n))?,
        Want::Flag(b) => match old.trim_matches('"') {
            "true" | "false" => b.to_string(),
            // Старые версии: мягкое освещение 0..2
            v if v.parse::<f64>().is_ok() => if b { (num(v)? == 0.0).then(|| "2".to_string())? } else { "0".to_string() },
            _ => return None,
        },
        Want::Word(w) => {
            if old.starts_with('"') { format!("\"{w}\"") } else { w.to_string() }
        }
    };
    (new != old).then_some(new)
}

/// Строки options.txt, которые поменяет режим: (ключ, было, станет)
pub fn graphics_changes(options: &str, mode: Mode) -> Vec<(String, String, String)> {
    let lines = crate::engine::game::shared_options::parse(options);
    let mut out = Vec::new();
    for (key, want) in graphics(mode) {
        if let Some((_, old)) = lines.iter().find(|(k, _)| k == key) {
            if let Some(new) = adjust(old, *want) {
                out.push((key.to_string(), old.clone(), new));
            }
        }
    }
    out
}

/// Понятное название настройки и значения
fn describe(key: &str, value: &str) -> (String, String) {
    let v = value.trim_matches('"');
    let flag = |v: &str| if v == "true" || (v != "false" && v != "0") { "вкл" } else { "выкл" }.to_string();
    match key {
        "renderDistance" => ("Дальность прорисовки".into(), format!("{v} чанков")),
        "simulationDistance" => ("Дальность симуляции".into(), format!("{v} чанков")),
        "graphicsMode" => ("Графика".into(), match v { "0" => "быстрая", "1" => "детальная", _ => "превосходная" }.into()),
        "fancyGraphics" => ("Графика".into(), if v == "true" { "детальная" } else { "быстрая" }.into()),
        "particles" => ("Частицы".into(), match v { "0" => "все", "1" => "меньше", _ => "минимум" }.into()),
        "ao" => ("Мягкое освещение".into(), flag(v)),
        "renderClouds" | "clouds" => ("Облака".into(), match v { "false" => "выкл", "fast" => "быстрые", _ => "детальные" }.into()),
        "entityShadows" => ("Тени существ".into(), flag(v)),
        "biomeBlendRadius" => ("Смешивание биомов".into(), if v == "0" { "выкл".into() } else { format!("{v}") }),
        "mipmapLevels" => ("MIP-текстуры".into(), if v == "0" { "выкл".into() } else { format!("уровень {v}") }),
        "entityDistanceScaling" => ("Дальность существ".into(), format!("{}%", (num(v).unwrap_or(1.0) * 100.0).round())),
        "enableVsync" => ("Вертикальная синхронизация".into(), flag(v)),
        _ => (key.into(), v.into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedupSetting {
    pub key: String,
    pub label: String,
    pub from: String,
    pub to: String,
}

fn settings_view(options: &str, mode: Mode) -> Vec<SpeedupSetting> {
    graphics_changes(options, mode)
        .into_iter()
        .map(|(key, old, new)| {
            let (label, from) = describe(&key, &old);
            let (_, to) = describe(&key, &new);
            SpeedupSetting { key, label, from, to }
        })
        .collect()
}

fn options_path(instance_id: &str) -> Result<std::path::PathBuf> {
    Ok(crate::engine::core::paths::instance_game_dir(instance_id)?.join("options.txt"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedupMod {
    pub project_id: String,
    pub slug: String,
    pub title: String,
    pub about: String,
    pub icon_url: Option<String>,
    /// add — поставим; have — уже есть; conflict — мешает другой мод; none — нет для этой версии
    pub status: String,
    pub note: Option<String>,
    /// В какие режимы входит: super / medium / pretty
    pub modes: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedupMemory {
    pub current_mb: u32,
    pub suggested_mb: u32,
    pub total_mb: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedupPlan {
    /// Почему моды поставить нельзя (ванильная сборка)
    pub unsupported: Option<String>,
    pub mods: Vec<SpeedupMod>,
    pub mod_count: usize,
    pub memory: SpeedupMemory,
    /// Есть что вернуть («Вернуть как было»)
    pub can_undo: bool,
    /// Что поменяем в настройках игры — по режимам
    pub settings: SpeedupSettings,
    /// В сборку ещё не играли (нет options.txt) — графику настроить пока нельзя
    pub no_options: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedupSettings {
    #[serde(rename = "super")]
    pub super_: Vec<SpeedupSetting>,
    pub medium: Vec<SpeedupSetting>,
    pub pretty: Vec<SpeedupSetting>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Backup {
    /// Память до ускорения (если меняли)
    #[serde(default)]
    memory_mb: Option<u32>,
    /// Проекты Modrinth, которых до ускорения не было (с зависимостями)
    #[serde(default)]
    added_projects: Vec<String>,
    /// Новые файлы в mods
    #[serde(default)]
    added_files: Vec<String>,
    /// Строки options.txt до ускорения (ключ → прежнее значение)
    #[serde(default)]
    options: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    at: String,
}

fn backup_path(instance_id: &str) -> Result<std::path::PathBuf> {
    Ok(instance_path(instance_id)?.join(BACKUP))
}

fn read_backup(instance_id: &str) -> Option<Backup> {
    serde_json::from_slice(&std::fs::read(backup_path(instance_id).ok()?).ok()?).ok()
}

/// Включённые jar в mods
fn mod_files(instance_id: &str) -> Vec<String> {
    let Ok(dir) = instance_mods_dir(instance_id) else { return vec![] };
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.to_lowercase().ends_with(".jar"))
        .collect()
}

fn total_memory_mb() -> u64 {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.total_memory() / 1024 / 1024
}

/// Сколько памяти дать сборке: по числу модов, но не больше половины ОЗУ компьютера.
/// Слишком много тоже плохо — сборщик мусора дольше думает, игра «замирает».
pub fn suggest_memory(mods: usize, current: u32, total_mb: u64) -> u32 {
    let need: u32 = match mods {
        0..=10 => 2048,
        11..=40 => 3072,
        41..=100 => 4096,
        101..=200 => 6144,
        _ => 8192,
    };
    let cap = ((total_mb / 2) / 512 * 512).clamp(1024, 16384) as u32;
    let want = need.min(cap);
    // Уже в разумных пределах — не трогаем
    if current >= want && current <= cap { current } else { want }
}

#[derive(Deserialize)]
struct MrProjectInfo {
    id: String,
    slug: String,
    title: String,
    #[serde(default)]
    icon_url: Option<String>,
}

/// Что поставим и сколько памяти дадим (ничего не меняет)
#[command]
pub async fn speedup_plan(http: State<'_, HttpClient>, instance_id: String) -> CmdResult<SpeedupPlan> {
    let instance = store::get(&instance_id).map_err(err)?;
    let files = mod_files(&instance_id);
    let total = total_memory_mb();
    let can_undo = read_backup(&instance_id).is_some();
    let loader = instance.loader.clone().unwrap_or_default();
    let list = candidates(&loader);

    let mut mods = Vec::new();
    let mut unsupported = None;
    if list.is_empty() {
        unsupported = Some(
            "Ускоряющие моды ставятся только в сборку с загрузчиком (Fabric, Quilt, Forge или NeoForge). \
             Здесь можно подобрать только память и графику."
                .to_string(),
        );
    } else {
        mods = plan_mods(&http, &instance, &list, &files).await.map_err(err)?;
    }

    let adding = mods.iter().filter(|m| m.status == "add").count();
    let mod_count = files.len() + adding;
    let options = std::fs::read_to_string(options_path(&instance_id).map_err(err)?).ok();
    let opts = options.as_deref().unwrap_or("");
    Ok(SpeedupPlan {
        unsupported,
        mods,
        mod_count,
        memory: SpeedupMemory {
            // Память подбирается сама — менять её ускорению незачем
            current_mb: if instance.memory_auto { suggest_memory(mod_count, 0, total) } else { instance.memory_mb },
            suggested_mb: suggest_memory(mod_count, if instance.memory_auto { 0 } else { instance.memory_mb }, total),
            total_mb: total,
        },
        can_undo,
        settings: SpeedupSettings {
            super_: settings_view(opts, Mode::Super),
            medium: settings_view(opts, Mode::Medium),
            pretty: settings_view(opts, Mode::Pretty),
        },
        no_options: options.is_none(),
    })
}

async fn plan_mods(
    http: &HttpClient,
    instance: &Instance,
    list: &[Candidate],
    files: &[String],
) -> Result<Vec<SpeedupMod>> {
    // Опознаём моды, поставленные руками, чтобы не ставить второй раз
    let mut index = load_index(&instance.id);
    if let Err(e) = identify_unknown(http, &instance.id, &mut index).await {
        log::warn!("Ускорение: не удалось опознать моды: {e:#}");
    }
    let _ = save_index(&instance.id, &index);

    let slugs: Vec<&str> = list.iter().map(|c| c.slug).collect();
    let projects: Vec<MrProjectInfo> = http
        .get_json(&format!(
            "{API}/projects?ids={}",
            urlencoding::encode(&serde_json::to_string(&slugs)?)
        ))
        .await
        .map_err(|e| anyhow::anyhow!("Нет связи с каталогом модов Modrinth: {e:#}"))?;

    let lower: Vec<String> = files.iter().map(|f| f.to_lowercase()).collect();
    let renderer_file = lower
        .iter()
        .find(|f| RENDERER_MARKERS.iter().any(|m| f.contains(m)))
        .cloned();
    let loaders = loaders_for(instance, "mod")?;

    let checks = list.iter().map(|c| {
        let p = projects.iter().find(|p| p.slug == c.slug);
        let loaders = loaders.clone();
        async move {
            let p = p?;
            let ok = compatible_versions(http, &p.id, instance, &loaders)
                .await
                .map(|v| !v.is_empty())
                .unwrap_or(false);
            Some((p.id.clone(), ok))
        }
    });
    let available = futures::future::join_all(checks).await;

    let mut out = Vec::new();
    let mut renderer_taken = false;
    for (c, avail) in list.iter().zip(available) {
        let Some(p) = projects.iter().find(|p| p.slug == c.slug) else { continue };
        let ok = avail.map(|a| a.1).unwrap_or(false);
        let have = index.entries.contains_key(&p.id);
        let (status, note) = if have {
            if c.renderer {
                renderer_taken = true;
            }
            ("have", None)
        } else if c.renderer && renderer_taken {
            // Второй движок отрисовки (Embeddium на NeoForge, когда уже ставим Sodium) не нужен
            continue;
        } else if c.renderer && renderer_file.is_some() {
            let f = renderer_file.clone().unwrap_or_default();
            let note = if f.contains("optifine") || f.contains("optifabric") {
                "Стоит OptiFine — вместе с ним не работает. Уберите OptiFine, если хотите больше FPS".to_string()
            } else {
                "Похожий мод уже стоит".to_string()
            };
            renderer_taken = true;
            ("conflict", Some(note))
        } else if !ok {
            if c.renderer {
                continue; // попробуем следующий движок (NeoForge)
            }
            ("none", Some(format!("Нет версии для Minecraft {}", instance.game_version)))
        } else {
            if c.renderer {
                renderer_taken = true;
            }
            ("add", None)
        };
        out.push(SpeedupMod {
            project_id: p.id.clone(),
            slug: p.slug.clone(),
            title: p.title.clone(),
            about: c.about.to_string(),
            icon_url: p.icon_url.clone(),
            status: status.to_string(),
            note,
            modes: modes_for(c),
        });
    }
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedupResult {
    pub installed: Vec<String>,
    pub failed: Vec<String>,
    pub memory_mb: u32,
    /// Сколько настроек графики поменяли
    pub settings_changed: usize,
}

/// Заменить значения строк options.txt (остальное — как было, порядок тот же)
fn set_options<'a>(text: &str, values: impl Iterator<Item = (&'a str, &'a str)>) -> String {
    let values: Vec<(&str, &str)> = values.collect();
    let mut out = String::new();
    for line in text.lines() {
        let key = line.split_once(':').map(|(k, _)| k);
        match key.and_then(|k| values.iter().find(|(vk, _)| *vk == k)) {
            Some((k, v)) => {
                out.push_str(k);
                out.push(':');
                out.push_str(v);
            }
            None => out.push_str(line.trim_end_matches('\r')),
        }
        out.push('\n');
    }
    out
}

/// Поставить выбранные моды и выставить память. Прежнее состояние запоминаем для отката.
#[command]
pub async fn speedup_apply(
    http: State<'_, HttpClient>,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    project_ids: Vec<String>,
    memory_mb: Option<u32>,
    mode: Option<String>,
    graphics: Option<bool>,
) -> CmdResult<SpeedupResult> {
    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err("Сборка сейчас запущена — закройте игру и попробуйте снова".into());
    };
    let mut instance = store::get(&instance_id).map_err(err)?;
    let mut backup = read_backup(&instance_id).unwrap_or_default();

    let mut index = load_index(&instance_id);
    let keys_before: HashSet<String> = index.entries.keys().cloned().collect();
    let files_before: HashSet<String> = mod_files(&instance_id).into_iter().collect();

    let mut installed = Vec::new();
    let mut failed = Vec::new();
    if !project_ids.is_empty() {
        loaders_for(&instance, "mod").map_err(err)?;
    }
    for id in &project_ids {
        match install_project(&http, &instance, &mut index, id, 0).await {
            Ok(names) => installed.extend(names),
            Err(e) => failed.push(format!("{e:#}")),
        }
    }
    save_index(&instance_id, &index).map_err(err)?;

    for key in index.entries.keys() {
        if !keys_before.contains(key) && !backup.added_projects.contains(key) {
            backup.added_projects.push(key.clone());
        }
    }
    for f in mod_files(&instance_id) {
        if !files_before.contains(&f) && !backup.added_files.contains(&f) {
            backup.added_files.push(f);
        }
    }

    if let Some(mb) = memory_mb.filter(|_| !instance.memory_auto).filter(|mb| (512..=65536).contains(mb) && *mb != instance.memory_mb) {
        if backup.memory_mb.is_none() {
            backup.memory_mb = Some(instance.memory_mb);
        }
        instance.memory_mb = mb;
        store::save(&instance).map_err(err)?;
    }

    // Графика по режиму: прежние значения — в резервную копию (только первое, чтобы вернуть исходные)
    let mut settings_changed = 0;
    if graphics.unwrap_or(true) {
        let mode = Mode::parse(mode.as_deref());
        let path = options_path(&instance_id).map_err(err)?;
        if let Ok(text) = std::fs::read_to_string(&path) {
            let changes = graphics_changes(&text, mode);
            if !changes.is_empty() {
                for (k, old, _) in &changes {
                    backup.options.entry(k.clone()).or_insert_with(|| old.clone());
                }
                let next = set_options(&text, changes.iter().map(|(k, _, v)| (k.as_str(), v.as_str())));
                std::fs::write(&path, next).map_err(|e| e.to_string())?;
                settings_changed = changes.len();
            }
        }
    }

    if backup.memory_mb.is_some() || !backup.added_files.is_empty() || !backup.options.is_empty() {
        if backup.at.is_empty() {
            backup.at = chrono::Local::now().to_rfc3339();
        }
        let path = backup_path(&instance_id).map_err(err)?;
        std::fs::write(path, serde_json::to_vec_pretty(&backup).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    Ok(SpeedupResult { installed, failed, memory_mb: instance.memory_mb, settings_changed })
}

/// «Вернуть как было»: убрать поставленные ускорением моды и вернуть память
#[command]
pub async fn speedup_undo(watcher: State<'_, GameWatcher>, instance_id: String) -> CmdResult<u32> {
    let Some(_guard) = watcher.begin_prepare(&instance_id) else {
        return Err("Сборка сейчас запущена — закройте игру и попробуйте снова".into());
    };
    let Some(backup) = read_backup(&instance_id) else {
        return Err("Ускорение в этой сборке не включали — возвращать нечего".into());
    };
    if !backup.added_files.is_empty() && super::shaders::active(&instance_path(&instance_id).map_err(err)?) {
        return Err("Сначала уберите шейдеры: они работают на модах, которые поставило ускорение".into());
    }
    let dir = instance_mods_dir(&instance_id).map_err(err)?;
    let mut removed = 0;
    let mut failure = None;
    for f in &backup.added_files {
        // Имя из нашего же файла, но всё равно не выходим за пределы mods
        if f.contains(['/', '\\']) || f.contains("..") {
            continue;
        }
        for name in [f.clone(), format!("{f}.disabled")] {
            match std::fs::remove_file(dir.join(&name)) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => failure = Some(format!("Не удалось удалить {name}. {e}")),
            }
        }
    }
    let mut index = load_index(&instance_id);
    index.entries.retain(|k, entry| {
        !backup.added_projects.contains(k)
            || dir.join(&entry.filename).try_exists().unwrap_or(true)
            || dir.join(format!("{}.disabled", entry.filename)).try_exists().unwrap_or(true)
    });
    save_index(&instance_id, &index).map_err(err)?;
    if let Some(message) = failure { return Err(message); }

    if !backup.options.is_empty() {
        let path = options_path(&instance_id).map_err(err)?;
        if let Ok(text) = std::fs::read_to_string(&path) {
            let next = set_options(&text, backup.options.iter().map(|(k, v)| (k.as_str(), v.as_str())));
            std::fs::write(&path, next).map_err(|e| e.to_string())?;
        }
    }
    if let Some(mb) = backup.memory_mb {
        let mut instance = store::get(&instance_id).map_err(err)?;
        instance.memory_mb = mb;
        store::save(&instance).map_err(err)?;
    }
    let _ = std::fs::remove_file(backup_path(&instance_id).map_err(err)?);
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes_change_graphics() {
        let modern = "version:3465\nrenderDistance:16\nsimulationDistance:12\ngraphicsMode:2\nparticles:0\nao:true\nrenderClouds:\"true\"\nentityShadows:true\nbiomeBlendRadius:2\nmipmapLevels:4\nentityDistanceScaling:1.0\nenableVsync:true\n";
        let sup = graphics_changes(modern, Mode::Super);
        let get = |c: &Vec<(String, String, String)>, k: &str| c.iter().find(|x| x.0 == k).map(|x| x.2.clone());
        assert_eq!(get(&sup, "renderDistance").as_deref(), Some("6"));
        assert_eq!(get(&sup, "renderClouds").as_deref(), Some("\"false\""));
        assert_eq!(get(&sup, "entityDistanceScaling").as_deref(), Some("0.5"));
        assert_eq!(get(&sup, "ao").as_deref(), Some("false"));
        assert_eq!(sup.len(), 11, "fancyGraphics и clouds в этой версии нет — не трогаем");
        let mid = graphics_changes(modern, Mode::Medium);
        assert_eq!(get(&mid, "renderDistance").as_deref(), Some("12"));
        assert_eq!(get(&mid, "graphicsMode").as_deref(), Some("1"));
        assert_eq!(get(&mid, "biomeBlendRadius"), None, "2 — уже в пределах");
        assert!(graphics_changes(modern, Mode::Pretty).is_empty());
        // Уже низко — не поднимаем
        assert!(graphics_changes("renderDistance:4\n", Mode::Medium).is_empty());
        // Старая версия: мягкое освещение числом, графика флагом
        let old = graphics_changes("ao:2\nfancyGraphics:true\nclouds:true\n", Mode::Super);
        assert_eq!(old.iter().map(|x| x.2.as_str()).collect::<Vec<_>>(), ["false", "0", "false"]);
    }

    #[test]
    fn options_rewritten_in_place() {
        let text = "version:1\r\nrenderDistance:16\r\nlang:ru_ru\r\n";
        assert_eq!(set_options(text, [("renderDistance", "6")].into_iter()), "version:1\nrenderDistance:6\nlang:ru_ru\n");
    }

    #[test]
    fn quiet_mods_only_in_pretty() {
        assert!(!modes_for(&SODIUM).contains(&"pretty".to_string()));
        assert!(modes_for(&LITHIUM).contains(&"pretty".to_string()));
    }

    #[test]
    fn memory_follows_mod_count_and_ram() {
        // Мало модов, 16 ГБ: 2 ГБ
        assert_eq!(suggest_memory(5, 1024, 16384), 2048);
        // Большая сборка, 16 ГБ: 6 ГБ
        assert_eq!(suggest_memory(150, 2048, 16384), 6144);
        // 8 ГБ у компьютера — не больше половины
        assert_eq!(suggest_memory(150, 2048, 8192), 4096);
        // Уже разумно — не трогаем
        assert_eq!(suggest_memory(20, 4096, 16384), 4096);
        // Слишком много (больше половины ОЗУ) — уменьшаем
        assert_eq!(suggest_memory(20, 12288, 16384), 3072);
    }
}
