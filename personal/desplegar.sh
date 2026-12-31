#!/usr/bin/env bash
# Compila el commit actual, si no lo estaba ya, y pone el T3 de diario a usarlo.
#   personal/desplegar.sh [--forzar]   activa aunque haya hilos trabajando
#   personal/desplegar.sh --probar     no toca el diario: lo levanta aparte, con los datos de prueba
#                                      de ~/.t3-fork, en http://127.0.0.1:3873 y hasta Ctrl-C
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"
cd "$REPO"

[ -z "$(git status --porcelain)" ] || { echo "Hay cambios sin confirmar: haz commit antes."; exit 1; }

# En un subshell, para que su limpieza ocurra al acabar.
compilar() (
  # La versión es la de la nightly de la que parte el fork: los clientes la comparan con la suya.
  etiqueta="$(git describe --tags --abbrev=0 --match 'v*')"
  export APP_VERSION="${etiqueta#v}"
  trabajo="$(mktemp -d)"
  parcial="$VERSIONES/.a-medias-$$"
  trap 'rm -rf "$trabajo" "$parcial"' EXIT

  echo "== Dependencias"
  pnpm install --frozen-lockfile --prefer-offline >"$trabajo/install.log" 2>&1 || { tail -30 "$trabajo/install.log"; exit 1; }

  echo "== Compilar $(git rev-parse --short HEAD) ($APP_VERSION)"
  con_tope 5G vp run --filter t3 build >"$trabajo/build.log" 2>&1 &
  web=$!
  con_tope 4G node apps/server/scripts/cli.ts build-exe >"$trabajo/exe.log" 2>&1 &
  exe=$!
  wait "$web" || { tail -30 "$trabajo/build.log"; exit 1; }
  wait "$exe" || { tail -30 "$trabajo/exe.log"; exit 1; }

  echo "== Empaquetar"
  # Sin Rust no se compila el monitor de recursos. Es opcional, pero el empaquetador exige la carpeta.
  monitor="${T3FORK_MONITOR:-$HOME/.t3/runtime/versions/$APP_VERSION/resource-monitor}"
  [ -d "$monitor" ] || monitor="$CASA/actual/resource-monitor"
  [ -d "$monitor" ] || { monitor="$trabajo/sin-monitor"; mkdir "$monitor"; }
  con_tope 3G node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$APP_VERSION" \
    --output-dir "$trabajo" --resource-monitor-dir "$monitor" >"$trabajo/archive.log" 2>&1 ||
    { tail -30 "$trabajo/archive.log"; exit 1; }
  mkdir -p "$parcial"
  tar xzf "$trabajo"/t3-*.tar.gz -C "$parcial" --strip-components=1
  cp personal/fork.conf "$parcial/"
  mv "$parcial" "$1"
)

destino="$(ls -1d "$VERSIONES"/*-"$(git rev-parse --short HEAD)" 2>/dev/null | tail -1 || true)"
if [ -z "$destino" ]; then
  destino="$VERSIONES/$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)"
  compilar "$destino"
fi

if [ "${1:-}" = "--probar" ]; then
  echo "En http://127.0.0.1:3873. Para entrar, desde otra terminal: personal/entrar.sh --prueba"
  # Su salida normal lleva un enlace de administrador.
  exec env T3CODE_HOME="$CASA" T3CODE_ENVIRONMENT_LABEL="Prueba del fork" \
    T3CODE_TELEMETRY_ENABLED=false T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=false \
    "$destino/t3" serve --host 127.0.0.1 --port 3873 >/dev/null
fi
exec "$REPO/personal/activar.sh" "$destino" "$@"
