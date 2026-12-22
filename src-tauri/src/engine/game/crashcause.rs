//! Анализ крашей: по логу и crash-report находим вероятную причину и подсказку

use std::path::Path;
use std::time::{Duration, SystemTime};

use serde::Serialize;

/// Сколько ОЗУ предлагаем поставить, если игре не хватило памяти (6 ГБ)
pub const SUGGESTED_MEMORY_MB: u32 = 6144;

/// Одно действие, которое лаунчер предлагает под объяснением
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashAction {
    /// memory — поднять ОЗУ; repair — починить сборку; mods — открыть вкладку модов
    pub kind: &'static str,
    pub label: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashHint {
    pub title: String,
    pub hint: String,
    /// Одно действие-кнопка; None — только объяснение
    pub action: Option<CrashAction>,
}

fn hint(title: &str, text: impl Into<String>, action: Option<CrashAction>) -> Option<CrashHint> {
    Some(CrashHint { title: title.into(), hint: text.into(), action })
}

const ACTION_MEMORY: CrashAction = CrashAction { kind: "memory", label: "Поднять память до 6 ГБ" };
const ACTION_REPAIR: CrashAction = CrashAction { kind: "repair", label: "Починить сборку" };
const ACTION_MODS: CrashAction = CrashAction { kind: "mods", label: "Открыть моды" };

/// Найти мод из имени mixin-конфига: "mixins.sodium.json" / "sodium.mixins.json"
fn mixin_mod(text: &str) -> Option<String> {
    let idx = text.find(".mixins.json").or_else(|| text.find("mixins.json"))?;
    let before = &text[..idx];
    let start = before
        .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.'))
        .map(|i| i + 1)
        .unwrap_or(0);
    let name = before[start..].trim_matches('.').trim_start_matches("mixins.");
    (!name.is_empty()).then(|| name.to_string())
}

/// Текст в одинарных кавычках после ключевого слова: "Replace mod 'Sodium' (sodium) 0.9.3" → ("Sodium", "0.9.3")
fn quoted_mod(line: &str) -> Option<(String, String)> {
    let start = line.find('\'')? + 1;
    let end = start + line[start..].find('\'')?;
    let name = line[start..end].to_string();
    let after = &line[end + 1..];
    let version = after
        .split_whitespace()
        .find(|w| w.chars().next().is_some_and(|c| c.is_ascii_digit()))
        .unwrap_or("")
        .to_string();
    Some((name, version))
}

/// Перевод решения, которое предлагает Fabric Loader, в понятный совет
fn fabric_solution(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    for (i, line) in lines.iter().enumerate() {
        let line = line.trim_start_matches("- ");
        if line.starts_with("Replace mod") {
            if let Some((name, version)) = quoted_mod(line) {
                let wanted = line
                    .split(" with ")
                    .nth(1)
                    .map(|s| s.trim_end_matches(':').replace("any ", "").replace(" version that is compatible with", ""))
                    .unwrap_or_default();
                let with = lines
                    .get(i + 1)
                    .map(|l| l.trim_start_matches("- ").to_string())
                    .filter(|l| !l.is_empty() && !l.starts_with("More details"))
                    .map(|l| format!(" (совместимую с {l})"))
                    .unwrap_or_default();
                return format!(
                    "Замените «{name}» {version} на версию {wanted}{with}. Вкладка «Моды» → кнопка «Версия» у этого мода."
                );
            }
        }
        if line.starts_with("Install mod") {
            if let Some((name, version)) = quoted_mod(line) {
                return format!("Не хватает мода «{name}» {version}. Найдите его в каталоге и установите.");
            }
        }
        if line.starts_with("Remove mod") {
            if let Some((name, _)) = quoted_mod(line) {
                return format!("Удалите или отключите мод «{name}» во вкладке «Моды».");
            }
        }
    }
    "Не хватает зависимости или версии модов несовместимы друг с другом.".into()
}

/// Понятное объяснение причины вылета. `memory_mb` — ОЗУ сборки (None — неизвестно).
/// Возвращает None, если причина не распознана: тогда лаунчер просто предлагает журнал.
pub fn analyze_for(text: &str, memory_mb: Option<u32>) -> Option<CrashHint> {
    let has = |s: &str| text.contains(s);

    // Java не смогла получить память при старте: выделено больше, чем может дать компьютер
    if has("Could not reserve enough space") {
        return hint(
            "Выделено слишком много памяти",
            "Компьютер не может дать игре столько памяти, сколько указано в настройках сборки. Уменьшите её там или закройте другие программы.",
            None,
        );
    }
    if has("java.lang.OutOfMemoryError") {
        // Память уже не мала, а всё равно не хватает — поднимать нечего
        if memory_mb.is_some_and(|mb| mb >= SUGGESTED_MEMORY_MB) {
            return hint(
                "Не хватило памяти",
                "Игре не хватило памяти, даже когда ей выделено 6 ГБ и больше. Закройте браузер и другие тяжёлые программы.",
                None,
            );
        }
        return hint(
            "Не хватило памяти",
            "Игре мало выделенной памяти. Поднимите её до 6 ГБ — этого хватает большинству сборок. Если не поможет, закройте браузер и другие программы.",
            Some(ACTION_MEMORY),
        );
    }
    if has("UnsupportedClassVersionError") || has("Unsupported class file major version") {
        return hint(
            "Игре нужна другая версия Java",
            "Игра или один из модов не подходят к этой версии Java. Обновите мод или временно отключите его во вкладке «Моды».",
            Some(ACTION_MODS),
        );
    }
    if has("Failed to locate library") || has("UnsatisfiedLinkError") {
        return hint(
            "Не загрузились нативные библиотеки",
            "Запустите сборку ещё раз — лаунчер заново распакует нативы. Если не помогло, обновите драйвер видеокарты.",
            Some(ACTION_REPAIR),
        );
    }
    if has("Pixel format not accelerated")
        || has("GLFW error 65542")
        || has("WGL: The driver does not appear to support OpenGL")
        || has("Couldn't set pixel format")
    {
        return hint(
            "Проблема с драйвером видеокарты",
            "Обновите драйвер видеокарты с сайта NVIDIA / AMD / Intel. На ноутбуке выберите дискретную видеокарту для java.exe.",
            None,
        );
    }
    if has("Incompatible mods found") || has("ModResolutionException") || has("requires any version of") {
        return hint("Несовместимые моды", fabric_solution(text), Some(ACTION_MODS));
    }
    if has("Mixin apply failed") || has("MixinApplyError") || has("InvalidMixinException") {
        return match mixin_mod(text) {
            Some(m) => hint(
                "Конфликт модов",
                format!("Мод «{m}» не смог встроиться в игру. Обновите его или временно отключите во вкладке «Моды»."),
                Some(ACTION_MODS),
            ),
            None => hint(
                "Конфликт модов",
                "Один из модов несовместим с версией игры или с другим модом.",
                Some(ACTION_MODS),
            ),
        };
    }
    if has("Duplicate mod") || has("DuplicateModsFoundException") || has("found duplicate mods") {
        return hint(
            "Мод установлен дважды",
            "Удалите повторяющиеся файлы модов во вкладке «Моды».",
            Some(ACTION_MODS),
        );
    }
    let lower = text.to_ascii_lowercase();
    if lower.contains("noclassdeffounderror") || lower.contains("classnotfoundexception") {
        let path = lower.replace('.', "/");
        if path.contains("me/shedaniel/autoconfig/") || path.contains("me/shedaniel/clothconfig") {
            return hint("Не найден класс Cloth Config",
                "Проверьте, установлен ли Cloth Config API для вашей версии Minecraft и загрузчика. Если он уже есть, проверьте его версию.", Some(ACTION_REPAIR));
        }
    }
    for (marker, title) in [
        ("ticking block entity", "Сбой при обновлении блока"),
        ("ticking entity", "Сбой при обновлении сущности"),
        ("exception generating new chunk", "Ошибка генерации чанка"),
        ("error loading saved data", "Ошибка чтения данных мира"),
    ] {
        if lower.lines().any(|line| line.trim().strip_prefix("description:").is_some_and(|s| s.trim() == marker)) {
            return hint(title, "Сохраните копию мира. Во вкладке «Миры» можно восстановить отдельную копию из архива. Проверьте последние изменения модов перед входом.", None);
        }
    }
    if has("net.fabricmc") && has("NoClassDefFoundError") {
        return hint(
            "Не хватает Fabric API или библиотеки",
            "Похоже, моду нужна зависимость (чаще всего Fabric API). Найдите её во вкладке «Моды».",
            Some(ACTION_MODS),
        );
    }
    if has("Exception in server tick loop") {
        return hint(
            "Ошибка в мире",
            "Игра упала при загрузке мира — попробуйте восстановить резервную копию мира.",
            None,
        );
    }
    None
}

/// Без данных о памяти сборки (например, для отчёта о вылете)
pub fn analyze(text: &str) -> Option<CrashHint> {
    analyze_for(text, None)
}

/// Свежий crash-report (созданный в последние пару минут)
pub fn latest_crash_report(game_dir: &Path) -> Option<String> {
    let dir = game_dir.join("crash-reports");
    let newest = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .max_by_key(|(t, _)| *t)?;
    let fresh = SystemTime::now().duration_since(newest.0).unwrap_or_default() < Duration::from_secs(180);
    fresh.then(|| std::fs::read_to_string(newest.1).ok()).flatten()
}

/// Сколько последних символов лога уходит в отчёт
pub const REPORT_LOG_CHARS: usize = 60_000;

/// Убрать из лога личное: путь к папке пользователя Windows и токены из командной строки
pub fn sanitize_log(text: &str, home: Option<&str>) -> String {
    let mut out = text.to_string();
    if let Some(home) = home.filter(|h| h.len() > 3) {
        out = out.replace(home, "~");
        out = out.replace(&home.replace('\\', "/"), "~");
    }
    let mut clean = String::with_capacity(out.len());
    let mut hide_next = false;
    for (i, word) in out.split(' ').enumerate() {
        if i > 0 {
            clean.push(' ');
        }
        let lower = word.to_ascii_lowercase();
        if hide_next {
            clean.push_str("***");
            hide_next = false;
        } else {
            clean.push_str(word);
            hide_next = ["accesstoken", "--uuid", "--xuid", "clientid"].iter().any(|k| lower.contains(k));
        }
    }
    clean
}

/// Последние `max` символов (по границе символа)
pub fn tail_chars(text: &str, max: usize) -> &str {
    let count = text.chars().count();
    if count <= max {
        return text;
    }
    let start = text.char_indices().nth(count - max).map(|(i, _)| i).unwrap_or(0);
    &text[start..]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_hides_personal_bits() {
        let log = r"Loading C:\Users\Ivan\AppData\Roaming\.hytpotchi\x --accessToken eyJabc --uuid 1234 --version 1.20";
        let s = sanitize_log(log, Some(r"C:\Users\Ivan"));
        assert!(!s.contains("Ivan"), "{s}");
        assert!(!s.contains("eyJabc"), "{s}");
        assert!(!s.contains("1234"), "{s}");
        assert!(s.contains("--version 1.20"), "{s}");
        assert_eq!(tail_chars("абвгд", 2), "гд");
        assert_eq!(tail_chars("аб", 5), "аб");
    }

    #[test]
    fn cloth_and_world_crashes() {
        let cause = analyze("java.lang.noclassdeffounderror: me/shedaniel/autoconfig/configdata").unwrap();
        assert_eq!(cause.action.unwrap().kind, "repair");
        assert!(analyze("Description: Ticking block entity").unwrap().title.contains("блока"));
    }

    #[test]
    fn detects_common_crashes() {
        assert_eq!(analyze("java.lang.OutOfMemoryError: Java heap space").unwrap().title, "Не хватило памяти");
        assert!(analyze("UnsatisfiedLinkError: Failed to locate library: lwjgl.dll").is_some());
        let mixin = analyze("Mixin apply failed sodium.mixins.json:features.Foo").unwrap();
        assert!(mixin.hint.contains("sodium"));
        assert!(analyze("all good").is_none());
    }

    #[test]
    fn low_memory_offers_raise_to_6gb() {
        let h = analyze_for("java.lang.OutOfMemoryError: Java heap space", Some(4096)).unwrap();
        assert_eq!(h.title, "Не хватило памяти");
        let a = h.action.expect("действие для мало памяти");
        assert_eq!(a.kind, "memory");
        assert_eq!(a.label, "Поднять память до 6 ГБ");
        assert!(h.hint.contains("6 ГБ"), "{}", h.hint);
        // Без данных о памяти тоже предлагаем поднять
        assert_eq!(analyze("java.lang.OutOfMemoryError: Java heap space").unwrap().action.unwrap().kind, "memory");
    }

    #[test]
    fn enough_memory_gets_no_raise_button() {
        let h = analyze_for("java.lang.OutOfMemoryError", Some(6144)).unwrap();
        assert_eq!(h.title, "Не хватило памяти");
        assert!(h.action.is_none(), "при 6 ГБ и больше кнопки памяти быть не должно");
        assert!(!h.hint.contains("Поднимите"), "{}", h.hint);
    }

    #[test]
    fn too_much_memory_gets_no_raise_button() {
        let h = analyze_for("Could not reserve enough space for object heap", Some(4096)).unwrap();
        assert_eq!(h.title, "Выделено слишком много памяти");
        assert!(h.action.is_none());
    }

    #[test]
    fn wrong_java_opens_mods() {
        let h = analyze("java.lang.UnsupportedClassVersionError: x has been compiled by a more recent version").unwrap();
        assert_eq!(h.title, "Игре нужна другая версия Java");
        assert_eq!(h.action.unwrap().kind, "mods");
        assert_eq!(analyze("Unsupported class file major version 65").unwrap().action.unwrap().kind, "mods");
    }

    #[test]
    fn missing_dependency_and_mixin_open_mods() {
        let mixin = analyze_for("Mixin apply failed sodium.mixins.json:features.Foo", None).unwrap();
        assert_eq!(mixin.action.unwrap().kind, "mods");
        let dup = analyze("Duplicate mod found: sodium").unwrap();
        assert_eq!(dup.action.unwrap().kind, "mods");
        let fabric_api = analyze("net.fabricmc.Foo NoClassDefFoundError").unwrap();
        assert_eq!(fabric_api.title, "Не хватает Fabric API или библиотеки");
        assert_eq!(fabric_api.action.unwrap().label, "Открыть моды");
    }

    #[test]
    fn unknown_crash_has_no_explanation() {
        assert!(analyze_for("Some strange text without known markers", Some(4096)).is_none());
    }

    #[test]
    fn explains_fabric_replace_solution() {
        let log = "Incompatible mods found!\n\
A potential solution has been determined, this may resolve your problem:\n\
\t - Replace mod 'Sodium' (sodium) 0.9.3-beta.5+mc26.3 with any 0.9.x version that is compatible with:\n\
\t\t - iris 1.11.7+mc26.3\n\
More details:";
        let h = analyze(log).unwrap();
        assert_eq!(h.title, "Несовместимые моды");
        assert!(h.hint.contains("«Sodium» 0.9.3-beta.5+mc26.3"), "{}", h.hint);
        assert!(h.hint.contains("0.9.x"), "{}", h.hint);
        assert!(h.hint.contains("iris 1.11.7+mc26.3"), "{}", h.hint);
    }
}
