//! Замеры загрузок: сколько файлов, байт и времени ушло на каждый источник,
//! сколько было зависаний и переключений. Итоги пишутся в лог лаунчера строкой
//! «Загрузка [assets]: …», чтобы тестеры могли прислать лог.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// Сколько ждём первые байты ответа (соединение + TLS + заголовки)
pub const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 12 });
/// Сколько терпим тишину посреди потока, прежде чем счесть соединение «замёрзшим»
pub const STALL_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 8 });

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Counters {
    pub files: u64,
    pub bytes: u64,
    /// Суммарное время успешных скачиваний (параллельные складываются)
    pub busy_ms: u64,
    pub stalls: u64,
    pub errors: u64,
    /// Сколько раз файл в итоге пришёл не с первого источника
    pub rescued: u64,
}

impl Counters {
    fn minus(self, o: Counters) -> Counters {
        Counters {
            files: self.files.saturating_sub(o.files),
            bytes: self.bytes.saturating_sub(o.bytes),
            busy_ms: self.busy_ms.saturating_sub(o.busy_ms),
            stalls: self.stalls.saturating_sub(o.stalls),
            errors: self.errors.saturating_sub(o.errors),
            rescued: self.rescued.saturating_sub(o.rescued),
        }
    }

    fn is_empty(&self) -> bool {
        *self == Counters::default()
    }
}

#[derive(Default)]
pub struct Meter {
    by_source: Mutex<BTreeMap<&'static str, Counters>>,
}

impl Meter {
    pub fn ok(&self, source: &'static str, bytes: u64, took: Duration, rescued: bool) {
        let mut m = self.by_source.lock();
        let c = m.entry(source).or_default();
        c.files += 1;
        c.bytes += bytes;
        c.busy_ms += took.as_millis() as u64;
        c.rescued += rescued as u64;
    }

    pub fn stall(&self, source: &'static str) {
        self.by_source.lock().entry(source).or_default().stalls += 1;
    }

    pub fn error(&self, source: &'static str) {
        self.by_source.lock().entry(source).or_default().errors += 1;
    }

    pub fn snapshot(&self) -> BTreeMap<&'static str, Counters> {
        self.by_source.lock().clone()
    }
}

pub fn meter() -> &'static Meter {
    static METER: once_cell::sync::Lazy<Meter> = once_cell::sync::Lazy::new(Meter::default);
    &METER
}

/// Отрезок работы (этап установки): итог считается как разница счётчиков
pub struct Span {
    stage: String,
    started: Instant,
    before: BTreeMap<&'static str, Counters>,
}

impl Span {
    pub fn start(stage: impl Into<String>) -> Self {
        Self { stage: stage.into(), started: Instant::now(), before: meter().snapshot() }
    }

    /// Записать итог в лог (если что-то качалось)
    pub fn finish(self, files_total: u64) {
        let after = meter().snapshot();
        let delta: Vec<(&'static str, Counters)> = after
            .into_iter()
            .map(|(k, v)| (k, v.minus(self.before.get(k).copied().unwrap_or_default())))
            .filter(|(_, c)| !c.is_empty())
            .collect();
        if delta.is_empty() {
            log::info!("Загрузка [{}]: всё уже скачано ({files_total} файлов)", self.stage);
            return;
        }
        log::info!("{}", summary(&self.stage, files_total, self.started.elapsed(), &delta));
    }
}

pub fn mb(bytes: u64) -> String {
    format!("{:.1} МБ", bytes as f64 / 1_048_576.0)
}

pub fn speed(bytes: u64, took: Duration) -> String {
    let secs = took.as_secs_f64().max(0.001);
    let bps = bytes as f64 / secs;
    if bps >= 1_048_576.0 {
        format!("{:.1} МБ/с", bps / 1_048_576.0)
    } else {
        format!("{:.0} КБ/с", bps / 1024.0)
    }
}

/// «Загрузка [assets]: 3402 файлов за 41.2 с (5.1 МБ/с). Mojang-ресурсы: 3390 ф., 210.0 МБ, зависаний 4; BMCLAPI: 12 ф., …»
pub fn summary(stage: &str, files_total: u64, wall: Duration, per_source: &[(&'static str, Counters)]) -> String {
    let bytes: u64 = per_source.iter().map(|(_, c)| c.bytes).sum();
    let files: u64 = per_source.iter().map(|(_, c)| c.files).sum();
    let mut line = format!(
        "Загрузка [{stage}]: скачано {files} из {files_total} файлов, {} за {:.1} с ({})",
        mb(bytes),
        wall.as_secs_f64(),
        speed(bytes, wall)
    );
    for (name, c) in per_source {
        line.push_str(&format!("; {name}: {} ф., {}", c.files, mb(c.bytes)));
        if c.busy_ms > 0 && c.files > 0 {
            line.push_str(&format!(", в среднем {} мс/файл", c.busy_ms / c.files));
        }
        if c.stalls > 0 {
            line.push_str(&format!(", зависаний {}", c.stalls));
        }
        if c.errors > 0 {
            line.push_str(&format!(", ошибок {}", c.errors));
        }
        if c.rescued > 0 {
            line.push_str(&format!(", спасено переключением {}", c.rescued));
        }
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_mentions_sources_and_problems() {
        let s = summary(
            "assets",
            100,
            Duration::from_secs(10),
            &[
                ("Mojang-ресурсы", Counters { files: 90, bytes: 9 * 1_048_576, busy_ms: 9000, stalls: 3, errors: 0, rescued: 0 }),
                ("BMCLAPI", Counters { files: 10, bytes: 1_048_576, busy_ms: 2000, stalls: 0, errors: 1, rescued: 3 }),
            ],
        );
        assert!(s.contains("скачано 100 из 100"), "{s}");
        assert!(s.contains("10.0 МБ"), "{s}");
        assert!(s.contains("1.0 МБ/с"), "{s}");
        assert!(s.contains("Mojang-ресурсы: 90 ф."), "{s}");
        assert!(s.contains("зависаний 3"), "{s}");
        assert!(s.contains("спасено переключением 3"), "{s}");
    }

    #[test]
    fn speed_units() {
        assert_eq!(speed(512 * 1024, Duration::from_secs(1)), "512 КБ/с");
        assert_eq!(speed(3 * 1_048_576, Duration::from_secs(1)), "3.0 МБ/с");
    }
}
