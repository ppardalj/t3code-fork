#!/usr/bin/env bash
# Vuelve a la última versión que funcionó. Repetirlo deshace la vuelta.
#   --con-datos  recupera también la base de datos de entonces: se pierde lo hecho después, pero hace
#                falta si la versión nueva la migró. El guion avisa si es el caso.
#   --forzar     aunque haya hilos trabajando
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"

anterior="$(readlink "$CASA/anterior" || true)"
[ -n "$anterior" ] && [ "$anterior" != "$(readlink "$CASA/actual")" ] || { echo "No hay versión anterior."; exit 1; }
llega="$(cat "$anterior/respondio")"
elegido="$(respaldo_para "$llega")"
opciones=()
con_datos=""
for opcion in "$@"; do
  case "$opcion" in
    --con-datos) con_datos=sí ;;
    *) opciones+=("$opcion") ;;
  esac
done

if [ -n "$con_datos" ]; then
  [ -n "$elegido" ] || { echo "No hay ningún respaldo que entienda $(basename "$anterior")."; exit 1; }
  opciones+=(--datos "$elegido")
elif [ "$(nivel_de "$BASE" viva)" -gt "$llega" ]; then
  echo "La base ya está migrada y $(basename "$anterior") no la entiende."
  [ -z "$elegido" ] || echo "Con --con-datos volverías a los datos de $(basename "$elegido"), y se perdería lo hecho después."
  exit 1
fi
exec "$REPO/personal/activar.sh" "$anterior" "${opciones[@]}"
