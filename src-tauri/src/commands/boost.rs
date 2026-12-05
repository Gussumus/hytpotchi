//! «Ускорить игру» (ROADMAP 31): одной кнопкой поставить проверенные моды оптимизации под
//! версию и загрузчик сборки и подобрать память. Всё, что поменяли, записываем в
//! `<сборка>/speedup-backup.json` — «Вернуть как было» убирает ровно это.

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
}

const SODIUM: Candidate = Candidate { slug: "sodium", about: "Новый движок отрисовки — обычно FPS вырастает в 2–3 раза", renderer: true };
const EMBEDDIUM: Candidate = Candidate { slug: "embeddium", about: "Движок отрисовки как Sodium, но для Forge — заметно больше FPS", renderer: true };
const LITHIUM: Candidate = Candidate { slug: "lithium", about: "Ускоряет мир: мобов, механизмы, физику — меньше лагов", renderer: false };
const FERRITE: Candidate = Candidate { slug: "ferrite-core", about: "Игра занимает меньше памяти — реже подвисает", renderer: false };
const MODERNFIX: Candidate = Candidate { slug: "modernfix", about: "Быстрее запуск и меньше памяти, особенно в больших сборках", renderer: false };
const CULLING: Candidate = Candidate { slug: "entityculling", about: "Не рисует мобов и сундуки за стенами — больше FPS", renderer: false };
const IMMEDIATELY: Candidate = Candidate { slug: "immediatelyfast", about: "Быстрее рисует интерфейс, текст и карты", renderer: false };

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
const RENDERER_MARKERS: &[&str] = &["optifine", "optifabric", "sodium", "embeddium", "rubidium", "magnesium"];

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
             Здесь можно подобрать только память."
                .to_string(),
        );
    } else {
        mods = plan_mods(&http, &instance, &list, &files).await.map_err(err)?;
    }

    let adding = mods.iter().filter(|m| m.status == "add").count();
    let mod_count = files.len() + adding;
    Ok(SpeedupPlan {
        unsupported,
        mods,
        mod_count,
        memory: SpeedupMemory {
            current_mb: instance.memory_mb,
            suggested_mb: suggest_memory(mod_count, instance.memory_mb, total),
            total_mb: total,
        },
        can_undo,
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
}

/// Поставить выбранные моды и выставить память. Прежнее состояние запоминаем для отката.
#[command]
pub async fn speedup_apply(
    http: State<'_, HttpClient>,
    watcher: State<'_, GameWatcher>,
    instance_id: String,
    project_ids: Vec<String>,
    memory_mb: Option<u32>,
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

    if let Some(mb) = memory_mb.filter(|mb| (512..=65536).contains(mb) && *mb != instance.memory_mb) {
        if backup.memory_mb.is_none() {
            backup.memory_mb = Some(instance.memory_mb);
        }
        instance.memory_mb = mb;
        store::save(&instance).map_err(err)?;
    }

    if backup.memory_mb.is_some() || !backup.added_files.is_empty() {
        if backup.at.is_empty() {
            backup.at = chrono::Local::now().to_rfc3339();
        }
        let path = backup_path(&instance_id).map_err(err)?;
        std::fs::write(path, serde_json::to_vec_pretty(&backup).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    Ok(SpeedupResult { installed, failed, memory_mb: instance.memory_mb })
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
    let dir = instance_mods_dir(&instance_id).map_err(err)?;
    let mut removed = 0;
    for f in &backup.added_files {
        // Имя из нашего же файла, но всё равно не выходим за пределы mods
        if f.contains(['/', '\\']) || f.contains("..") {
            continue;
        }
        for name in [f.clone(), format!("{f}.disabled")] {
            if std::fs::remove_file(dir.join(&name)).is_ok() {
                removed += 1;
            }
        }
    }
    let mut index = load_index(&instance_id);
    index.entries.retain(|k, _| !backup.added_projects.contains(k));
    save_index(&instance_id, &index).map_err(err)?;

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
    use super::suggest_memory;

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
