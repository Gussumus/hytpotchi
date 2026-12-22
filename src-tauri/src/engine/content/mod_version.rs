//! Подходит ли версия мода под условие другого мода.
//!
//! Правила у Fabric и Forge разные, поэтому повторяем их собственные сравнения (VersionPredicateParser из Fabric Loader
//! и ComparableVersion из Maven): приблизительная проверка либо пропускает поломку, либо пугает зря.

use std::cmp::Ordering;

/// Fabric и Quilt: «>=1.20- <1.21», «~0.6», «0.5.x», варианты через «||». None — сравнить нельзя
pub fn fabric(actual: &str, range: &str) -> Option<bool> {
    let options: Vec<_> = range.split("||").map(|r| fits_all(actual, r)).collect();
    if options.contains(&Some(true)) {
        Some(true)
    } else if options.contains(&None) {
        None
    } else {
        Some(false)
    }
}

/// Forge и NeoForge: «[1.20,1.21)», «[1.0],[2.0,)». None — сравнить нельзя
pub fn forge(actual: &str, range: &str) -> Option<bool> {
    let mut rest = range.trim();
    // Номер без скобок — совет, а не условие: загрузчик пускает любую версию
    if !rest.starts_with(['[', '(']) {
        return Some(true);
    }
    if actual.is_empty() {
        return None;
    }
    let actual = maven(actual);
    let mut fits = false;
    while rest.starts_with(['[', '(']) {
        let end = rest.find([']', ')'])?;
        let (lo, hi) = rest[1..end].split_once(',').unwrap_or((&rest[1..end], &rest[1..end]));
        let side = |bound: &str| (!bound.trim().is_empty()).then(|| compare(&actual, &maven(bound.trim())));
        let above = side(lo).is_none_or(|o| o.is_gt() || o.is_eq() && rest.starts_with('['));
        let below = side(hi).is_none_or(|o| o.is_lt() || o.is_eq() && rest[end..].starts_with(']'));
        fits |= above && below;
        rest = rest[end + 1..].trim_start();
        rest = rest.strip_prefix(',').unwrap_or(rest).trim_start();
    }
    rest.is_empty().then_some(fits)
}

/// Новее ли первая версия второй. Непонятную версию считаем старой
pub fn newer(forge: bool, a: &str, b: &str) -> bool {
    if forge {
        return compare(&maven(a), &maven(b)).is_gt();
    }
    match (Numbers::read(a, false), Numbers::read(b, false)) {
        (Some(a), Some(b)) => a.cmp(&b).is_gt(),
        (a, b) => a.is_some() && b.is_none(),
    }
}

/// Версия Fabric: сколько угодно чисел через точку и хвост предварительной версии
struct Numbers {
    parts: Vec<i32>,
    /// На конце «.x»: подходит любое продолжение
    any: bool,
    pre: Option<String>,
}

impl Numbers {
    fn read(text: &str, wildcards: bool) -> Option<Self> {
        let text = text.split('+').next()?;
        let (numbers, pre) = text.split_once('-').map_or((text, None), |(n, p)| (n, Some(p.to_string())));
        let mut out = Self { parts: vec![], any: false, pre };
        for part in numbers.split('.') {
            if wildcards && matches!(part, "x" | "X" | "*") {
                out.any = true;
            } else if out.any || !part.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            } else {
                out.parts.push(part.parse().ok()?);
            }
        }
        let word = |p: &str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        let pre_ok = out.pre.as_deref().is_none_or(|p| !out.any && (p.is_empty() || p.split('.').all(word)));
        (!out.parts.is_empty() && pre_ok).then_some(out)
    }

    fn part(&self, i: usize) -> i32 {
        self.parts.get(i).copied().unwrap_or(0)
    }

    fn cmp(&self, other: &Self) -> Ordering {
        for i in 0..self.parts.len().max(other.parts.len()) {
            let o = self.part(i).cmp(&other.part(i));
            if o.is_ne() {
                return o;
            }
        }
        let (Some(a), Some(b)) = (&self.pre, &other.pre) else {
            // Предварительная версия старше готовой
            return other.pre.is_some().cmp(&self.pre.is_some());
        };
        let number = |s: &str| s == "0" || !s.starts_with('0') && s.bytes().all(|b| b.is_ascii_digit());
        let (mut a, mut b) = (a.split('.').filter(|s| !s.is_empty()), b.split('.').filter(|s| !s.is_empty()));
        loop {
            let o = match (a.next(), b.next()) {
                (None, None) => return Ordering::Equal,
                (Some(x), Some(y)) => match (number(x), number(y)) {
                    (true, true) => x.len().cmp(&y.len()).then_with(|| x.cmp(y)),
                    (false, false) => x.cmp(y),
                    // Числа меньше слов
                    (x, y) => y.cmp(&x),
                },
                (x, y) => x.is_some().cmp(&y.is_some()),
            };
            if o.is_ne() {
                return o;
            }
        }
    }
}

/// Условия через пробел: должны выполняться все
fn fits_all(actual: &str, range: &str) -> Option<bool> {
    let mut result = Some(true);
    for token in range.split_whitespace().filter(|t| *t != "*") {
        let (op, wanted) = [">=", "<=", ">", "<", "=", "~", "^"]
            .into_iter()
            .find_map(|op| token.strip_prefix(op).map(|v| (op, v)))
            .unwrap_or(("=", token));
        match fits_one(actual, op, wanted) {
            Some(true) => {}
            Some(false) => return Some(false),
            None => result = None,
        }
    }
    result
}

fn fits_one(actual: &str, mut op: &'static str, wanted: &str) -> Option<bool> {
    let (Some(a), Some(mut b)) = (Numbers::read(actual, false), Numbers::read(wanted, true)) else {
        // Нестандартные номера загрузчик сравнивает только на равенство
        return (actual == wanted && !matches!(op, "<" | ">")).then_some(true);
    };
    if b.any {
        if op != "=" {
            return None;
        }
        op = if b.parts.len() == 1 { "^" } else { "~" };
        b.pre = Some(String::new());
    }
    let o = a.cmp(&b);
    Some(match op {
        ">=" => o.is_ge(),
        "<=" => o.is_le(),
        ">" => o.is_gt(),
        "<" => o.is_lt(),
        "~" => o.is_ge() && a.part(0) == b.part(0) && a.part(1) == b.part(1),
        "^" => o.is_ge() && a.part(0) == b.part(0),
        _ => o.is_eq(),
    })
}

/// Кусок версии Maven
enum Item {
    /// Число без нулей впереди: ноль — пустая строка, длина не ограничена
    Number(String),
    Word(String),
    /// Всё после дефиса или на стыке цифр и букв
    List(Vec<Item>),
}

fn maven(version: &str) -> Vec<Item> {
    let version = version.to_lowercase();
    let mut levels: Vec<Vec<Item>> = vec![vec![]];
    let (mut start, mut digits) = (0, false);
    let item = |text: &str, digits: bool, before_digit: bool| {
        if digits {
            return Item::Number(text.trim_start_matches('0').into());
        }
        Item::Word(match text {
            "a" if before_digit => "alpha".into(),
            "b" if before_digit => "beta".into(),
            "m" if before_digit => "milestone".into(),
            "ga" | "final" | "release" => String::new(),
            "cr" => "rc".into(),
            _ => text.into(),
        })
    };
    for (i, c) in version.char_indices() {
        let level = levels.last_mut().unwrap();
        if c == '.' || c == '-' {
            level.push(if i == start { Item::Number(String::new()) } else { item(&version[start..i], digits, false) });
            start = i + 1;
            if c == '-' {
                levels.push(vec![]);
            }
            continue;
        }
        if c.is_ascii_digit() != digits && i > start {
            level.push(item(&version[start..i], digits, !digits));
            start = i;
            levels.push(vec![]);
        }
        digits = c.is_ascii_digit();
    }
    if start < version.len() {
        levels.last_mut().unwrap().push(item(&version[start..], digits, false));
    }
    // Нули и «release» на конце ничего не значат: 1.0 — то же, что 1
    let mut tail = vec![];
    while let Some(mut level) = levels.pop() {
        while matches!(level.last(), Some(Item::Number(s) | Item::Word(s)) if s.is_empty()) {
            level.pop();
        }
        if !tail.is_empty() {
            level.push(Item::List(tail));
        }
        tail = level;
    }
    tail
}

/// Место слова в порядке Maven: alpha < beta < milestone < rc < snapshot < выпуск < sp < остальные по алфавиту
fn rank(word: &str) -> (usize, &str) {
    match ["alpha", "beta", "milestone", "rc", "snapshot", "", "sp"].iter().position(|w| *w == word) {
        Some(i) => (i, ""),
        None => (7, word),
    }
}

fn compare(a: &[Item], b: &[Item]) -> Ordering {
    let items = (0..a.len().max(b.len())).map(|i| compare_items(a.get(i), b.get(i)));
    items.into_iter().find(|o| o.is_ne()).unwrap_or(Ordering::Equal)
}

fn compare_items(a: Option<&Item>, b: Option<&Item>) -> Ordering {
    use Item::{List, Number, Word};
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => compare_items(b, a).reverse(),
        (Some(Number(x)), None) => (!x.is_empty()).cmp(&false),
        (Some(Word(x)), None) => rank(x).cmp(&rank("")),
        (Some(List(x)), None) => compare(x, &[]),
        (Some(Number(x)), Some(Number(y))) => x.len().cmp(&y.len()).then_with(|| x.cmp(y)),
        (Some(Word(x)), Some(Word(y))) => rank(x).cmp(&rank(y)),
        (Some(List(x)), Some(List(y))) => compare(x, y),
        // Число новее всего остального, слово — старее: 1.1 > 1-1 > 1-sp
        (Some(Number(_)), Some(_)) | (Some(List(_)), Some(Word(_))) => Ordering::Greater,
        (Some(_), Some(_)) => Ordering::Less,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fabric_rules() {
        for (actual, range, want) in [
            ("2.0.0", ">=1 <3", Some(true)),
            ("1.19", "1.18", Some(false)),
            ("26.3", "~26.3-", Some(true)),
            ("1.20.1", ">=1.20 <1.20.2-", Some(true)),
            ("1.20.2", ">=1.20 <1.20.2-", Some(false)),
            // Предварительная версия — внутри «.x», но раньше готовой
            ("0.5.12-beta.2+mc1.20.1", "0.5.x", Some(true)),
            ("1.8.0-beta.4", ">=1.8.0", Some(false)),
            ("1.8.0-beta.12", ">1.8.0-beta.4", Some(true)),
            // «^» у Fabric держит только первое число, даже для 0.x
            ("0.116.7+1.21.1", "^0.90", Some(true)),
            ("0.6.13+mc1.21.1", "0.6.13", Some(true)),
            ("0.6.0.8", ">=0.6.0.5", Some(true)),
            ("1.21.11", "1.21.9 || 1.21.11", Some(true)),
            ("unknown", "~1.0", None),
            ("unknown", "*", Some(true)),
            ("", ">=1", None),
        ] {
            assert_eq!(fabric(actual, range), want, "{actual} в {range}");
        }
        assert!(newer(false, "0.5.10", "0.5.9") && !newer(false, "x", "0.1"));
    }

    /// Сверка с настоящим кодом загрузчиков. Строки файла: «f|m», версия, условие, ответ загрузчика (1, 0 или x — ошибка)
    /// HYT_PAIRS=<файл.tsv> cargo test --lib same_as_real_loaders -- --ignored --nocapture
    #[test]
    #[ignore = "Нужен файл с ответами загрузчиков в HYT_PAIRS"]
    fn same_as_real_loaders() {
        let text = std::fs::read_to_string(std::env::var("HYT_PAIRS").unwrap()).unwrap();
        let (mut all, mut unsure, mut wrong) = (0, 0, vec![]);
        for line in text.lines() {
            let [kind, actual, range, want] = line.split('\t').collect::<Vec<_>>()[..] else { panic!("{line}") };
            let got = if kind == "m" { forge(actual, range) } else { fabric(actual, range) };
            all += 1;
            match (got, want) {
                (Some(true), "1") | (Some(false), "0") => {}
                (None, _) => unsure += 1,
                _ => wrong.push(line),
            }
        }
        println!("всего {all}, не сравнили {unsure}, разошлись {}: {:#?}", wrong.len(), &wrong[..wrong.len().min(25)]);
        assert!(wrong.is_empty());
    }

    #[test]
    fn forge_rules() {
        for (actual, range, want) in [
            ("1.20.1", "[1.20,1.21)", Some(true)),
            ("1.21", "[1.20,1.21)", Some(false)),
            ("2001.4.22", "2001.4.17", Some(true)),
            ("15.75.0.244", "[15.8.0.11,)", Some(true)),
            ("15.20.0.105", "[15.20.0.106,)", Some(false)),
            ("1.20-2.16.39", "[1.20-2.16.26,]", Some(true)),
            ("1.20-2.16.9", "[1.20-2.16.26,]", Some(false)),
            ("1.20.1-14.4.4", "[1.20.1,)", Some(true)),
            ("4.0-462", "[4.0-461,)", Some(true)),
            ("1.20.1", "[1.19.2],[1.20.1,1.20.2)", Some(true)),
            ("1.20", "[1.19.2],[1.20.1,1.20.2)", Some(false)),
            ("47.4.28", "[46,),", Some(true)),
            ("1.0.0-beta.47", "[1.0.0-beta.18,)", Some(true)),
            ("", "[1,)", None),
            ("1", "[1", None),
        ] {
            assert_eq!(forge(actual, range), want, "{actual} в {range}");
        }
    }
}
