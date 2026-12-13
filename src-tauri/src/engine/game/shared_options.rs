//! Общие настройки игры во всех сборках (ROADMAP 33).
//!
//! Когда включено, лаунчер после выхода из игры запоминает её options.txt (shared-options.json в
//! каталоге данных), а перед запуском любой сборки переносит туда запомненное. Новая сборка сразу
//! получает клавиши, звук, язык и графику последней сыгранной.
//!
//! Формат options.txt менялся между версиями, поэтому:
//! - между сборками одной версии (1.20.1 и 1.20.4 — одна «1.20») переносим почти всё;
//! - между разными — только строки, которые все версии понимают одинаково (STABLE), язык и клавиши —
//!   с переводом в формат версии (ru_RU ↔ ru_ru, коды клавиш до 1.13 ↔ key.keyboard.* — только совпадающий).
//!
//! В options.txt обязана быть строка `version:` (номер формата). Без неё игра считает файл древним,
//! не может разобрать клавиши `key.keyboard.*` и сбрасывает все настройки на стандартные.

use std::collections::BTreeMap;
use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use crate::engine::core::paths::{app_dir, instance_game_dir};
use crate::engine::profiles::store::Instance;

const FILE: &str = "shared-options.json";

/// Понятные всем версиям одинаково (кроме языка и клавиш — они ниже)
const STABLE: &[&str] = &[
    "guiScale",
    "renderDistance",
    "maxFps",
    "mouseSensitivity",
    "invertYMouse",
    "autoJump",
    "bobView",
    "fullscreen",
    "enableVsync",
    "chatScale",
    "chatOpacity",
    "showSubtitles",
    "touchscreen",
];

/// Своё у каждой сборки: никогда не переносим
const PER_INSTANCE: &[&str] = &[
    "version",
    "resourcePacks",
    "incompatibleResourcePacks",
    "lastServer",
    "tutorialStep",
    "joinedFirstServer",
    "skipMultiplayerWarning",
    "skipRealms32bitWarning",
    "onboardAccessibility",
    "hideBundleTutorial",
    "syncChunkWrites",
    "fullscreenResolution",
    "overrideWidth",
    "overrideHeight",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedOptions {
    /// Версия игры сборки, из которой взяты настройки
    pub game_version: String,
    pub instance_id: String,
    pub instance_name: String,
    /// Когда запомнили (RFC 3339)
    pub at: String,
    /// Строка `version:` из options.txt той сборки (формат настроек)
    #[serde(default)]
    pub data_version: Option<String>,
    pub options: BTreeMap<String, String>,
}

/// Эпоха формата: «1.20» для 1.20.x; новые версии вида 26.1 — «26.1»; снимки — None
fn era(version: &str) -> Option<(u32, u32)> {
    let mut it = version.split(['.', '-', ' ']);
    let a = it.next()?.parse().ok()?;
    let b = it.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    Some((a, b))
}

/// Новый формат клавиш (key.keyboard.*) — с 1.13; неизвестные версии (снимки) считаем новыми
fn named_keys(version: &str) -> bool {
    !matches!(era(version), Some((1, minor)) if minor < 13)
}

/// Язык строчными — с 1.11
fn lower_lang(version: &str) -> bool {
    !matches!(era(version), Some((1, minor)) if minor < 11)
}

pub fn parse(text: &str) -> Vec<(String, String)> {
    text.lines()
        .filter_map(|l| {
            let (k, v) = l.split_once(':')?;
            let k = k.trim();
            (!k.is_empty()).then(|| (k.to_string(), v.trim_end_matches('\r').to_string()))
        })
        .collect()
}

/// Перевести одну строку из версии from в версию to. None — эта версия её не поймёт
fn convert(key: &str, value: &str, from: &str, to: &str) -> Option<String> {
    if PER_INSTANCE.contains(&key) {
        return None;
    }
    if key == "lang" {
        return Some(if lower_lang(to) {
            value.to_lowercase()
        } else {
            match value.split_once('_') {
                Some((a, b)) => format!("{}_{}", a.to_lowercase(), b.to_uppercase()),
                None => value.to_string(),
            }
        });
    }
    if key.starts_with("key_") {
        // Клавиши: только если формат совпадает (число до 1.13, key.keyboard.* после)
        let named = value.starts_with("key.");
        return (named == named_keys(to)).then(|| value.to_string());
    }
    if era(from).is_some() && era(from) == era(to) {
        return Some(value.to_string());
    }
    if STABLE.contains(&key) || key.starts_with("soundCategory_") {
        return Some(value.to_string());
    }
    None
}

/// Перенести запомненное в options.txt: свои строки сборки остаются, общие — заменяются
pub fn merge(target: &str, shared: &SharedOptions, to_version: &str) -> String {
    let mut lines: Vec<(String, String)> = parse(target);
    for (k, v) in &shared.options {
        let Some(v) = convert(k, v, &shared.game_version, to_version) else {
            continue;
        };
        match lines.iter_mut().find(|(lk, _)| lk == k) {
            Some(line) => line.1 = v,
            None => lines.push((k.clone(), v)),
        }
    }
    let mut out = String::new();
    for (k, v) in lines {
        out.push_str(&k);
        out.push(':');
        out.push_str(&v);
        out.push('\n');
    }
    out
}

/// Значение строки `version:` — номер формата настроек
fn data_version(text: &str) -> Option<String> {
    parse(text).into_iter().find(|(k, _)| k == "version").map(|(_, v)| v)
}

/// Готовый options.txt для сборки. Если своей строки `version:` у него нет (сборку ещё не запускали),
/// берём номер формата источника; не знаем и его — клавиши не переносим, чтобы игра не сбросила всё
fn build_file(current: &str, shared: &SharedOptions, to_version: &str, source_version: Option<&str>) -> String {
    let merged = merge(current, shared, to_version);
    if data_version(&merged).is_some() {
        return merged;
    }
    match source_version {
        Some(v) => format!("version:{v}\n{merged}"),
        None => merged.split_inclusive('\n').filter(|l| !l.starts_with("key_")).collect(),
    }
}

pub fn load() -> Option<SharedOptions> {
    let data = std::fs::read(app_dir().ok()?.join(FILE)).ok()?;
    serde_json::from_slice(&data).ok()
}

fn save(shared: &SharedOptions) -> Result<()> {
    let dir = app_dir()?;
    std::fs::create_dir_all(&dir)?;
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec_pretty(shared)?)?;
    std::fs::rename(tmp, dir.join(FILE))?;
    Ok(())
}

/// Запомнить настройки сборки (после выхода из игры). false — у сборки ещё нет options.txt
pub fn capture(instance: &Instance) -> Result<bool> {
    let path = instance_game_dir(&instance.id)?.join("options.txt");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(false);
    };
    let data_version = data_version(&text);
    let options: BTreeMap<String, String> = parse(&text)
        .into_iter()
        .filter(|(k, _)| !PER_INSTANCE.contains(&k.as_str()))
        .collect();
    if options.is_empty() {
        return Ok(false);
    }
    save(&SharedOptions {
        game_version: instance.game_version.clone(),
        instance_id: instance.id.clone(),
        instance_name: instance.name.clone(),
        at: chrono::Utc::now().to_rfc3339(),
        data_version,
        options,
    })?;
    Ok(true)
}

/// Перед запуском: перенести общие настройки в сборку. Some(откуда) — перенесли
pub fn apply(instance: &Instance) -> Result<Option<String>> {
    let Some(shared) = load() else {
        return Ok(None);
    };
    if shared.instance_id == instance.id {
        return Ok(None);
    }
    let dir = instance_game_dir(&instance.id)?;
    // Настройки, запомненные старым лаунчером, номера формата не хранят — берём из сборки-источника
    let source_version = shared.data_version.clone().or_else(|| {
        let file = instance_game_dir(&shared.instance_id).ok()?.join("options.txt");
        data_version(&std::fs::read_to_string(file).ok()?)
    });
    write_options(&dir, &shared, &instance.game_version, source_version.as_deref())?;
    Ok(Some(shared.instance_name))
}

fn write_options(dir: &Path, shared: &SharedOptions, version: &str, source_version: Option<&str>) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join("options.txt");
    let current = std::fs::read_to_string(&path).unwrap_or_default();
    let next = build_file(&current, shared, version, source_version);
    if next != current {
        let tmp = dir.join("options.txt.hyt-tmp");
        std::fs::write(&tmp, &next)?;
        std::fs::rename(tmp, path)?;
    }
    Ok(())
}

/// Включили «Общие настройки»: сразу запоминаем последнюю сыгранную сборку
pub fn capture_latest(instances: &[Instance]) -> Option<SharedOptions> {
    // list() уже отсортирован: последние запущенные — первыми
    for inst in instances.iter().filter(|i| i.last_played.is_some()) {
        if matches!(capture(inst), Ok(true)) {
            return load();
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shared(version: &str, opts: &[(&str, &str)]) -> SharedOptions {
        SharedOptions {
            game_version: version.into(),
            instance_id: "a".into(),
            instance_name: "A".into(),
            at: String::new(),
            data_version: None,
            options: opts.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        }
    }

    #[test]
    fn same_era_copies_almost_everything() {
        let s = shared("1.20.1", &[("fov", "0.25"), ("graphicsMode", "1"), ("key_key.jump", "key.keyboard.space"), ("lang", "ru_ru")]);
        let out = merge("version:3465\nfov:0.0\nresourcePacks:[\"vanilla\"]\n", &s, "1.20.4");
        assert_eq!(
            out,
            "version:3465\nfov:0.25\nresourcePacks:[\"vanilla\"]\ngraphicsMode:1\nkey_key.jump:key.keyboard.space\nlang:ru_ru\n"
        );
    }

    #[test]
    fn other_era_only_stable_lines() {
        let s = shared("1.20.1", &[("fov", "0.25"), ("renderDistance", "8"), ("soundCategory_music", "0.0"), ("key_key.jump", "key.keyboard.space"), ("lang", "ru_ru")]);
        // 1.12: клавиши числами — новые не переносим; язык — ru_RU; fov хранится иначе — не трогаем
        let out = merge("fov:0.0\nkey_key.jump:57\n", &s, "1.12.2");
        assert_eq!(out, "fov:0.0\nkey_key.jump:57\nlang:ru_ru\nrenderDistance:8\nsoundCategory_music:0.0\n");
        // До 1.11 язык — ru_RU
        assert!(merge("", &s, "1.10.2").contains("lang:ru_RU\n"));
        // Новая сборка 26.1 (без options.txt): клавиши того же формата переносим
        let out = merge("", &s, "26.1");
        assert!(out.contains("key_key.jump:key.keyboard.space\n") && out.contains("lang:ru_ru\n") && !out.contains("fov"));
    }

    #[test]
    fn per_instance_lines_never_move() {
        let s = shared("1.20.1", &[("version", "3465"), ("lastServer", "mc.example.org"), ("resourcePacks", "[]")]);
        assert_eq!(merge("version:1343\n", &s, "1.20.1"), "version:1343\n");
    }

    #[test]
    fn new_instance_always_gets_a_format_number() {
        let s = shared("1.20.1", &[("key_key.jump", "key.keyboard.space"), ("lang", "ru_ru")]);
        assert_eq!(build_file("", &s, "1.20.4", Some("3465")), "version:3465\nkey_key.jump:key.keyboard.space\nlang:ru_ru\n");
        // У сборки свой номер формата — он главный
        let own = build_file("version:3700\n", &s, "1.20.4", Some("3465"));
        assert!(own.starts_with("version:3700\n") && !own.contains("3465"));
        // Файл с одной строкой заставки (её пишет лаунчер до первого запуска игры) тоже без номера
        assert!(build_file("darkMojangStudiosBackground:true\n", &s, "1.20.1", Some("3465")).starts_with("version:3465\n"));
        // Номер формата неизвестен — без клавиш, иначе игра сбросит всё
        assert_eq!(build_file("", &s, "1.20.1", None), "lang:ru_ru\n");
    }

    #[test]
    fn capture_remembers_the_format_number() {
        assert_eq!(data_version("version:3465\r\nfov:0.0\r\n"), Some("3465".into()));
        assert_eq!(data_version("fov:0.0\n"), None);
    }

    #[test]
    fn eras() {
        assert_eq!(era("1.20.1"), Some((1, 20)));
        assert_eq!(era("26.1"), Some((26, 1)));
        assert_eq!(era("24w10a"), None);
        assert!(!named_keys("1.12.2") && named_keys("1.13") && named_keys("24w10a"));
        assert!(!lower_lang("1.10.2") && lower_lang("1.11"));
    }
}
