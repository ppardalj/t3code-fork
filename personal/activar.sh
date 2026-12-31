#!/usr/bin/env bash
# Pone el T3 de diario a usar una versión ya compilada; lo llaman desplegar.sh y volver.sh. Si la
# versión no responde, vuelve sola a la que había, con sus datos.
#   personal/activar.sh <carpeta de la versión> [--datos <respaldo>] [--forzar]
# Lo hace una unidad de systemd aparte: quien lo pide puede ser un agente que vive dentro del
# servicio que hay que parar. Deja lo que pasa en ~/.t3-fork/activacion.txt; acaba en «FIN …».
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"
UNIDAD="activar-${SERVICIO%.service}"
ANADIDO="$HOME/.config/systemd/user/$SERVICIO.d/fork.conf"

pedir() {
  local otros
  [ -x "$destino/t3" ] || { echo "Falta $destino/t3."; exit 1; }
  ! systemctl --user is-active --quiet "$UNIDAD" || { echo "Ya hay una activación en marcha: $RESULTADO"; exit 1; }
  if [ -z "$forzar" ]; then
    otros="$(trabajando "${T3CODE_THREAD_ID:-}")" || { echo "No puedo saber si hay hilos trabajando; --forzar se lo salta."; exit 1; }
    [ -z "$otros" ] || { printf 'Hay hilos trabajando, y se cortarían:\n%s\nEspera a que acaben, o --forzar.\n' "$otros"; exit 1; }
  fi
  # Escribe el resultado la unidad: si ya hay otra, se rechaza esta sin pisar lo que cuenta aquella.
  # shellcheck disable=SC2046
  systemd-run --user --quiet --collect --unit="$UNIDAD" -p "StandardOutput=truncate:$RESULTADO" -p StandardError=inherit \
    $(env | sed -nE 's/^(T3FORK_[A-Z]+|T3CODE_THREAD_ID)=.*/--setenv=\1/p') \
    bash "$REPO/personal/activar.sh" --dentro "$@" ||
    { echo "No se ha podido pedir. ¿Hay otra activación en marcha? $RESULTADO"; exit 1; }
  if [ -n "${T3CODE_THREAD_ID:-}" ]; then
    [ -n "$forzar" ] || echo "Pedida. Se activa cuando este hilo acabe su turno (espera hasta 10 minutos): termínalo ya."
    echo "El resultado queda en $RESULTADO; su última línea empieza por FIN."
    exit 0
  fi
  while systemctl --user is-active --quiet "$UNIDAD"; do sleep 1; done
  cat "$RESULTADO"
  grep -q '^FIN BIEN' "$RESULTADO"
}

acabar() {
  trap - EXIT
  echo "FIN $1"
  exit 0
}
parar() { systemctl --user stop "$SERVICIO"; }
arrancar() {
  # Tras varias caídas seguidas systemd se niega a arrancarlo hasta que se le borra la cuenta.
  systemctl --user reset-failed "$SERVICIO" 2>/dev/null || true
  systemctl --user start "$SERVICIO"
}
responde() { curl -fsS --max-time 5 -o /dev/null "http://127.0.0.1:$PUERTO/" 2>/dev/null; }
caidas() { systemctl --user show -p NRestarts --value "$SERVICIO"; }
# Mientras arranca o migra contesta 503. Cuando responde se le vigila medio minuto, por si se cae.
esperar_servidor() {
  local antes tope=$((SECONDS + ${T3FORK_ESPERA:-300}))
  while [ "$SECONDS" -lt "$tope" ]; do
    antes="$(caidas)"
    if responde; then
      sleep 30
      [ "$(caidas)" = "$antes" ] || return 1
      ! responde || return 0
    fi
    ! systemctl --user is-failed --quiet "$SERVICIO" || return 1
    sleep 1
  done
  return 1
}
poner() {
  apuntar "$CASA/actual" "$1"
  [ -e "$1/fork.conf" ] || return 0
  mkdir -p "$(dirname "$ANADIDO")"
  # Vacío o a medias arrancaría el oficial, que puede ser más viejo que la base.
  cmp -s "$1/fork.conf" "$ANADIDO" || { cp "$1/fork.conf" "$ANADIDO.nuevo" && mv "$ANADIDO.nuevo" "$ANADIDO"; } || return 1
  systemctl --user daemon-reload
}
# Hasta qué migración llega una versión que responde: es lo que permite volver a ella.
anotar_nivel() {
  local nivel
  nivel="$(nivel_de "$BASE" viva)" && echo "$nivel" >"$1/respondio"
}
# Deja todo como estaba antes de parar.
deshacer() {
  parar || true
  [ -z "${HECHO:-}" ] || restaurar "$HECHO" || echo "No se han podido recuperar los datos: están en $HECHO"
  if [ -n "$previa" ]; then poner "$previa"; else rm -f "$ANADIDO" && systemctl --user daemon-reload; fi
  # Después de `poner`: si se corta entre las dos, volver.sh no se salta la que estaba en uso.
  if [ -n "$anterior" ]; then apuntar "$CASA/anterior" "$anterior"; else rm -f "$CASA/anterior"; fi
  arrancar && esperar_servidor
}
imprevisto() {
  echo "Fallo inesperado."
  if deshacer; then acabar "MAL: algo falló a medias; sigue $sigue"; fi
  acabar "MAL: algo falló a medias y el T3 de diario no responde"
}

activar() {
  local otros
  echo "$(date '+%F %T') Activar $(basename "$destino")"
  trap 'echo "FIN MAL: algo falló antes de parar nada"' EXIT
  previa="$(readlink "$CASA/actual" || true)" anterior="$(readlink "$CASA/anterior" || true)"
  # Sin el añadido, lo que está en marcha es el oficial, diga lo que diga `actual`.
  [ -e "$ANADIDO" ] || previa=""
  sigue="$(basename "${previa:-el T3 oficial}")"
  if [ -z "$forzar" ]; then
    # Quien lo ha pedido puede estar acabando su turno.
    for _ in $(seq 120); do
      [ -n "${T3CODE_THREAD_ID:-}" ] && [ "$(trabajando)" != "$(trabajando "$T3CODE_THREAD_ID")" ] || break
      sleep 5
    done
    otros="$(trabajando)"
    [ -z "$otros" ] || { echo "$otros"; acabar "NO ACTIVADA: hay hilos trabajando"; }
  fi
  hay_sitio || acabar "NO ACTIVADA: falta disco para respaldar la base y poder volver; sigue la de antes"
  [ -z "$previa" ] || ! responde || anotar_nivel "$previa"
  trap imprevisto EXIT
  parar
  respaldar || { arrancar; acabar "NO ACTIVADA: no se ha podido respaldar la base (¿disco lleno?); sigue la de antes"; }
  echo "Respaldo: ${HECHO:-no había base}"
  if [ -n "$datos" ]; then
    # Lo que se deja atrás solo queda en ese respaldo.
    [ -z "$HECHO" ] || touch "$HECHO/conservar"
    restaurar "$datos" || { deshacer || true; acabar "NO ACTIVADA: no se ha podido copiar el respaldo; sigue la de antes"; }
    echo "Datos recuperados de $(basename "$datos")"
  fi
  # Antes de arrancar: si se corta la luz, volver.sh ya sabe a cuál.
  [ "$previa" = "$destino" ] || [ ! -s "$previa/respondio" ] || apuntar "$CASA/anterior" "$previa"
  poner "$destino"
  arrancar
  if ! esperar_servidor; then
    echo "$(basename "$destino") no responde; mira $DATOS/userdata/logs"
    if deshacer; then acabar "MAL: sigue $sigue, con los datos de antes"; fi
    acabar "MAL: tampoco responde $sigue; los datos de antes están en $HECHO"
  fi
  trap 'echo "FIN BIEN: en uso $(basename "$destino"), pero falló la limpieza"' EXIT
  anotar_nivel "$destino"
  podar_respaldos
  # Quedan las tres últimas versiones, la que está en uso y la anterior.
  ls -1d "$VERSIONES"/* | sort -r | tail -n +4 | while read -r vieja; do
    [ "$vieja" = "$destino" ] || [ "$vieja" = "$(readlink "$CASA/anterior" || true)" ] || rm -rf "$vieja"
  done
  acabar "BIEN: en uso $(basename "$destino")"
}

principal() {
  local modo=pedir
  forzar="" datos=""
  [ "$1" != "--dentro" ] || { modo=activar; shift; }
  destino="$1"
  local resto=("${@:2}")
  while [ $# -gt 1 ]; do
    case "$2" in
      --forzar) forzar=sí ;;
      --datos) datos="$3"; shift ;;
      *) echo "No entiendo «$2»."; exit 1 ;;
    esac
    shift
  done
  "$modo" "$destino" "${resto[@]}"
}
# En una función y con el `exit` al lado: bash ya lo ha leído todo si el fichero cambia mientras espera.
principal "$@"; exit
