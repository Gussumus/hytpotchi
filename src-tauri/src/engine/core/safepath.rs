//! Safe path operations - prevents path traversal attacks
//!
//! All external paths MUST go through these functions.

use std::path::{Path, PathBuf};
use anyhow::{Result, Context, bail};

/// Reserved Windows filenames that cannot be used
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Maximum path length (Windows MAX_PATH)
const MAX_PATH_LEN: usize = 260;

/// Check if a filename is reserved on Windows
fn is_reserved_name(name: &str) -> bool {
    let upper = name.to_uppercase();
    // Check without extension
    let name_no_ext = upper.split('.').next().unwrap_or(&upper);
    RESERVED_NAMES.contains(&name_no_ext)
}

/// Check for control characters in path
fn has_control_chars(s: &str) -> bool {
    s.chars().any(|c| c.is_control() || c == '\u{007F}')
}

/// Validate each component before processing a parent. Never follow links
/// below the trusted base, including dangling links and NTFS junctions.
pub fn safe_join(base: &Path, user: &str) -> Result<PathBuf> {
    if user.len() > MAX_PATH_LEN || has_control_chars(user)
        || user.starts_with(['/', '\\']) || user.contains(':')
    {
        bail!("Invalid relative path");
    }
    let root = base.canonicalize()
        .with_context(|| format!("Failed to canonicalize base: {}", base.display()))?;
    anyhow::ensure!(root.is_dir(), "Base is not a directory");
    let mut path = root.clone();
    let mut parts = user.split(['/', '\\']).peekable();
    while let Some(name) = parts.next() {
        match name {
            "" | "." => continue,
            ".." => {
                anyhow::ensure!(path != root && path.pop(), "Path traversal attempt detected");
                continue;
            }
            _ => {}
        }
        if is_reserved_name(name) || name.ends_with(['.', ' ']) {
            bail!("Invalid filename: {name}");
        }
        path.push(name);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) => {
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    anyhow::ensure!(meta.file_attributes() & 0x400 == 0, "Reparse point in path");
                }
                anyhow::ensure!(!meta.is_symlink(), "Symlink in path");
                anyhow::ensure!(parts.peek().is_none() || meta.is_dir(), "Not a directory");
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(path)
}

/// Safely create a child path within a directory
pub fn safe_child(dir: &Path, name: &str) -> Result<PathBuf> {
    if name.is_empty() {
        bail!("Empty filename");
    }

    if has_control_chars(name) {
        bail!("Filename contains control characters");
    }

    let name_upper = name.to_uppercase();
    let name_no_ext = name_upper.split('.').next().unwrap_or(&name_upper);
    if RESERVED_NAMES.contains(&name_no_ext) {
        bail!("Reserved filename: {}", name);
    }

    if name.ends_with('.') || name.ends_with(' ') {
        bail!("Invalid filename (trailing dot/space)");
    }

    safe_join(dir, name)
}

/// Sanitize a filename (for user-provided filenames)
pub fn safe_file_name(name: &str) -> Result<String> {
    if name.is_empty() {
        bail!("Empty filename");
    }

    if has_control_chars(name) {
        bail!("Filename contains control characters");
    }

    let mut sanitized = String::with_capacity(name.len());
    for c in name.chars() {
        match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => {
                // Replace invalid chars with underscore
                sanitized.push('_');
            }
            c if c.is_control() => {
                // Skip control chars
            }
            c => sanitized.push(c),
        }
    }

    // Trim trailing dots and spaces
    sanitized = sanitized.trim_end_matches('.').trim_end_matches(' ').to_string();

    if sanitized.is_empty() {
        bail!("Filename becomes empty after sanitization");
    }

    let upper = sanitized.to_uppercase();
    let name_no_ext = upper.split('.').next().unwrap_or(&upper);
    if RESERVED_NAMES.contains(&name_no_ext) {
        bail!("Reserved filename: {}", sanitized);
    }

    Ok(sanitized)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_safe_join_normal() {
        let temp = TempDir::new().unwrap();
        let result = safe_join(temp.path(), "subdir/file.txt").unwrap();
        assert!(result.starts_with(temp.path().canonicalize().unwrap()));
        assert!(result.ends_with("subdir/file.txt"));
    }

    #[test]
    fn test_safe_join_traversal() {
        let temp = TempDir::new().unwrap();
        let result = safe_join(temp.path(), "../etc/passwd");
        assert!(result.is_err());
    }

    #[test]
    fn test_safe_join_symlink() {
        // На Windows симлинки без прав администратора не создать — проверка только для unix
        let _temp = TempDir::new().unwrap();
        let _target = TempDir::new().unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(_target.path(), _temp.path().join("link")).unwrap();
            let result = safe_join(_temp.path(), "link/../etc/passwd");
            assert!(result.is_err());
        }
    }

    #[test]
    fn portable_paths() {
        let dir = TempDir::new().unwrap();
        let base = dir.path();
        std::fs::create_dir(base.join("mods")).unwrap();
        std::fs::write(base.join("file"), b"x").unwrap();
        for bad in ["/etc/passwd", r"C:\Windows", r"C:relative", r"\\host\share", r"\\?\C:\",
            r"\root", r"mods\..\..\escape", "file/../x", "dir/NUL.txt", "a:b", "missing/../../x"] {
            assert!(safe_join(base, bad).is_err(), "{bad}");
        }
        for normal in ["mods/new.jar", "mods/./new.jar", "mods/../mods/new.jar", r"mods\new.jar"] {
            assert_eq!(safe_join(base, normal).unwrap(), base.canonicalize().unwrap().join("mods/new.jar"));
        }
        assert!(safe_join(base, "missing/nested/file").is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn dangling_link_is_not_a_missing_directory() {
        let dir = TempDir::new().unwrap();
        std::os::unix::fs::symlink("missing", dir.path().join("link")).unwrap();
        for rel in ["link", "link/new", "link/../new"] {
            assert!(safe_join(dir.path(), rel).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn rejects_windows_junction_before_parent() {
        let dir = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        let link = dir.path().join("link");
        let result = std::process::Command::new("cmd.exe").current_dir(dir.path())
            .args(["/d", "/c", "mklink", "/J", "link"]).arg(outside.path()).output().unwrap();
        assert!(result.status.success(), "{result:?}");
        for rel in ["link", "link/new", "link/../etc/passwd"] {
            assert!(safe_join(dir.path(), rel).is_err(), "{rel}");
        }
        std::fs::remove_dir(link).unwrap();
    }

    #[test]
    fn test_safe_child_reserved() {
        let temp = TempDir::new().unwrap();
        let result = safe_child(temp.path(), "CON.txt");
        assert!(result.is_err());
    }

    #[test]
    fn test_safe_file_name() {
        assert_eq!(safe_file_name("normal.txt").unwrap(), "normal.txt");
        assert_eq!(safe_file_name("path/traversal.txt").unwrap(), "path_traversal.txt");
        assert_eq!(safe_file_name("CON").is_err(), true);
        assert_eq!(safe_file_name("file..").unwrap(), "file");
    }
}
