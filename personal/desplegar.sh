#!/usr/bin/env bash
# Compila el commit actual, lo guarda en su propia carpeta y pone la instancia de prueba a usarlo.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"
cd "$REPO"

[ -z "$(git status --porcelain)" ] || { echo "Hay cambios sin confirmar: haz commit antes."; exit 1; }

# La versión es la de la nightly de la que parte el fork: los clientes la comparan con la suya.
etiqueta="$(git describe --tags --abbrev=0 --match 'v*')"
export APP_VERSION="${etiqueta#v}"
nombre="$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)"
destino="$VERSIONES/$nombre"
trabajo="$(mktemp -d)"
trap 'rm -rf "$trabajo"' EXIT

echo "== Dependencias"
pnpm install --frozen-lockfile --prefer-offline >"$trabajo/install.log" 2>&1 || { tail -30 "$trabajo/install.log"; exit 1; }

echo "== Compilar $nombre ($APP_VERSION)"
con_tope 5G vp run --filter t3 build >"$trabajo/build.log" 2>&1 &
web=$!
con_tope 4G node apps/server/scripts/cli.ts build-exe >"$trabajo/exe.log" 2>&1 &
exe=$!
wait "$web" || { tail -30 "$trabajo/build.log"; exit 1; }
wait "$exe" || { tail -30 "$trabajo/exe.log"; exit 1; }

echo "== Empaquetar"
# Sin Rust no se compila el monitor de recursos. Es opcional, pero el empaquetador exige la carpeta.
monitor="${T3FORK_MONITOR:-$HOME/.t3/runtime/versions/$APP_VERSION/resource-monitor}"
[ -d "$monitor" ] || { monitor="$trabajo/sin-monitor"; mkdir "$monitor"; }
con_tope 3G node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$APP_VERSION" \
  --output-dir "$trabajo" --resource-monitor-dir "$monitor" >"$trabajo/archive.log" 2>&1 ||
  { tail -30 "$trabajo/archive.log"; exit 1; }
mkdir -p "$destino"
tar xzf "$trabajo"/t3-*.tar.gz -C "$destino" --strip-components=1

echo "== Activar"
unidad="$HOME/.config/systemd/user/$SERVICIO"
mkdir -p "$(dirname "$unidad")"
cp personal/$SERVICIO "$unidad"
systemctl --user daemon-reload
systemctl --user stop "$SERVICIO" 2>/dev/null || true
if [ -L "$CASA/actual" ]; then
  previa="$(readlink "$CASA/actual")"
  # Una versión nueva puede migrar la base de datos, y la vieja no sabe leerla después.
  mkdir -p "$previa/respaldo"
  cp -a "$CASA"/userdata/*.sqlite* "$previa/respaldo/" 2>/dev/null || true
  apuntar "$CASA/anterior" "$previa"
fi
apuntar "$CASA/actual" "$destino"
systemctl --user enable --quiet "$SERVICIO"
systemctl --user start "$SERVICIO"
esperar_servidor || { echo "No responde. Vuelve atrás con personal/volver.sh"; exit 1; }

# Quedan las tres últimas; nunca se borra la que está en uso ni la anterior.
ls -1d "$VERSIONES"/*/ | sort -r | tail -n +4 | while read -r vieja; do
  vieja="${vieja%/}"
  [ "$vieja" = "$(readlink "$CASA/actual")" ] || [ "$vieja" = "$(readlink "$CASA/anterior" || true)" ] ||
    rm -rf "$vieja"
done
echo "Listo: $nombre en http://127.0.0.1:$PUERTO"
