"""Prepare a source-only desktop test kit without local settings or build caches."""
from pathlib import Path
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[1]
out = ROOT / "Hytpotchi-desktop.tar.gz"
paths = subprocess.check_output([
    "git", "ls-files", "-z", "--", "src", "src-tauri", "public", "launcher.html",
    "app-icon.svg", "package.json", "package-lock.json", "tsconfig*.json", "vite.config.ts",
    "mods/cosmetics/src/client/resources/assets/hytpotchi_cosmetics/textures/splash.png",
    "server/skins/src/*.ts",
], cwd=ROOT).decode().strip("\0").split("\0")
files = set(paths) | {"src-tauri/icons/legacy-splash.png", "tools/desktop.sh", "tools/desktop.md", "src-tauri/tauri.linux.conf.json",
                      "src-tauri/tauri.macos.conf.json"}
with tarfile.open(out, "w:gz") as archive:
    for path in sorted(files):
        source = ROOT / path
        if not source.is_file() or source.is_symlink() or not source.resolve().is_relative_to(ROOT):
            raise ValueError(path)
        info = archive.gettarinfo(str(source), "Hytpotchi-desktop/" + path)
        info.mode = 0o755 if path.endswith(".sh") else 0o644
        info.uid = info.gid = 0
        info.uname = info.gname = ""
        with source.open("rb") as stream:
            archive.addfile(info, stream)
with tarfile.open(out) as archive:
    for path in files:
        assert archive.extractfile("Hytpotchi-desktop/" + path).read() == (ROOT / path).read_bytes()
print(f"{out.name}: {len(files)} files verified, {out.stat().st_size:,} bytes")
