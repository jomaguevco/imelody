#!/usr/bin/env bash
# Compila la interfaz en Rust a WASM y la deja en apps/studio/public/ui-rs (Vite la copia a dist/).
# Uso: ./build.sh [--debug]
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
perfil=release; flag=--release
if [ "${1:-}" = "--debug" ]; then perfil=debug; flag=; fi
cargo build --target wasm32-unknown-unknown $flag
wasm-bindgen --target web --no-typescript --remove-name-section --remove-producers-section --out-dir ../studio/public/ui-rs --out-name imelody_ui \
  "target/wasm32-unknown-unknown/$perfil/imelody_ui.wasm"
ls -la ../studio/public/ui-rs
