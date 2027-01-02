//! Ярлык сборки на рабочем столе (ROADMAP 40): открывает лаунчер с `--launch <id сборки>`.
//! Лаунчер уже открыт — просьбу передаёт первому окну плагин single-instance.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

use super::store::Instance;

pub const ARG: &str = "--launch";

/// Просьба запустить сборку, которую интерфейс ещё не забрал (он может грузиться дольше нас)
#[derive(Default)]
pub struct PendingLaunch(pub parking_lot::Mutex<Option<String>>);

/// Id сборки из аргументов запуска; всё, что не похоже на id, пропускаем
pub fn from_args<S: AsRef<str>>(args: &[S]) -> Option<String> {
    let at = args.iter().position(|a| a.as_ref() == ARG)?;
    let id = uuid::Uuid::parse_str(args.get(at + 1)?.as_ref()).ok()?;
    Some(id.to_string())
}

/// Имя файла из названия сборки
fn file_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { ' ' } else { c })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean = clean.trim_matches(['.', ' ']);
    let stem = clean.split('.').next().unwrap_or("").to_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit());
    if clean.is_empty() || reserved { format!("Minecraft {clean}").trim().to_string() } else { clean.to_string() }
}

/// Куда писать: ярлык этой же сборки заменяем, чужой файл с тем же именем не трогаем
#[cfg(windows)]
fn target(dir: &Path, inst: &Instance) -> PathBuf {
    let needle: Vec<u8> = inst.id.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let base = file_name(&inst.name);
    (1..)
        .map(|n| dir.join(if n == 1 { format!("{base}.lnk") } else { format!("{base} ({n}).lnk") }))
        .find(|p| match std::fs::read(p) {
            Ok(data) => data.windows(needle.len()).any(|w| w == needle),
            Err(_) => !p.exists(),
        })
        .expect("свободное имя найдётся")
}

#[cfg(windows)]
pub fn create(inst: &Instance) -> Result<PathBuf> {
    // Папка может лежать в OneDrive — спрашиваем у системы
    let dirs = directories::UserDirs::new().context("Не удалось определить папку пользователя")?;
    let desktop = dirs.desktop_dir().context("Не нашли рабочий стол")?;
    let path = target(desktop, inst);
    let exe = std::env::current_exe()?;
    write_link(&path, &exe, &format!("{ARG} {}", inst.id), &format!("Играть: {}", inst.name))?;
    Ok(path)
}

#[cfg(windows)]
fn write_link(path: &Path, exe: &Path, args: &str, about: &str) -> Result<()> {
    use windows::Win32::System::Com::{
        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile,
    };
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    use windows::core::{HSTRING, Interface};

    let (path, exe, args, about) = (HSTRING::from(path), exe.to_path_buf(), HSTRING::from(args), HSTRING::from(about));
    // Свой поток: у потоков лаунчера режим COM может быть уже выбран другой
    std::thread::spawn(move || -> Result<()> {
        // SAFETY: COM включаем и выключаем в этом же потоке; все объекты освобождаются до CoUninitialize
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let made = (|| -> windows::core::Result<()> {
                let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                let target = HSTRING::from(exe.as_path());
                link.SetPath(&target)?;
                link.SetArguments(&args)?;
                link.SetDescription(&about)?;
                link.SetIconLocation(&target, 0)?;
                if let Some(dir) = exe.parent() {
                    link.SetWorkingDirectory(&HSTRING::from(dir))?;
                }
                link.cast::<IPersistFile>()?.Save(&path, true)
            })();
            CoUninitialize();
            made.context("Windows не дала создать ярлык")
        }
    })
    .join()
    .map_err(|_| anyhow::anyhow!("Не удалось создать ярлык"))?
}

#[cfg(unix)]
pub fn create(inst: &Instance) -> Result<PathBuf> {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    let id = uuid::Uuid::parse_str(&inst.id)?;
    let dirs = directories::UserDirs::new().context("Не найдена домашняя папка")?;
    let desktop = dirs.desktop_dir().context("Не найдена папка рабочего стола")?;
    let name = file_name(&inst.name);
    let exe = std::env::current_exe()?;
    #[cfg(target_os = "linux")]
    let exe = std::env::var_os("APPIMAGE").map(PathBuf::from).unwrap_or(exe);
    let exe = exe.to_str().context("Некорректный путь к лаунчеру")?;
    anyhow::ensure!(!exe.chars().any(char::is_control), "Недопустимый путь к лаунчеру");
    #[cfg(target_os = "linux")]
    let (ext, body) = {
        let mut quoted = exe.replace('\\', "\\\\\\\\").replace('%', "%%");
        for ch in ['"', '$', '`'] {
            quoted = quoted.replace(ch, &format!("\\\\{ch}"));
        }
        ("desktop", format!("[Desktop Entry]\nType=Application\nName={name}\nIcon=hytpotchi\nExec=\"{quoted}\" {ARG} {id}\nTerminal=false\n"))
    };
    #[cfg(target_os = "macos")]
    let (ext, body) = ("command", format!("#!/bin/sh\nexec '{}' {ARG} {id}\n", exe.replace('\'', "'\\''")));
    let mut tmp = tempfile::NamedTempFile::new_in(desktop)?;
    tmp.write_all(body.as_bytes())?;
    tmp.as_file().set_permissions(std::fs::Permissions::from_mode(0o700))?;
    for i in 1..=999 {
        let suffix = if i == 1 { String::new() } else { format!(" ({i})") };
        let path = desktop.join(format!("{name}{suffix}.{ext}"));
        if path.try_exists()? {
            if std::fs::read(&path).is_ok_and(|bytes| bytes == body.as_bytes()) {
                return Ok(path);
            }
            continue;
        }
        tmp.persist_noclobber(&path)?;
        return Ok(path);
    }
    anyhow::bail!("Не найдено свободное имя ярлыка")
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "6f1c2d3e-0000-4000-8000-123456789abc";

    #[test]
    fn reads_only_valid_ids() {
        assert_eq!(from_args(&["hytpotchi.exe", ARG, ID]).as_deref(), Some(ID));
        assert_eq!(from_args(&["hytpotchi.exe", ARG]), None);
        assert_eq!(from_args(&["hytpotchi.exe", ARG, "..\\..\\evil"]), None);
        assert_eq!(from_args(&["hytpotchi.exe", ID]), None);
    }

    #[test]
    fn names_are_safe() {
        assert_eq!(file_name("Выживание: с друзьями?"), "Выживание с друзьями");
        assert_eq!(file_name("a/b\\c"), "a b c");
        assert_eq!(file_name("con"), "Minecraft con");
        assert_eq!(file_name("..."), "Minecraft");
    }

    #[cfg(windows)]
    #[test]
    fn link_is_written_replaced_and_not_overwriting_others() {
        let dir = tempfile::tempdir().unwrap();
        let inst: Instance = serde_json::from_value(serde_json::json!({
            "id": ID, "name": "Сборка", "gameVersion": "1.21.4", "memoryMb": 2048, "createdAt": ""
        }))
        .unwrap();
        std::fs::write(dir.path().join("Сборка.lnk"), b"other").unwrap();
        let path = target(dir.path(), &inst);
        assert_eq!(path.file_name().unwrap(), "Сборка (2).lnk");
        write_link(&path, &std::env::current_exe().unwrap(), &format!("{ARG} {ID}"), "Играть").unwrap();
        assert!(path.is_file());
        // Второй раз — тот же ярлык, а не третий файл
        assert_eq!(target(dir.path(), &inst), path);
    }
}
