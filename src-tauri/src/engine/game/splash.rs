//! Заставка Hytpotchi вместо логотипа Mojang на экране загрузки — без мода.
//!
//! Игра берёт логотип из своего же jar (`assets/minecraft/textures/gui/title/mojangstudios.png`, с 1.16).
//! Лаунчер один раз делает рядом копию jar клиента, где эта картинка заменена нашей, и запускает игру с
//! копией (оригинал не трогаем — его проверяет «Починить»). Работает в ванили, Fabric и Quilt; Forge и
//! NeoForge берут игру из своих файлов — там заставку ставит мод косметики (Forge 1.20.1).
//! Тёмный фон загрузки — настройка игры `darkMojangStudiosBackground` (с 1.17), её ставим в options.txt.
//!
//! Картинка — та же, что в моде (`mods/cosmetics/splash/Splash.java` рисует её): верх — левая половина
//! надписи, низ — правая.

use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

const LOGO: &str = "assets/minecraft/textures/gui/title/mojangstudios.png";
const PNG: &[u8] = include_bytes!("../../../../mods/cosmetics/src/client/resources/assets/hytpotchi_cosmetics/textures/splash.png");
/// Поменяли картинку — увеличить, и копии jar пересоберутся
const REV: u32 = 1;

fn patched_path(original: &Path) -> PathBuf {
    let stem = original.file_stem().and_then(|s| s.to_str()).unwrap_or("client");
    original.with_file_name(format!("{stem}-hytpotchi{REV}.jar"))
}

fn modified(p: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(p).ok()?.modified().ok()
}

/// Jar клиента с нашей заставкой. None — в этой версии нет такого логотипа (до 1.16)
pub fn patched_jar(original: &Path) -> Result<Option<PathBuf>> {
    let out = patched_path(original);
    // Уже есть и не старше оригинала (оригинал могли перекачать «Починить»)
    if let (Some(o), Some(p)) = (modified(original), modified(&out)) {
        if p >= o {
            return Ok(Some(out));
        }
    }
    let file = std::fs::File::open(original).context("нет jar клиента")?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file))?;
    if zip.by_name(LOGO).is_err() {
        return Ok(None);
    }
    let tmp = out.with_extension("jar.tmp");
    {
        let mut w = zip::ZipWriter::new(std::io::BufWriter::new(std::fs::File::create(&tmp)?));
        for i in 0..zip.len() {
            let entry = zip.by_index_raw(i)?;
            let name = entry.name().to_string();
            // Подпись jar: после замены файла она бы не сошлась
            let upper = name.to_uppercase();
            if upper.starts_with("META-INF/")
                && (upper.ends_with(".SF") || upper.ends_with(".RSA") || upper.ends_with(".DSA") || upper.ends_with(".EC"))
            {
                continue;
            }
            if name == LOGO {
                drop(entry);
                w.start_file(LOGO, zip::write::FileOptions::default().compression_method(zip::CompressionMethod::Stored))?;
                w.write_all(PNG)?;
            } else {
                w.raw_copy_file(entry)?;
            }
        }
        w.finish()?.flush()?;
    }
    std::fs::rename(&tmp, &out)?;
    Ok(Some(out))
}

/// Моды, которые сами меняют экран загрузки: с ними нашу заставку не ставим (ни из лаунчера, ни из мода)
const OWN_SPLASH_MODS: &[&str] = &[
    "customsplashscreen",
    "custom-splash-screen",
    "custom_splash_screen",
    "drippyloadingscreen",
    "drippy-loading-screen",
    "fancymenu",
    "mod-loading-screen",
    "modloadingscreen",
    "mod_loading_screen",
    "loadingscreen",
    "loading-screen",
    "splashscreen",
    "splash-screen",
    "mojangstudioslogo",
];

/// Своя заставка в сборке: имя мода, который её меняет (включённые моды в папке mods)
pub fn own_splash_mod(mods_dir: &Path) -> Option<String> {
    let entries = std::fs::read_dir(mods_dir).ok()?;
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        if !lower.ends_with(".jar") || lower.starts_with("hytpotchi-cosmetics") {
            continue;
        }
        if OWN_SPLASH_MODS.iter().any(|m| lower.contains(m)) {
            return Some(name);
        }
    }
    None
}

/// Есть ли настройка «тёмный фон загрузки» (появилась в 1.17)
fn has_dark_option(game_version: &str) -> bool {
    let mut it = game_version.split(['.', '-', ' ']);
    match (it.next().and_then(|a| a.parse::<u32>().ok()), it.next().and_then(|b| b.parse::<u32>().ok())) {
        (Some(1), Some(minor)) => minor >= 17,
        (Some(_), _) => true, // 26.x и новее
        _ => true,            // снимки — новые версии
    }
}

/// Тёмный фон экрана загрузки (иначе он красный). Нет options.txt — создаём с одной строкой,
/// остальное игра заполнит сама
pub fn dark_background(game_dir: &Path, game_version: &str) -> Result<()> {
    if !has_dark_option(game_version) {
        return Ok(());
    }
    let path = game_dir.join("options.txt");
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let mut found = false;
    let mut out = String::new();
    for line in text.lines() {
        if line.split_once(':').map(|(k, _)| k) == Some("darkMojangStudiosBackground") {
            found = true;
            out.push_str("darkMojangStudiosBackground:true");
        } else {
            out.push_str(line.trim_end_matches('\r'));
        }
        out.push('\n');
    }
    if !found {
        out.push_str("darkMojangStudiosBackground:true\n");
    }
    if out != text {
        std::fs::create_dir_all(game_dir)?;
        std::fs::write(&path, out)?;
    }
    Ok(())
}

/// Прочитать файл из jar (для проверки)
#[cfg(test)]
fn read_entry(jar: &Path, name: &str) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut zip = zip::ZipArchive::new(std::fs::File::open(jar).ok()?).ok()?;
    let mut e = zip.by_name(name).ok()?;
    let mut v = Vec::new();
    e.read_to_end(&mut v).ok()?;
    Some(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jar(dir: &Path, files: &[(&str, &[u8])]) -> PathBuf {
        let p = dir.join("1.21.4.jar");
        let mut w = zip::ZipWriter::new(std::fs::File::create(&p).unwrap());
        for (n, d) in files {
            w.start_file(*n, zip::write::FileOptions::default()).unwrap();
            w.write_all(d).unwrap();
        }
        w.finish().unwrap();
        p
    }

    #[test]
    fn logo_replaced_signature_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let orig = jar(
            dir.path(),
            &[("net/minecraft/client/main/Main.class", b"class"), (LOGO, b"mojang"), ("META-INF/MOJANGCS.SF", b"sig")],
        );
        let out = patched_jar(&orig).unwrap().unwrap();
        assert_eq!(read_entry(&out, LOGO).unwrap(), PNG);
        assert_eq!(read_entry(&out, "net/minecraft/client/main/Main.class").unwrap(), b"class");
        assert!(read_entry(&out, "META-INF/MOJANGCS.SF").is_none());
        assert_eq!(read_entry(&orig, LOGO).unwrap(), b"mojang", "оригинал не трогаем");
        // Второй раз — та же копия, без пересборки
        assert_eq!(patched_jar(&orig).unwrap().unwrap(), out);
    }

    #[test]
    fn old_versions_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let orig = jar(dir.path(), &[("assets/minecraft/textures/gui/title/mojang.png", b"old")]);
        assert!(patched_jar(&orig).unwrap().is_none());
    }

    #[test]
    fn modpack_with_own_splash() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("sodium-fabric-0.6.jar"), b"").unwrap();
        std::fs::write(dir.path().join("hytpotchi-cosmetics.jar"), b"").unwrap();
        assert_eq!(own_splash_mod(dir.path()), None);
        // Выключенный мод (.disabled) не считается
        std::fs::write(dir.path().join("CustomSplashScreen-1.4.jar.disabled"), b"").unwrap();
        assert_eq!(own_splash_mod(dir.path()), None);
        std::fs::write(dir.path().join("drippyloadingscreen_fabric_3.0.jar"), b"").unwrap();
        assert_eq!(own_splash_mod(dir.path()).as_deref(), Some("drippyloadingscreen_fabric_3.0.jar"));
    }

    #[test]
    fn dark_background_option() {
        let dir = tempfile::tempdir().unwrap();
        dark_background(dir.path(), "1.21.4").unwrap();
        assert_eq!(std::fs::read_to_string(dir.path().join("options.txt")).unwrap(), "darkMojangStudiosBackground:true\n");
        std::fs::write(dir.path().join("options.txt"), "version:1\r\ndarkMojangStudiosBackground:false\r\nlang:ru_ru\r\n").unwrap();
        dark_background(dir.path(), "1.21.4").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("options.txt")).unwrap(),
            "version:1\ndarkMojangStudiosBackground:true\nlang:ru_ru\n"
        );
        let d2 = tempfile::tempdir().unwrap();
        dark_background(d2.path(), "1.16.5").unwrap();
        assert!(!d2.path().join("options.txt").exists(), "в 1.16.5 такой настройки нет");
    }
}
