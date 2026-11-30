//! Выбор источника: какой адрес пробовать первым, когда подключать запасной
//! и когда переходить на свежие соединения.
//!
//! Табло помнит недавние неудачи по каждому источнику («Mojang-ресурсы», «BMCLAPI»…).
//! Источник, который недавно зависал или обрывался, уходит в конец очереди; через
//! [`FORGET_AFTER`] без проблем он снова считается здоровым. Логика чистая (время
//! передаётся параметром), чтобы её можно было проверить тестами.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use super::mirror::Source;

/// Через сколько забываем неудачи источника
pub const FORGET_AFTER: Duration = Duration::from_secs(120);
/// Сколько ждём первый источник, прежде чем параллельно запросить мелкий файл с запасного
pub const HEDGE_DELAY: Duration = Duration::from_millis(if cfg!(test) { 300 } else { 2500 });
/// Если источник уже подводил — запасной подключаем почти сразу
pub const HEDGE_DELAY_SICK: Duration = Duration::from_millis(400);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// Соединение «замёрзло»: данных нет дольше тайм-аута
    Stall,
    /// Обрыв, ошибка соединения, 5xx
    Error,
    /// Файл пришёл, но хеш/размер не совпал
    Corrupt,
}

#[derive(Debug, Default, Clone)]
struct Health {
    /// Время последних неудач (храним немного)
    failures: Vec<(Instant, Failure)>,
    last_ok: Option<Instant>,
}

impl Health {
    fn recent(&self, now: Instant) -> impl Iterator<Item = &(Instant, Failure)> {
        self.failures.iter().filter(move |(t, _)| now.duration_since(*t) < FORGET_AFTER)
    }

    /// Штраф: зависание хуже обрыва, битый файл — хуже всего
    fn penalty(&self, now: Instant) -> u32 {
        self.recent(now)
            .map(|(_, f)| match f {
                Failure::Error => 1,
                Failure::Stall => 2,
                Failure::Corrupt => 4,
            })
            .sum()
    }
}

#[derive(Default)]
pub struct Board {
    inner: Mutex<HashMap<&'static str, Health>>,
}

impl Board {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_ok(&self, source: &'static str, now: Instant) {
        let mut map = self.inner.lock();
        let h = map.entry(source).or_default();
        h.last_ok = Some(now);
        // Успех гасит одну старую неудачу: источник «выздоравливает» постепенно
        if !h.failures.is_empty() {
            h.failures.remove(0);
        }
    }

    pub fn record_failure(&self, source: &'static str, kind: Failure, now: Instant) {
        let mut map = self.inner.lock();
        let h = map.entry(source).or_default();
        h.failures.retain(|(t, _)| now.duration_since(*t) < FORGET_AFTER);
        h.failures.push((now, kind));
        if h.failures.len() > 16 {
            h.failures.remove(0);
        }
    }

    pub fn penalty(&self, source: &str, now: Instant) -> u32 {
        self.inner.lock().get(source).map_or(0, |h| h.penalty(now))
    }

    /// Источник недавно зависал — переиспользовать его keep-alive соединения не стоит
    pub fn prefers_fresh_connections(&self, source: &str, now: Instant) -> bool {
        self.inner
            .lock()
            .get(source)
            .is_some_and(|h| h.recent(now).any(|(_, f)| *f == Failure::Stall))
    }

    /// Порядок попыток: по возрастанию штрафа, при равенстве — исходный порядок
    /// (оригинал раньше зеркала)
    pub fn order(&self, mut sources: Vec<Source>, now: Instant) -> Vec<Source> {
        let map = self.inner.lock();
        let pen = |s: &Source| map.get(s.name).map_or(0, |h| h.penalty(now));
        // sort_by_key стабильна
        sources.sort_by_key(|s| pen(s));
        sources
    }

    /// Через сколько подключать запасной источник для мелкого файла
    pub fn hedge_delay(&self, first: &str, now: Instant) -> Duration {
        if self.penalty(first, now) > 0 { HEDGE_DELAY_SICK } else { HEDGE_DELAY }
    }
}

/// Общее табло лаунчера
pub fn board() -> &'static Board {
    static BOARD: once_cell::sync::Lazy<Board> = once_cell::sync::Lazy::new(Board::new);
    &BOARD
}

/// План повторов для крупного файла: по кругу по источникам, всего `attempts` попыток.
/// Первая попытка — у лучшего источника, при неудаче сразу следующий.
pub fn attempt_plan(sources: &[Source], attempts: usize) -> Vec<usize> {
    if sources.is_empty() {
        return Vec::new();
    }
    (0..attempts).map(|i| i % sources.len()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::core::mirror::candidates;

    const ASSET: &str = "https://resources.download.minecraft.net/bd/bdf48ef6b5d0d23bbb02e17d04865216179f510a";

    #[test]
    fn healthy_origin_goes_first() {
        let b = Board::new();
        let now = Instant::now();
        let order = b.order(candidates(ASSET), now);
        assert_eq!(order[0].name, "Mojang-ресурсы");
        assert_eq!(order[1].name, "BMCLAPI");
        assert_eq!(b.hedge_delay(order[0].name, now), HEDGE_DELAY);
        assert!(!b.prefers_fresh_connections("Mojang-ресурсы", now));
    }

    #[test]
    fn stalling_origin_moves_behind_mirror() {
        let b = Board::new();
        let now = Instant::now();
        b.record_failure("Mojang-ресурсы", Failure::Stall, now);
        let order = b.order(candidates(ASSET), now);
        assert_eq!(order[0].name, "BMCLAPI");
        assert!(b.prefers_fresh_connections("Mojang-ресурсы", now));
        assert_eq!(b.hedge_delay("Mojang-ресурсы", now), HEDGE_DELAY_SICK);
    }

    #[test]
    fn failures_are_forgotten() {
        let b = Board::new();
        let then = Instant::now();
        b.record_failure("Mojang-ресурсы", Failure::Stall, then);
        let later = then + FORGET_AFTER + Duration::from_secs(1);
        assert_eq!(b.penalty("Mojang-ресурсы", later), 0);
        assert_eq!(b.order(candidates(ASSET), later)[0].name, "Mojang-ресурсы");
        assert!(!b.prefers_fresh_connections("Mojang-ресурсы", later));
    }

    #[test]
    fn mirror_that_breaks_files_goes_last() {
        let b = Board::new();
        let now = Instant::now();
        b.record_failure("Mojang-ресурсы", Failure::Stall, now);
        b.record_failure("BMCLAPI", Failure::Corrupt, now);
        assert_eq!(b.order(candidates(ASSET), now)[0].name, "Mojang-ресурсы");
    }

    #[test]
    fn success_heals_gradually() {
        let b = Board::new();
        let now = Instant::now();
        b.record_failure("BMCLAPI", Failure::Error, now);
        b.record_failure("BMCLAPI", Failure::Error, now);
        b.record_ok("BMCLAPI", now);
        assert_eq!(b.penalty("BMCLAPI", now), 1);
        b.record_ok("BMCLAPI", now);
        assert_eq!(b.penalty("BMCLAPI", now), 0);
    }

    #[test]
    fn attempts_cycle_through_sources() {
        let c = candidates(ASSET);
        assert_eq!(attempt_plan(&c, 5), vec![0, 1, 0, 1, 0]);
        assert_eq!(attempt_plan(&c[..1], 3), vec![0, 0, 0]);
        assert!(attempt_plan(&[], 3).is_empty());
    }
}
