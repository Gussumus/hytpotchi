//! Заставка Hytpotchi вместо логотипа Mojang на экране загрузки — без мода.
//!
//! Игра берёт логотип из своего же jar (`assets/minecraft/textures/gui/title/mojangstudios.png`, с 1.16).
//! Лаунчер один раз делает рядом копию jar клиента, где эта картинка заменена нашей, и запускает игру с
//! копией (оригинал не трогаем — его проверяет «Починить»). Работает в ванили, Fabric и Quilt; Forge и
//! NeoForge берут игру из своих файлов. Для разных схем Forge см. forge_splash ниже.
//! Тёмный фон загрузки — настройка игры `darkMojangStudiosBackground` (с 1.17), её ставим в options.txt.
//!
//! Картинка — та же, что в моде (`mods/cosmetics/splash/Splash.java` рисует её): верх — левая половина
//! надписи, низ — правая.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

const LOGO: &str = "assets/minecraft/textures/gui/title/mojangstudios.png";
const PNG: &[u8] = include_bytes!("../../../../mods/cosmetics/src/client/resources/assets/hytpotchi_cosmetics/textures/splash.png");
const REV: u32 = 5;

#[derive(Default, serde::Deserialize)]
pub struct Presentation {
    pub intro: bool,
    pub borderless: bool,
    pub scene: String,
    pub custom: bool,
    pub faces: Vec<String>,
}

impl Presentation {
    pub fn decode_faces(&mut self) -> Vec<Vec<u8>> {
        use base64::Engine;
        let encoded = std::mem::take(&mut self.faces);
        if encoded.len() != 6 {
            return Vec::new();
        }
        encoded
            .into_iter()
            .map(|text| {
                if text.len() > 400_000 {
                    return None;
                }
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(text)
                    .ok()?;
                if !bytes.starts_with(
                    b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x01\x00\x00\x00\x01\x00",
                ) {
                    return None;
                }
                Some(bytes)
            })
            .collect::<Option<Vec<_>>>()
            .unwrap_or_default()
    }
}

fn face<'a>(name: &str, faces: &'a [Vec<u8>]) -> Option<&'a [u8]> {
    let n = name
        .strip_prefix("assets/minecraft/textures/gui/title/background/panorama_")?
        .strip_suffix(".png")?;
    if n.len() != 1 {
        return None;
    }
    faces.get(n.parse::<usize>().ok()?).map(Vec::as_slice)
}

const LEGACY: &[u8] = include_bytes!("../../../icons/legacy-splash.png");

/// Vanilla 1.6.4 atv: only the focus-loss branch calls toggleFullscreen()
/// automatically. Keep the F11 handler, offsets, stack heights and frames intact.
fn preserve_fullscreen_164(class: &mut [u8]) -> bool {
    use sha2::{Digest, Sha256};
    if hex::encode(Sha256::digest(&*class))
        != "fc0cf2634bdebd7d9e12ddabf9ed36804b148bddab1e376e6b4dc19beef4232e"
    {
        return false;
    }
    let branch = [
        0xb8, 0x03, 0x43, 0x9a, 0, 14, 0x2a, 0xb4, 0x01, 0x5c, 0x99, 0, 7, 0x2a, 0xb6, 0x02, 0x25,
    ];
    let Some(pos) = class.windows(branch.len()).position(|w| w == branch) else {
        return false;
    };
    // aload_0; getfield fullscreen -> iconst_0; nop; nop; nop
    class[pos + 6..pos + 10].copy_from_slice(&[0x03, 0, 0, 0]);
    true
}

fn texture(name: &str) -> Option<&'static [u8]> {
    match name {
        LOGO => Some(PNG),
        "title/mojang.png" | "assets/minecraft/textures/gui/title/mojang.png" => Some(LEGACY),
        _ => None,
    }
}

fn patched_path(original: &Path) -> PathBuf {
    let stem = original
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("client");
    original.with_file_name(format!("{stem}-hytpotchi{REV}.jar"))
}

fn modified(p: &Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(p).ok()?.modified().ok()
}

#[cfg(test)]
fn valid_logo(path: &Path) -> Result<bool> {
    valid_resources(path, &[])
}
fn valid_resources(path: &Path, faces: &[Vec<u8>]) -> Result<bool> {
    let mut jar = zip::ZipArchive::new(std::io::BufReader::new(std::fs::File::open(path)?))?;
    let mut matched = false;
    let names: Vec<_> = jar
        .file_names()
        .filter(|n| texture(n).is_some() || face(n, faces).is_some())
        .map(str::to_owned)
        .collect();
    for name in names {
        let expected = texture(&name).or_else(|| face(&name, faces)).unwrap();
        let entry = jar.by_name(&name)?;
        if entry.size() != expected.len() as u64 {
            return Ok(false);
        }
        let mut bytes = Vec::with_capacity(expected.len());
        entry
            .take(expected.len() as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes != expected {
            return Ok(false);
        }
        matched = true;
    }
    Ok(matched)
}

/// Jar клиента с нашей заставкой. None — в этой версии нет такого логотипа
pub fn patched_jar(original: &Path) -> Result<Option<PathBuf>> {
    let out = patched_path(original);
    patch_to(original, out, &[])
}

pub fn themed_client(original: &Path, id: &str, faces: &[Vec<u8>]) -> Result<Option<PathBuf>> {
    if faces.is_empty() {
        return patched_jar(original);
    }
    let cache = crate::engine::core::paths::instance_path(id)?.join("launch-cache");
    std::fs::create_dir_all(&cache)?;
    let path = cache.join(
        patched_path(original)
            .file_name()
            .context("Нет имени клиента")?,
    );
    patch_to(original, path, faces)
}

fn patch_to(original: &Path, out: PathBuf, faces: &[Vec<u8>]) -> Result<Option<PathBuf>> {
    // Уже есть и не старше оригинала (оригинал могли перекачать «Починить»)
    if let (Some(o), Some(p)) = (modified(original), modified(&out)) {
        if p >= o && valid_resources(&out, faces).unwrap_or(false) {
            return Ok(Some(out));
        }
    }
    let file = std::fs::File::open(original).context("нет jar клиента")?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file))?;
    if !zip.file_names().any(|name| texture(name).is_some()) {
        return Ok(None);
    }
    // Two instances of the same version can start concurrently.
    let mut tmp = tempfile::NamedTempFile::new_in(out.parent().context("Нет папки клиента")?)?;
    {
        let mut w = zip::ZipWriter::new(std::io::BufWriter::new(tmp.as_file_mut()));
        for i in 0..zip.len() {
            let entry = zip.by_index_raw(i)?;
            let name = entry.name().to_string();
            // Подпись jar: после замены файла она бы не сошлась
            let upper = name.to_uppercase();
            if upper.starts_with("META-INF/")
                && (upper.ends_with(".SF")
                    || upper.ends_with(".RSA")
                    || upper.ends_with(".DSA")
                    || upper.ends_with(".EC"))
            {
                continue;
            }
            if name == "atv.class" && entry.size() < 2_000_000 {
                drop(entry);
                let mut class = Vec::new();
                zip.by_index(i)?.read_to_end(&mut class)?;
                preserve_fullscreen_164(&mut class);
                w.start_file(name, zip::write::FileOptions::default())?;
                w.write_all(&class)?;
            } else if let Some(image) = texture(&name).or_else(|| face(&name, faces)) {
                drop(entry);
                w.start_file(
                    name,
                    zip::write::FileOptions::default()
                        .compression_method(zip::CompressionMethod::Stored),
                )?;
                w.write_all(image)?;
            } else {
                w.raw_copy_file(entry)?;
            }
        }
        w.finish()?.flush()?;
    }
    anyhow::ensure!(
        valid_resources(tmp.path(), faces)?,
        "Повреждена текстура заставки"
    );
    if let Err(e) = tmp.persist(&out) {
        // Windows may keep the other launch's newly published jar open.
        if !valid_resources(&out, faces).unwrap_or(false) {
            return Err(e.into());
        }
    }
    Ok(Some(out))
}

/// FML reads from different Maven artifacts depending on the launch target.
/// Keep their original names and directory structure in a private per-run tree.
#[cfg(test)]
fn forge_splash(args: &mut [String], root: &Path) -> Result<Option<tempfile::TempDir>> {
    themed_forge(args, root, &[])
}
pub fn themed_forge(
    args: &mut [String],
    root: &Path,
    faces: &[Vec<u8>],
) -> Result<Option<tempfile::TempDir>> {
    let arg = |key: &str| args.windows(2).find(|p| p[0] == key).map(|p| p[1].as_str());
    let target = arg("--launchTarget");
    let cp = args
        .windows(2)
        .position(|p| matches!(p[0].as_str(), "-cp" | "-classpath" | "--class-path"))
        .map(|i| i + 1);
    let lib = args
        .iter()
        .rposition(|v| v.starts_with("-DlibraryDirectory="));
    let dir = tempfile::Builder::new()
        .prefix("hyt-fml-")
        .tempdir_in(root)?;
    let link = |rel: &Path| -> Result<()> {
        let source = root.join(rel);
        let dest = dir.path().join(rel);
        std::fs::create_dir_all(dest.parent().unwrap())?;
        if std::fs::hard_link(&source, &dest).is_err() {
            std::fs::copy(&source, &dest)
                .with_context(|| format!("Нет библиотеки {}", rel.display()))?;
        }
        Ok(())
    };
    let patch = |rel: &Path| -> Result<bool> {
        let dest = dir.path().join(rel);
        std::fs::create_dir_all(dest.parent().unwrap())?;
        Ok(patch_to(&root.join(rel), dest, faces)?.is_some())
    };
    let mut paths: Vec<_> = cp
        .map(|i| std::env::split_paths(&args[i]).collect())
        .unwrap_or_default();
    let mut changed_cp = false;
    let mut changed_lib = false;
    if target == Some("forge_client") {
        for path in &mut paths {
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            if rel.starts_with("net/minecraftforge/forge")
                && rel
                    .components()
                    .all(|c| matches!(c, std::path::Component::Normal(_)))
                && rel.to_string_lossy().ends_with("-client.jar")
                && patch(rel)?
            {
                *path = dir.path().join(rel);
                changed_cp = true;
            }
        }
        if !changed_cp {
            return Ok(None);
        }
    } else {
        let old = target == Some("fmlclient");
        if !old && lib.is_none() {
            return Ok(None);
        }
        let version = |key: &str| -> Result<&str> {
            let value = arg(key).context("Нет версии компонента FML")?;
            anyhow::ensure!(
                !value.is_empty()
                    && !value.starts_with('.')
                    && !value.ends_with('.')
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b)),
                "Некорректная версия FML"
            );
            Ok(value)
        };
        let mc = version("--fml.mcVersion")?;
        let neo = arg("--fml.neoForgeVersion").is_some();
        let mut files = Vec::new();
        let extra = if neo {
            let v = version("--fml.neoForgeVersion")?;
            files.push(format!(
                "net/neoforged/neoforge/{v}/neoforge-{v}-universal.jar"
            ));
            let patched = format!(
                "net/neoforged/minecraft-client-patched/{v}/minecraft-client-patched-{v}.jar"
            );
            if root.join(&patched).is_file() {
                patched
            } else {
                files.push(format!(
                    "net/neoforged/neoforge/{v}/neoforge-{v}-client.jar"
                ));
                let client = format!(
                    "net/minecraft/client/{mc}-{0}/client-{mc}-{0}",
                    version("--fml.neoFormVersion")?
                );
                files.push(format!("{client}-srg.jar"));
                format!("{client}-extra.jar")
            }
        } else {
            let group = match arg("--fml.forgeGroup") {
                Some("net.minecraftforge") => "minecraftforge",
                Some("net.neoforged") => "neoforged",
                None if arg("--fml.fmlVersion").is_some() && mc == "1.20.1" => "neoforged",
                _ => return Ok(None),
            };
            let v = format!("{mc}-{}", version("--fml.forgeVersion")?);
            for (name, suffix) in [
                ("forge", "-client"),
                ("forge", "-universal"),
                ("fmlcore", ""),
                ("javafmllanguage", ""),
                ("lowcodelanguage", ""),
                ("mclanguage", ""),
            ] {
                let file = format!("net/{group}/{name}/{v}/{name}-{v}{suffix}.jar");
                if name == "forge" || root.join(&file).is_file() {
                    files.push(file)
                }
            }
            let client = format!(
                "net/minecraft/client/{mc}-{0}/client-{mc}-{0}",
                version("--fml.mcpVersion")?
            );
            files.push(format!("{client}-srg.jar"));
            format!("{client}-extra.jar")
        };
        if !patch(Path::new(&extra))? {
            return Ok(None);
        }
        for file in files {
            link(Path::new(&file))?
        }
        if old {
            // FML 1.16 derives its library root from the location of ASM Opcodes.
            for path in &mut paths {
                let Ok(rel) = path.strip_prefix(root) else {
                    continue;
                };
                if rel.starts_with("org/ow2/asm/asm")
                    && rel
                        .components()
                        .all(|c| matches!(c, std::path::Component::Normal(_)))
                {
                    link(rel)?;
                    *path = dir.path().join(rel);
                    changed_cp = true;
                }
            }
            if !changed_cp {
                return Ok(None);
            }
        } else {
            changed_lib = true
        }
    }
    if changed_cp {
        args[cp.unwrap()] = std::env::join_paths(paths)?
            .into_string()
            .map_err(|_| anyhow::anyhow!("Путь к библиотекам"))?;
    }
    if changed_lib {
        args[lib.unwrap()] = format!("-DlibraryDirectory={}", dir.path().display());
    }
    Ok(Some(dir))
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
    match (
        it.next().and_then(|a| a.parse::<u32>().ok()),
        it.next().and_then(|b| b.parse::<u32>().ok()),
    ) {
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
            w.start_file(*n, zip::write::FileOptions::default())
                .unwrap();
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
            &[
                ("net/minecraft/client/main/Main.class", b"class"),
                (LOGO, b"mojang"),
                ("META-INF/MOJANGCS.SF", b"sig"),
            ],
        );
        let out = patched_jar(&orig).unwrap().unwrap();
        assert_eq!(read_entry(&out, LOGO).unwrap(), PNG);
        assert_eq!(
            read_entry(&out, "net/minecraft/client/main/Main.class").unwrap(),
            b"class"
        );
        assert!(read_entry(&out, "META-INF/MOJANGCS.SF").is_none());
        assert_eq!(
            read_entry(&orig, LOGO).unwrap(),
            b"mojang",
            "оригинал не трогаем"
        );
        // Второй раз — та же копия, без пересборки
        assert_eq!(patched_jar(&orig).unwrap().unwrap(), out);
    }

    #[test]
    fn rebuilds_broken_or_stale_splash_cache() {
        let dir = tempfile::tempdir().unwrap();
        let orig = jar(dir.path(), &[(LOGO, b"original")]);
        let out = patched_path(&orig);
        std::fs::copy(&orig, &out).unwrap();
        assert!(!valid_logo(&out).unwrap());
        patched_jar(&orig).unwrap().unwrap();
        assert!(valid_logo(&out).unwrap());
        std::fs::write(&out, b"partial").unwrap();
        patched_jar(&orig).unwrap().unwrap();
        assert!(valid_logo(&out).unwrap());
        assert_eq!(read_entry(&orig, LOGO).unwrap(), b"original");
    }

    #[test]
    fn classic_and_legacy_logos_use_square_texture() {
        for name in [
            "title/mojang.png",
            "assets/minecraft/textures/gui/title/mojang.png",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let orig = jar(dir.path(), &[(name, b"old")]);
            let out = patched_jar(&orig).unwrap().unwrap();
            assert_eq!(read_entry(&out, name).unwrap(), LEGACY);
            assert_eq!(read_entry(&orig, name).unwrap(), b"old");
        }
    }

    #[test]
    fn panorama_replaces_faces_and_refreshes_when_the_cover_changes() {
        let dir = tempfile::tempdir().unwrap();
        let file = "assets/minecraft/textures/gui/title/background/panorama_2.png";
        let overlay = "assets/minecraft/textures/gui/title/background/panorama_overlay.png";
        let src = jar(
            dir.path(),
            &[(LOGO, b"title"), (file, b"sky"), (overlay, b"overlay")],
        );
        let out = patched_path(&src);
        let mut faces = vec![vec![0]; 6];
        for value in [7, 9] {
            faces[2] = vec![value];
            patch_to(&src, out.clone(), &faces).unwrap().unwrap();
            assert_eq!(read_entry(&out, file).unwrap(), [value]);
            assert_eq!(read_entry(&out, overlay).unwrap(), b"overlay");
            assert_eq!(read_entry(&src, file).unwrap(), b"sky");
        }
    }

    #[test]
    fn forge_extra_is_private_and_cleaned_up() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let rel =
            "net/minecraft/client/1.20.1-20230612.114412/client-1.20.1-20230612.114412-extra.jar";
        let src = root.join(rel);
        std::fs::create_dir_all(src.parent().unwrap()).unwrap();
        std::fs::rename(jar(root, &[(LOGO, b"original")]), &src).unwrap();
        let mut args = vec![format!("-DlibraryDirectory={}", root.display())];
        args.extend("--launchTarget forgeclient --fml.mcVersion 1.20.1 --fml.forgeGroup net.minecraftforge --fml.forgeVersion 47.4.32 --fml.mcpVersion 20230612.114412".split_whitespace().map(str::to_owned));
        let before = args.clone();
        assert!(forge_splash(&mut args, root).is_err());
        assert_eq!(args, before);
        for file in [
            rel.replace("-extra.jar", "-srg.jar"),
            "net/minecraftforge/forge/1.20.1-47.4.32/forge-1.20.1-47.4.32-client.jar".into(),
            "net/minecraftforge/forge/1.20.1-47.4.32/forge-1.20.1-47.4.32-universal.jar".into(),
        ] {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"lib").unwrap();
        }
        let guard = forge_splash(&mut args, root).unwrap().unwrap();
        let copy = guard.path().join(rel);
        assert!(valid_logo(&copy).unwrap());
        assert_eq!(read_entry(&src, LOGO).unwrap(), b"original");
        drop(guard);
        assert!(!copy.exists());
    }

    #[test]
    #[ignore = "requires a private copy of installed game archives and cases.txt"]
    fn installed_splash_fixtures() {
        let path = std::env::var_os("HYT_SPLASH_FIXTURES").unwrap();
        let root = Path::new(&path);
        for row in std::fs::read_to_string(root.join("cases.txt"))
            .unwrap()
            .lines()
        {
            let mut args: Vec<_> = row
                .split('|')
                .map(|s| s.replace("$ROOT", &root.to_string_lossy()))
                .collect();
            if args.len() == 1 {
                let out = patched_jar(Path::new(&args[0])).unwrap().unwrap();
                assert!(valid_logo(&out).unwrap());
                if args[0].ends_with("1.6.4.jar") {
                    let mut original = read_entry(Path::new(&args[0]), "atv.class").unwrap();
                    assert!(preserve_fullscreen_164(&mut original));
                    assert_eq!(read_entry(&out, "atv.class").unwrap(), original);
                    assert!(!preserve_fullscreen_164(&mut original));
                    assert_eq!(
                        read_entry(&out, "assets/minecraft/textures/gui/title/mojang.png").unwrap(),
                        LEGACY
                    );
                }
            } else {
                let dir = forge_splash(&mut args, root)
                    .unwrap()
                    .unwrap_or_else(|| panic!("{row}"));
                assert!(walkdir::WalkDir::new(dir.path())
                    .into_iter()
                    .flatten()
                    .any(|e| e.path().is_file() && valid_logo(e.path()).unwrap_or(false)));
            }
        }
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
        assert_eq!(
            own_splash_mod(dir.path()).as_deref(),
            Some("drippyloadingscreen_fabric_3.0.jar")
        );
    }

    #[test]
    fn dark_background_option() {
        let dir = tempfile::tempdir().unwrap();
        dark_background(dir.path(), "1.21.4").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("options.txt")).unwrap(),
            "darkMojangStudiosBackground:true\n"
        );
        std::fs::write(
            dir.path().join("options.txt"),
            "version:1\r\ndarkMojangStudiosBackground:false\r\nlang:ru_ru\r\n",
        )
        .unwrap();
        dark_background(dir.path(), "1.21.4").unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("options.txt")).unwrap(),
            "version:1\ndarkMojangStudiosBackground:true\nlang:ru_ru\n"
        );
        let d2 = tempfile::tempdir().unwrap();
        dark_background(d2.path(), "1.16.5").unwrap();
        assert!(
            !d2.path().join("options.txt").exists(),
            "в 1.16.5 такой настройки нет"
        );
    }
}
