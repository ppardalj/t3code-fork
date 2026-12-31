#!/usr/bin/env bash
# Vuelve a la versión anterior. Repetirlo deshace la vuelta.
#   --con-datos  recupera también la base de datos de aquella versión: se pierde lo hecho después,
#                pero hace falta si la versión nueva la migró y la vieja no arranca.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"

[ -L "$CASA/anterior" ] || { echo "No hay versión anterior."; exit 1; }
actual="$(readlink "$CASA/actual")"
anterior="$(readlink "$CASA/anterior")"
[ -x "$anterior/t3" ] || { echo "Falta $anterior/t3."; exit 1; }

systemctl --user stop "$SERVICIO"
mkdir -p "$actual/respaldo"
cp -a "$CASA"/userdata/*.sqlite* "$actual/respaldo/"
if [ "${1:-}" = "--con-datos" ]; then
  ls "$anterior"/respaldo/*.sqlite >/dev/null
  rm -f "$CASA"/userdata/*.sqlite "$CASA"/userdata/*.sqlite-*
  cp -a "$anterior"/respaldo/*.sqlite* "$CASA/userdata/"
fi
apuntar "$CASA/actual" "$anterior"
apuntar "$CASA/anterior" "$actual"
systemctl --user start "$SERVICIO"
esperar_servidor || { echo "No responde. Prueba: personal/volver.sh; personal/volver.sh --con-datos"; exit 1; }
echo "En uso: $(basename "$anterior")"
