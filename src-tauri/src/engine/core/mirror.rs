//! Зеркала для загрузок: куда ещё можно сходить за тем же файлом.
//!
//! У части российских провайдеров долгие соединения к зарубежным CDN «замерзают»
//! (проходит несколько килобайт, потом тишина). Поэтому для файлов Mojang, Forge,
//! Fabric, NeoForge и Java есть запасные адреса:
//!
//! - **BMCLAPI** (bmclapi2.bangbang93.com) — открытое зеркало Mojang/Forge/Fabric/NeoForge.
//!   Условие использования: указать источник в интерфейсе (см. «Настройки → Источники загрузок»).
//! - **TUNA** (mirrors.tuna.tsinghua.edu.cn) — зеркало сборок Java Adoptium.
//!
//! Зеркало используется **только** для файлов, у которых известен хеш (SHA-1/SHA-256):
//! что бы ни прислало зеркало, файл без совпадения хеша не сохранится. Это решает
//! вызывающий код (`HttpClient`), здесь — только адреса.

/// Корень BMCLAPI
pub const BMCLAPI: &str = "https://bmclapi2.bangbang93.com";
/// Зеркало Adoptium
pub const TUNA_ADOPTIUM: &str = "https://mirrors.tuna.tsinghua.edu.cn/Adoptium";

/// Один адрес, откуда можно скачать файл
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub url: String,
    /// Короткое имя для логов и статистики: «Mojang», «BMCLAPI», «Modrinth»…
    pub name: &'static str,
    pub mirror: bool,
}

impl Source {
    pub fn origin(url: &str) -> Self {
        Self { url: url.to_string(), name: origin_name(url), mirror: false }
    }
}

/// Два хоста CDN CurseForge с одинаковыми путями файлов
pub const CF_EDGE: &str = "https://edge.forgecdn.net/files/";
pub const CF_MEDIA: &str = "https://mediafilez.forgecdn.net/files/";

/// Ссылка CurseForge на рабочем хосте (edge.forgecdn.net отвечает 404)
pub fn curseforge_url(url: &str) -> String {
    url.strip_prefix(CF_EDGE).map_or_else(|| url.to_string(), |rest| format!("{CF_MEDIA}{rest}"))
}

/// Правила «префикс оригинала → префикс на BMCLAPI»
const BMCL_RULES: &[(&str, &str)] = &[
    ("https://piston-meta.mojang.com/", "/"),
    ("https://launchermeta.mojang.com/", "/"),
    ("https://piston-data.mojang.com/", "/"),
    ("https://launcher.mojang.com/", "/"),
    ("https://resources.download.minecraft.net/", "/assets/"),
    ("https://libraries.minecraft.net/", "/maven/"),
    ("https://maven.minecraftforge.net/", "/maven/"),
    ("https://files.minecraftforge.net/maven/", "/maven/"),
    ("https://maven.fabricmc.net/", "/maven/"),
    ("https://meta.fabricmc.net/", "/fabric-meta/"),
    ("https://maven.neoforged.net/releases/net/neoforged/", "/maven/net/neoforged/"),
];

/// Зеркала выключены переменной окружения `HYTPOTCHI_NO_MIRRORS=1`
pub fn mirrors_disabled() -> bool {
    std::env::var("HYTPOTCHI_NO_MIRRORS").is_ok_and(|v| !v.is_empty() && v != "0")
}

/// Все известные адреса файла: сначала оригинал, потом зеркала
pub fn candidates(url: &str) -> Vec<Source> {
    // CurseForge отдаёт ссылки на edge.forgecdn.net, но этот хост отвечает 404,
    // а те же файлы лежат на mediafilez.forgecdn.net. Сначала рабочий хост, edge — запасной.
    if let Some(rest) = url.strip_prefix(CF_EDGE) {
        return vec![
            Source { url: format!("{CF_MEDIA}{rest}"), name: "CurseForge", mirror: false },
            Source { url: url.to_string(), name: "CurseForge edge", mirror: false },
        ];
    }
    if let Some(rest) = url.strip_prefix(CF_MEDIA) {
        return vec![
            Source::origin(url),
            Source { url: format!("{CF_EDGE}{rest}"), name: "CurseForge edge", mirror: false },
        ];
    }
    let mut out = vec![Source::origin(url)];
    if let Some(m) = bmclapi_url(url) {
        out.push(Source { url: m, name: "BMCLAPI", mirror: true });
    }
    if let Some(m) = tuna_adoptium_url(url) {
        out.push(Source { url: m, name: "TUNA", mirror: true });
    }
    out
}

/// Адрес на BMCLAPI или None, если файл там не зеркалируется
pub fn bmclapi_url(url: &str) -> Option<String> {
    BMCL_RULES.iter().find_map(|(from, to)| {
        url.strip_prefix(from).map(|rest| format!("{BMCLAPI}{to}{rest}"))
    })
}

/// github.com/adoptium/temurin21-binaries/releases/download/<tag>/OpenJDK21U-jre_x64_windows_hotspot_….zip
/// → mirrors.tuna.tsinghua.edu.cn/Adoptium/21/jre/x64/windows/OpenJDK21U-jre_x64_windows_hotspot_….zip
pub fn tuna_adoptium_url(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://github.com/adoptium/temurin")?;
    let (major, rest) = rest.split_once("-binaries/releases/download/")?;
    if major.is_empty() || !major.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let file = rest.rsplit('/').next()?;
    // OpenJDK21U-jre_x64_windows_hotspot_21.0.5_11.zip
    let tail = file.strip_prefix(&format!("OpenJDK{major}U-"))?;
    let mut parts = tail.split('_');
    let image = parts.next()?;
    let arch = parts.next()?;
    let os = parts.next()?;
    let ok = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    if !(ok(image) && ok(arch) && ok(os)) || parts.next() != Some("hotspot") {
        return None;
    }
    Some(format!("{TUNA_ADOPTIUM}/{major}/{image}/{arch}/{os}/{file}"))
}

/// Имя источника по адресу — для логов
pub fn origin_name(url: &str) -> &'static str {
    let host = url
        .split("://")
        .nth(1)
        .and_then(|r| r.split(['/', ':', '?']).next())
        .unwrap_or("");
    match host {
        h if h.ends_with("mojang.com") => "Mojang",
        "resources.download.minecraft.net" => "Mojang-ресурсы",
        "libraries.minecraft.net" => "Mojang-библиотеки",
        h if h.ends_with("minecraftforge.net") => "Forge",
        h if h.ends_with("fabricmc.net") => "Fabric",
        h if h.ends_with("neoforged.net") => "NeoForge",
        h if h.ends_with("quiltmc.org") => "Quilt",
        h if h.ends_with("modrinth.com") => "Modrinth",
        h if h.ends_with("forgecdn.net") || h.ends_with("curseforge.com") => "CurseForge",
        h if h.ends_with("adoptium.net") => "Adoptium",
        "github.com" | "objects.githubusercontent.com" => "GitHub",
        h if h.ends_with("bangbang93.com") => "BMCLAPI",
        h if h.ends_with("tsinghua.edu.cn") => "TUNA",
        _ => "другой",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mojang_urls_map_to_bmclapi() {
        assert_eq!(
            bmclapi_url("https://piston-data.mojang.com/v1/objects/30c7/client.jar").as_deref(),
            Some("https://bmclapi2.bangbang93.com/v1/objects/30c7/client.jar")
        );
        assert_eq!(
            bmclapi_url("https://resources.download.minecraft.net/bd/bdf48e").as_deref(),
            Some("https://bmclapi2.bangbang93.com/assets/bd/bdf48e")
        );
        assert_eq!(
            bmclapi_url("https://libraries.minecraft.net/com/mojang/brigadier/1.0.18/brigadier-1.0.18.jar").as_deref(),
            Some("https://bmclapi2.bangbang93.com/maven/com/mojang/brigadier/1.0.18/brigadier-1.0.18.jar")
        );
        assert_eq!(
            bmclapi_url("https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.77/x.jar").as_deref(),
            Some("https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/21.1.77/x.jar")
        );
    }

    #[test]
    fn unknown_hosts_have_no_mirror() {
        let c = candidates("https://cdn.modrinth.com/data/AANobbMI/versions/x/sodium.jar");
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].name, "Modrinth");
        assert!(!c[0].mirror);
        // Похожий, но чужой домен не должен совпасть
        assert!(bmclapi_url("https://libraries.minecraft.net.evil.com/x").is_none());
        assert!(bmclapi_url("http://libraries.minecraft.net/x").is_none());
    }

    #[test]
    fn curseforge_edge_falls_back_to_working_host_first() {
        let c = candidates("https://edge.forgecdn.net/files/7243/862/Pack%20-%202.0.zip");
        assert_eq!(c[0].url, "https://mediafilez.forgecdn.net/files/7243/862/Pack%20-%202.0.zip");
        assert_eq!(c[1].url, "https://edge.forgecdn.net/files/7243/862/Pack%20-%202.0.zip");
        let m = candidates("https://mediafilez.forgecdn.net/files/1/2/a.jar");
        assert_eq!(m[0].url, "https://mediafilez.forgecdn.net/files/1/2/a.jar");
        assert_eq!(m.len(), 2);
        assert_eq!(curseforge_url("https://edge.forgecdn.net/files/1/2/a.jar"), "https://mediafilez.forgecdn.net/files/1/2/a.jar");
        assert_eq!(curseforge_url("https://cdn.modrinth.com/x.jar"), "https://cdn.modrinth.com/x.jar");
    }

    #[test]
    fn origin_goes_first() {
        let c = candidates("https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.16.9/fabric-loader-0.16.9.jar");
        assert_eq!(c.len(), 2);
        assert!(!c[0].mirror && c[0].name == "Fabric");
        assert!(c[1].mirror && c[1].name == "BMCLAPI");
    }

    #[test]
    fn adoptium_maps_to_tuna() {
        let url = "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip";
        assert_eq!(
            tuna_adoptium_url(url).as_deref(),
            Some("https://mirrors.tuna.tsinghua.edu.cn/Adoptium/21/jre/x64/windows/OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip")
        );
        assert!(tuna_adoptium_url("https://github.com/adoptium/temurin21-binaries/releases/download/t/readme.txt").is_none());
        assert!(tuna_adoptium_url("https://github.com/evil/temurin21-binaries/releases/download/t/OpenJDK21U-jre_x64_windows_hotspot_1.zip").is_none());
    }
}
