#!/usr/bin/env bash
# Vuelve a la última versión que funcionó. Repetirlo deshace la vuelta.
#   --con-datos  recupera también la base de datos de entonces: se pierde lo hecho después, pero hace
#                falta si la versión nueva la migró. El guion avisa si es el caso.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"

[ -L "$CASA/anterior" ] || { echo "No hay versión anterior."; exit 1; }
actual="$(readlink "$CASA/actual")"
anterior="$(readlink "$CASA/anterior")"
[ -x "$anterior/t3" ] || { echo "Falta $anterior/t3."; exit 1; }
llega="$(cat "$anterior/respondio")"
elegido="$(respaldo_para "$llega")"

no_se_puede() {
  systemctl --user start "$SERVICIO"
  echo "$1 No se ha cambiado nada."
  exit 1
}

systemctl --user stop "$SERVICIO"
respaldar || no_se_puede "No se ha podido respaldar la base (¿disco lleno?)."
if [ "${1:-}" = "--con-datos" ]; then
  [ -n "$elegido" ] || no_se_puede "No hay ningún respaldo que entienda esa versión."
  nueva="$CASA/userdata/.restaurar"
  rm -rf "$nueva"
  cp -a "$elegido" "$nueva" || { rm -rf "$nueva"; no_se_puede "No se ha podido copiar el respaldo."; }
  # Primero fuera los diarios de la base vieja: junto a la recuperada la estropearían.
  rm -f "$BASE" "$BASE"-*
  mv "$nueva"/* "$CASA/userdata/"
  rmdir "$nueva"
  echo "Datos recuperados de $(basename "$elegido")."
elif [ "$(nivel_de "$BASE")" -gt "$llega" ]; then
  no_se_puede "La base ya está migrada y esa versión no la entiende: usa personal/volver.sh --con-datos (respaldo $(basename "${elegido:-ninguno}"))."
fi
apuntar "$CASA/actual" "$anterior"
if [ -e "$actual/respondio" ]; then apuntar "$CASA/anterior" "$actual"; else rm "$CASA/anterior"; fi
systemctl --user start "$SERVICIO"
esperar_servidor || { echo "No responde. Los datos de antes de este cambio están en $RESPALDOS."; exit 1; }
podar_respaldos
echo "En uso: $(basename "$anterior")"
