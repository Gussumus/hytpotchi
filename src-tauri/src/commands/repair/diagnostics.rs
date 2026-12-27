use super::*;
use crate::engine::game::crashcause::{analyze_for, CrashHint};
use serde_json::Value;

pub(super) fn crash(game: &Path, memory: Option<u32>) -> Option<CrashHint> {
    use std::io::{Seek, SeekFrom};
    let latest = game.join("logs/latest.log");
    let reports = std::fs::read_dir(game.join("crash-reports"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "txt"));
    let mut sources: Vec<_> = reports
        .chain([latest.clone()])
        .filter_map(|path| {
            let meta = path.symlink_metadata().ok()?;
            let modified = meta.modified().ok()?;
            (meta.is_file() && modified.elapsed().ok()?.as_secs() < 7 * 86400)
                .then_some((modified, path))
        })
        .collect();
    sources.sort_by_key(|s| s.0);
    let (time, _) = sources.last()?;
    for (date, path) in sources.iter().rev().take(2) {
        if time.duration_since(*date).ok()?.as_secs() > 180 {
            break;
        }
        let mut file = std::fs::File::open(path).ok()?;
        let len = file.metadata().ok()?.len();
        if path == &latest {
            file.seek(SeekFrom::Start(len.saturating_sub(262144)))
                .ok()?;
        }
        let mut bytes = Vec::new();
        file.take(262144).read_to_end(&mut bytes).ok()?;
        let text = String::from_utf8_lossy(&bytes);
        if path == &latest
            && !["ERROR", "FATAL", "Exception", "Error:", "Incompatible mods"]
                .iter()
                .any(|s| text.contains(s))
        {
            continue;
        }
        if let Some(hint) = analyze_for(&text, memory) {
            return Some(hint);
        }
    }
    None
}

// Only accept predicates with unambiguous Fabric semantics. An unsupported
// expression is not evidence for removing a mod.
fn matches_version(rule: &Value, version: &str) -> bool {
    if let Some(list) = rule.as_array() {
        return list.iter().any(|x| matches_version(x, version));
    }
    let Some(s) = rule.as_str() else { return false };
    if s.trim().is_empty() {
        return false;
    }
    s.split_whitespace().all(|term| {
        if term == "*" {
            return true;
        }
        if let Some(prefix) = term.strip_suffix(".x").or_else(|| term.strip_suffix(".*")) {
            return version.starts_with(&format!("{prefix}."));
        }
        for op in [">=", "<=", ">", "<"] {
            if let Some(bound) = term.strip_prefix(op) {
                let (Ok(a), Ok(b)) = (
                    semver::Version::parse(version),
                    semver::Version::parse(bound),
                ) else {
                    return false;
                };
                let cmp = a.cmp_precedence(&b);
                return match op {
                    ">=" => !cmp.is_lt(),
                    "<=" => !cmp.is_gt(),
                    ">" => cmp.is_gt(),
                    _ => cmp.is_lt(),
                };
            }
        }
        !version.is_empty() && term.trim_start_matches('=') == version
    })
}

pub(super) fn conflicts(
    metadata: &BTreeMap<String, Value>,
    candidates: &[(String, PathBuf)],
    found: &mut Vec<Found>,
) {
    let mut seen = HashSet::new();
    for (name, path) in candidates {
        let Some(data) = metadata.get(name) else {
            continue;
        };
        let Some(id) = data["id"].as_str() else {
            continue;
        };
        if data["environment"] == "server" {
            continue;
        }
        let mut hits = Vec::new();
        for (other, _) in candidates {
            let Some(target) = metadata.get(other) else {
                continue;
            };
            let Some(key) = target["id"].as_str() else {
                continue;
            };
            if id == key || target["environment"] == "server" {
                continue;
            }
            let version = target["version"].as_str().unwrap_or_default();
            if matches_version(&data["breaks"][key], version) && !seen.contains(&(other, name)) {
                seen.insert((name, other));
                hits.push(other.as_str());
            }
        }
        if hits.is_empty() {
            continue;
        }
        let mut f=Found::new(problem(format!("conflict:{name}:{}",hits.join("|")),"mods",format!("Конфликт модов · {id}"),
          format!("{name} объявляет несовместимость с {}. Можно также вручную подобрать другие версии.",hits.join(", ")),
          &format!("Переместим {name} в резервную папку. Зависимые моды могут перестать работать."),false));
        f.move_files.push(path.clone());
        found.push(f);
    }
}

pub(super) fn malformed(path: &Path) -> bool {
    if !path
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
    {
        return false;
    }
    let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    if !matches!(ext, "json" | "toml") {
        return false;
    }
    let Ok(data) = std::fs::read_to_string(path) else {
        return false;
    };
    let text = data.trim_start_matches('\u{feff}');
    match ext {
        "json" => serde_json::from_str::<Value>(text).is_err_and(|e| e.is_eof()),
        _ => toml::from_str::<toml::Table>(text).is_err(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conflict_is_optional_and_only_matches_installed_versions() {
        let mods = BTreeMap::from([
            (
                "a.jar".into(),
                serde_json::json!({"id":"a","breaks":{"b":["<1.0.0",">=2.0.0 <3.0.0"]}}),
            ),
            (
                "b.jar".into(),
                serde_json::json!({"id":"b","version":"2.1.0"}),
            ),
        ]);
        let jars = vec![
            ("a.jar".into(), "a.jar".into()),
            ("b.jar".into(), "b.jar".into()),
        ];
        let mut found = vec![];
        conflicts(&mods, &jars, &mut found);
        assert_eq!(found.len(), 1);
        assert!(!found[0].problem.recommended);
        assert_eq!(found[0].move_files, [PathBuf::from("a.jar")]);
        assert!(!matches_version(&Value::from(">=2.0.0 <3.0.0"), "3.0.0"));
        assert!(!matches_version(&Value::from("^1.0"), "1.0.1"));
    }
    #[test]
    fn truncated_configs_and_log() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        std::fs::write(&p, "{\"test\":").unwrap();
        assert!(malformed(&p));
        std::fs::write(&p, "{}").unwrap();
        assert!(!malformed(&p));
        std::fs::create_dir(dir.path().join("logs")).unwrap();
        std::fs::write(
            dir.path().join("logs/latest.log"),
            "java.lang.OutOfMemoryError: Java heap space",
        )
        .unwrap();
        assert!(crash(dir.path(), Some(2048)).is_some());
    }
}
