#!/usr/bin/env bash
# Native development builds only. No signing keys, updater or publication.
set -euo pipefail
cd "$(dirname "$0")/.."
os=$(uname -s)
mode=${1:-run}
fail() { printf '%s\n' "$*" >&2; exit 1; }
case "$os" in Linux|Darwin) ;; *) fail "Нужна Linux или macOS" ;; esac
case "$mode" in setup|run|vm|test|package|universal) ;; *) fail "Режимы: setup, run, vm, test, package, universal" ;; esac
[[ $EUID -ne 0 ]] || fail "Запустите без sudo. Права администратора нужны только для системных пакетов."
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-2}
export HYTPOTCHI_SKIN_SERVER=${HYTPOTCHI_SKIN_SERVER:-https://hytpotchi-skins.akiom31.workers.dev}
export HYTPOTCHI_UPDATER=0
export PATH="$HOME/.cargo/bin:$PATH"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/hytpotchi-build"
node_ok() { command -v npm >/dev/null && node -e 'const [m,n]=process.versions.node.split(".").map(Number);process.exit(m>22||m===22&&n>=12?0:1)' 2>/dev/null; }
if [[ "$mode" == setup ]]; then
  if [[ "$os" == Linux ]]; then
    command -v apt-get >/dev/null || fail "Автоустановка рассчитана на Debian, Ubuntu и Mint"
    packages=(build-essential pkg-config curl ca-certificates wget file xz-utils
      libssl-dev libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev
      librsvg2-dev libxdo-dev libglib2.0-bin patchelf)
    if command -v sudo >/dev/null && sudo -v; then
      sudo apt-get update
      sudo apt-get install -y "${packages[@]}"
    else
      echo "Для системных пакетов su запросит пароль root. Сборка продолжится от вашего пользователя."
      su - root -c "apt-get update && apt-get install -y ${packages[*]}"
    fi
  else
    xcode-select -p >/dev/null 2>&1 || fail "Установите инструменты Apple командой xcode-select --install"
  fi
fi

if ! node_ok; then
  case "$(uname -m)" in x86_64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) fail "Нужен процессор x64 или ARM64" ;; esac
  platform=$(echo "$os" | tr '[:upper:]' '[:lower:]')
  node_dir="$cache/node22-$platform-$arch"
  export PATH="$node_dir/bin:$PATH"
  if ! node_ok && [[ "$mode" == setup ]]; then
    mkdir -p "$cache"
    (
      tmp=$(mktemp -d "$cache/download.XXXXXX")
      trap 'rm -rf -- "$tmp"' EXIT
      cd "$tmp"
      base=https://nodejs.org/dist/latest-v22.x
      curl -fsSL --retry 3 "$base/SHASUMS256.txt" -o sums
      file=$(awk -v suffix="-$platform-$arch.tar.gz" 'index($2,suffix) {print $2;exit}' sums)
      [[ "$file" =~ ^node-v22\.[0-9]+\.[0-9]+-(linux|darwin)-(x64|arm64)\.tar\.gz$ ]] || fail "Нет пакета Node.js"
      curl -fsSL --retry 3 "$base/$file" -o "$file"
      awk -v file="$file" '$2==file' sums > check
      if [[ "$os" == Darwin ]]; then shasum -a 256 -c check; else sha256sum -c check; fi
      mkdir -p "$node_dir"
      tar -xzf "$file" --strip-components=1 -C "$node_dir"
    )
  fi
fi
node_ok || fail "Нужен Node.js 22.12+. Запустите bash tools/desktop.sh setup"
if [[ "$mode" == setup ]]; then
  if ! command -v rustup >/dev/null; then
    curl --proto '=https' --tlsv1.2 -fsS https://sh.rustup.rs | sh -s -- -y --profile minimal --no-modify-path
  fi
  rustup toolchain install stable --profile minimal
  export RUSTUP_TOOLCHAIN=stable
  npm ci
  mode=run
fi
if command -v rustup >/dev/null; then export RUSTUP_TOOLCHAIN=${RUSTUP_TOOLCHAIN:-stable}; fi
command -v cargo >/dev/null || fail "Не найден Cargo. Запустите bash tools/desktop.sh setup"
[[ -x node_modules/.bin/tauri ]] || npm ci
case "$mode" in
  vm)
    [[ "$os" == Linux ]] || fail "Режим vm предназначен для Linux"
    export WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1
    ;;
  test)
    npm run build
    exec cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
    ;;
  package)
    exec npm run tauri -- build
    ;;
  universal)
    [[ "$os" == Darwin ]] || fail "Для Universal нужна macOS"
    rustup target add aarch64-apple-darwin x86_64-apple-darwin
    exec npm run tauri -- build --target universal-apple-darwin
    ;;
esac
export CARGO_PROFILE_DEV_DEBUG=0
npm run build
cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --bin hytpotchi
exec "${CARGO_TARGET_DIR:-src-tauri/target}/debug/hytpotchi"
