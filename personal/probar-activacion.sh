#!/usr/bin/env bash
# Ensaya desplegar.sh, activar.sh y volver.sh con un servidor y un systemd simulados, en una carpeta temporal:
# ni compila ni toca el T3 de diario.
set -uo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODO="$(source "$AQUI/entorno.sh" && command -v node)"
unset T3CODE_THREAD_ID "${!T3FORK_@}"
TODO="$(mktemp -d)"
# Aunque algo se saltara los programas simulados, sin esto no hay systemd al que llegar.
export XDG_RUNTIME_DIR="$TODO"
unset DBUS_SESSION_BUS_ADDRESS
# Si una activación se ha quedado colgada, que no sobreviva al ensayo.
trap 'for uno in "$TODO"/*/activando; do [ ! -s "$uno" ] || kill -9 -- "-$(cat "$uno")"; done 2>/dev/null; rm -rf "$TODO"' EXIT

# Un programa simulado por fichero. `systemctl start` arranca lo que diga el añadido que leyó el último
# `daemon-reload`, como lo haría T3: migra la base hasta su nivel, y se niega si la base ya va por
# delante. `systemctl stop` mata además al agente que vive dentro del servicio. Lo que falla se pide
# con un fichero en $M: corte, corte-en (tras un ln o mv), carrera, huecos (copias de la base que caben), poco-sitio…
simular() {
  M="$(mktemp -d -p "$TODO")"
  mkdir -p "$M/repo" "$M/bin" "$M/diario/userdata" "$M/home/.config/systemd/user/t3code.service.d"
  cp -r "$AQUI" "$M/repo/personal"
  export M NODO HOME="$M/home" T3FORK_CASA="$M/casa" T3FORK_DATOS="$M/diario" T3FORK_HERRAMIENTAS="$M/bin" T3FORK_MONITOR="$M"
  # También para lo que llame el propio ensayo: que ningún systemctl llegue al de verdad.
  export PATH="$M/bin:$PATH"
  echo oficial >"$HOME/.config/systemd/user/t3code.service"
  echo zona >"$HOME/.config/systemd/user/t3code.service.d/zona.conf"
  echo abc1 >"$M/commit"
  cat >"$M/bin/node" <<'S'
#!/bin/bash
case "$*" in
  *build-exe*) exit 0 ;;
  *build-cli-archive*)
    while [ $# -gt 0 ]; do [ "$1" = --output-dir ] && salida="$2"; shift; done
    mkdir -p "$M/paquete/t3-x" && /bin/cp "$M/siguiente" "$M/paquete/t3-x/nivel"
    printf '#!/bin/sh\n' >"$M/paquete/t3-x/t3" && chmod +x "$M/paquete/t3-x/t3"
    echo compilado >>"$M/compilaciones"
    exec tar czf "$salida/t3-x.tar.gz" -C "$M/paquete" t3-x ;;
esac
[ "${*: -1}" != viva ] || [ ! -e "$M/lectura-rota" ] || exit 1
exec "$NODO" "$@"
S
  cat >"$M/bin/systemctl" <<'S'
#!/bin/bash
shift
case "$1" in
  stop)
    rm -f "$M"/{arriba,mudo,fugaz}; echo parado >>"$M/paradas"
    [ ! -s "$M/agente" ] || { kill -9 -- "-$(cat "$M/agente")"; rm "$M/agente"; } 2>/dev/null ;;
  start)
    "$NODO" --no-warnings "$M/servidor.mjs"
    # Se va la luz: muere todo, también quien estaba activando.
    [ ! -e "$M/corte" ] || { rm -f "$M"/{corte,arriba,activando}; kill -9 0; } ;;
  daemon-reload) cat "$HOME/.config/systemd/user/t3code.service.d/fork.conf" >"$M/cargado" 2>/dev/null || true ;;
  show) cat "$M/caídas" 2>/dev/null | wc -l ;;
  is-active) [ -e "$M/activando" ] && [ ! -e "$M/carrera" ] ;;
  is-failed) [ ! -e "$M/arriba" ] ;;
esac
S
  cat >"$M/bin/systemd-run" <<'S'
#!/bin/bash
# Lo que no es --scope corre aparte, en su propio grupo de procesos.
aparte=sí salida=/dev/null
while [ "${1#-}" != "$1" ]; do
  case "$1" in
    --scope) aparte="" ;;
    -p) shift; [ "${1#StandardOutput=truncate:}" = "$1" ] || salida="${1#*truncate:}" ;;
    --) shift; break ;;
  esac
  shift
done
[ -n "$aparte" ] || exec "$@"
(set -o noclobber; : >"$M/activando") 2>/dev/null || { echo "La unidad ya existe."; exit 1; }
setsid bash -c 'echo $$ >"$M/activando"; "$@"; rm -f "$M/activando"' _ "$@" </dev/null >"$salida" 2>&1 &
S
  cat >"$M/servidor.mjs" <<'S'
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const { M } = process.env;
if (existsSync(`${M}/nada-arranca`)) process.exit(0);
// Sin el añadido arranca el oficial, que aquí es de antes de la primera migración si no se dice otra cosa.
const fork = readFileSync(`${M}/cargado`, "utf8").includes(".t3-fork/actual/t3");
const [nivel, falla] = fork ? readFileSync(`${M}/casa/actual/nivel`, "utf8").trim().split(" ")
  : [existsSync(`${M}/oficial`) ? readFileSync(`${M}/oficial`, "utf8") : "0"];
const db = new DatabaseSync(`${M}/diario/userdata/statev2.sqlite`);
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS effect_sql_migrations(migration_id INTEGER);
  CREATE TABLE IF NOT EXISTS orchestration_v2_projection_threads(thread_id TEXT, title TEXT);
  CREATE TABLE IF NOT EXISTS orchestration_v2_projection_runs(thread_id TEXT, status TEXT);
  CREATE TABLE IF NOT EXISTS workflow_runs(title TEXT, status TEXT);
  CREATE TABLE IF NOT EXISTS notas(t TEXT)`);
const { n } = db.prepare("SELECT coalesce(max(migration_id), 0) n FROM effect_sql_migrations").get();
if (n > Number(nivel)) process.exit(0);
if (n < Number(nivel)) db.exec(`INSERT INTO effect_sql_migrations VALUES (${nivel})`);
if (falla !== "rota") writeFileSync(`${M}/arriba`, "");
if (falla !== undefined) {
  writeFileSync(`${M}/${falla}`, "");
  db.exec("INSERT INTO notas VALUES ('basura')");
}
db.close();
S
  cat >"$M/bin/curl" <<'S'
#!/bin/bash
# «mudo» acepta la conexión y no contesta nunca; «fugaz» contesta, pero se cae y systemd lo levanta.
if [ -e "$M/mudo" ]; then
  case "$*" in *--max-time*) /bin/sleep 0.1 ;; *) /bin/sleep 60 ;; esac
  exit 28
fi
[ ! -e "$M/fugaz" ] || echo caída >>"$M/caídas"
[ -e "$M/arriba" ]
S
  cat >"$M/bin/ln" <<'S'
#!/bin/bash
"/bin/$(basename "$0")" "$@" || exit
[ -e "$M/corte-en" ] && [[ "$*" == $(cat "$M/corte-en") ]] || exit 0
rm -f "$M"/{corte-en,arriba,rota,activando}
kill -9 0
S
  /bin/cp "$M/bin/ln" "$M/bin/mv"
  cat >"$M/bin/df" <<'S'
#!/bin/bash
echo Avail
[ -e "$M/poco-sitio" ] && echo 100M || echo 90000M
S
  printf '#!/bin/sh\nexec /bin/sleep 0.0$1\n' >"$M/bin/sleep"
  printf '#!/bin/sh\ncase "$*" in status*) ;; describe*) echo v1 ;; *) cat "$M/commit" ;; esac\n' >"$M/bin/git"
  printf '#!/bin/sh\n' >"$M/bin/pnpm"
  cp "$M/bin/pnpm" "$M/bin/vp"
  cat >"$M/bin/cp" <<'S'
#!/bin/bash
case "$*" in
  *t3code.service.d*) [ ! -e "$M/añadido-roto" ] || { : >"${*: -1}"; exit 1; } ;;
  *sqlite*|*-m[0-9]*)
    if [ -e "$M/huecos" ]; then
      quedan="$(cat "$M/huecos")"
      [ "$quedan" -gt 0 ] || exit 1
      echo $((quedan - 1)) >"$M/huecos"
    fi ;;
esac
exec /bin/cp "$@"
S
  chmod +x "$M"/bin/*
}
commit=0
desplegar() { # nivel de migración y, si falla, cómo: rota, mudo o fugaz; el resto son opciones
  echo "$1" >"$M/siguiente"
  commit=$((commit + 1))
  echo "c$commit" >"$M/commit"
  repetir "${@:2}"
}
repetir() { /bin/sleep 1.1; timeout 20 bash "$M/repo/personal/desplegar.sh" "$@" >"$M/salida" 2>&1; }
volver() { bash "$M/repo/personal/volver.sh" "$@" >"$M/salida" 2>&1; }
# Un agente: su propio grupo de procesos, que muere cuando se para el servicio.
agente() { # hilo, orden…
  T3CODE_THREAD_ID="$1" setsid bash -c 'echo $$ >"$M/agente"; "$@" >"$M/salida" 2>&1; touch "$M/agente-siguió"; /bin/sleep 30' _ "${@:2}" &
  disown
}
esperar_fin() { for _ in $(seq 200); do grep -qs '^FIN' "$M/casa/activacion.txt" && [ ! -e "$M/activando" ] && return; /bin/sleep 0.1; done; }
sql() { "$NODO" --no-warnings -e 'const d=new (require("node:sqlite").DatabaseSync)(process.argv[1]);const s=d.prepare(process.argv[2]);console.log(/^select/i.test(process.argv[2])?s.all().map((r)=>Object.values(r)[0]).join(","):s.run().changes)' "$M/diario/userdata/statev2.sqlite" "$1"; }
anotar() { sql "INSERT INTO notas VALUES ('$1')" >/dev/null; }
hilo() { sql "INSERT INTO orchestration_v2_projection_threads VALUES ('$1', '$2')" >/dev/null; sql "INSERT INTO orchestration_v2_projection_runs VALUES ('$1', '$3')" >/dev/null; }
notas() { sql "SELECT t FROM notas ORDER BY rowid"; }
estado() { echo "$(cat "$M/casa/actual/nivel") $([ -e "$M/arriba" ] && echo responde || echo caído)"; }
fin() { grep '^FIN' "$M/casa/activacion.txt" | cut -d: -f1; }
con_nota() { grep -l "$1" "$M"/diario/respaldos-fork/*/statev2.sqlite 2>/dev/null | wc -l; }
respaldos() { ls -d "$M"/diario/respaldos-fork/*"${1:-}" 2>/dev/null | wc -l; }
paradas() { wc -l <"$M/paradas"; }
comprobar() { # qué, esperado, obtenido
  if [ "$2" = "$3" ]; then echo "  bien  $1"; else
    echo "  MAL   $1: esperaba «$2» y hay «$3»"
  fi
}

# Cada caso, en su carpeta y a la vez que los demás.
(
echo "1. La versión nueva migra y no responde: vuelve sola"
simular && desplegar 1 && anotar uno
desplegar "2 rota"
comprobar "avisa" "1 FIN MAL" "$? $(fin)"
comprobar "sigue la anterior" "1 responde" "$(estado)"
comprobar "con sus datos, sin los de la fallida" uno "$(notas)"
desplegar "3 rota"
comprobar "y otra vez, si falla la siguiente" "1 responde uno" "$(estado) $(notas)"
) >"$TODO/caso-01" 2>&1 &

(
echo "2. Lo pide un agente que muere al parar el servicio"
simular && desplegar 1 && anotar uno
hilo yo "Mi hilo" running
echo 2 >"$M/siguiente" && echo z1 >"$M/commit" && rm "$M/casa/activacion.txt"
agente yo bash "$M/repo/personal/desplegar.sh"
for _ in $(seq 100); do [ -e "$M/agente-siguió" ] && break; /bin/sleep 0.1; done
comprobar "espera a que acabe su turno" "1 responde 1" "$(estado) $(paradas)"
sql "UPDATE orchestration_v2_projection_runs SET status='completed'" >/dev/null
esperar_fin
comprobar "y entonces lo activa, ya sin el agente" "FIN BIEN 2 responde no" "$(fin) $(estado) $([ -e "$M/agente" ] && echo sí || echo no)"
hilo yo "Mi hilo" running
echo "3 rota" >"$M/siguiente" && echo z2 >"$M/commit" && rm "$M/casa/activacion.txt"
agente yo bash "$M/repo/personal/desplegar.sh" --forzar
esperar_fin
comprobar "forzado y con una versión rota, vuelve sola" "FIN MAL 2 responde uno" "$(fin) $(estado) $(notas)"
) >"$TODO/caso-02" 2>&1 &

(
echo "3. Hay otros hilos trabajando"
simular && desplegar 1
hilo a "Otro hilo" running
desplegar 2
comprobar "se niega sin parar nada" "1 1 responde 1" "$? $(estado) $(paradas)"
comprobar "y dice cuál" 1 "$(grep -c 'Otro hilo' "$M/salida")"
repetir --forzar
comprobar "forzado, sigue, y sin compilar otra vez" "0 2 responde 2" "$? $(estado) $(wc -l <"$M/compilaciones")"
sql "DROP TABLE orchestration_v2_projection_runs" >/dev/null
desplegar 2
comprobar "si no puede saberlo, se niega" 1 "$?"
) >"$TODO/caso-03" 2>&1 &

(
echo "4. Volver con una migración por medio"
simular && desplegar 1 && anotar uno && desplegar 2 && anotar dos
volver
comprobar "a secas se niega sin parar nada" "1 2 responde 2" "$? $(estado) $(paradas)"
volver --con-datos
comprobar "con datos, vuelve a los de entonces" "0 1 responde uno" "$? $(estado) $(notas)"
volver
comprobar "y se puede deshacer" "0 2 responde" "$? $(estado)"
) >"$TODO/caso-04" 2>&1 &

(
echo "5. La base tiene escrituras sin recoger en su diario (-wal)"
simular && desplegar 1 && anotar uno
{ "$NODO" --no-warnings -e '
  const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
  db.prepare("INSERT INTO notas VALUES (?)").run("dos");
  process.kill(process.pid, "SIGKILL")' "$M/diario/userdata/statev2.sqlite"; } 2>/dev/null
[ -s "$M/diario/userdata/statev2.sqlite-wal" ] || echo "  (no ha quedado diario: el caso no prueba nada)"
desplegar "2 rota"
comprobar "no se pierde nada al volver sola" uno,dos "$(notas)"
) >"$TODO/caso-05" 2>&1 &

(
echo "6. No se puede hacer el respaldo (disco lleno)"
simular && desplegar 1 && anotar uno
echo 0 >"$M/huecos"
desplegar 2
comprobar "no activa, y sigue la de antes" "1 FIN NO ACTIVADA 1 responde uno" "$? $(fin) $(estado) $(notas)"
) >"$TODO/caso-06" 2>&1 &

(
echo "7. No arranca ni la nueva ni la de antes"
simular && desplegar 1 && anotar uno
touch "$M/nada-arranca"
desplegar 2
comprobar "lo dice" "1 FIN MAL" "$? $(fin)"
comprobar "y deja puesta la de antes, con sus datos" "1 caído uno" "$(estado) $(notas)"
) >"$TODO/caso-07" 2>&1 &

(
echo "8. Muchos despliegues tras una migración"
simular && desplegar 1 && anotar uno
for _ in 1 2 3 4 5 6 7; do desplegar 2; done
comprobar "queda el respaldo previo a la migración" 1 "$(respaldos -m1)"
comprobar "y cinco más" 6 "$(respaldos)"
comprobar "y tres versiones" 3 "$(ls "$M/casa/versiones" | wc -l)"
comprobar "sin tocar el servicio ni sus otros añadidos" "oficial zona" "$(cat "$HOME/.config/systemd/user/t3code.service") $(cat "$HOME/.config/systemd/user/t3code.service.d/zona.conf")"
comprobar "y con el añadido propio" 0 "$(cmp "$AQUI/fork.conf" "$HOME/.config/systemd/user/t3code.service.d/fork.conf" >/dev/null; echo $?)"
) >"$TODO/caso-08" 2>&1 &

(
echo "9. Se va la luz a media activación"
simular && desplegar 1 && anotar uno && desplegar 2 && anotar dos
hilo a "Otro hilo" running
touch "$M/corte"
desplegar 3 --forzar
comprobar "se queda a medias" "1 3 caído" "$? $(estado)"
volver --con-datos --forzar
comprobar "se vuelve a mano a la de antes, con sus datos" "0 2 responde uno,dos" "$? $(estado) $(notas)"
volver
comprobar "y ya no hay otra a la que volver" "1 1" "$? $(grep -c 'No hay versión anterior' "$M/salida")"
) >"$TODO/caso-09" 2>&1 &

(
echo "10. Se va la luz, pero la nueva funciona"
simular && desplegar 1 && anotar uno
touch "$M/corte"
desplegar 2
systemctl --user start t3code.service
desplegar 3 && anotar dos
volver --con-datos
comprobar "la siguiente sabe volver a ella" "0 2 responde uno" "$? $(estado) $(notas)"
) >"$TODO/caso-10" 2>&1 &

(
echo "11. La nueva acepta la conexión y no contesta"
simular && desplegar 1 && anotar uno
T3FORK_ESPERA=3 desplegar "2 mudo"
comprobar "no se queda colgada, y vuelve sola" "1 FIN MAL 1 responde uno" "$? $(fin) $(estado) $(notas)"
comprobar "y la fallida no queda como anterior" 1 "$(volver; grep -c 'No hay versión anterior' "$M/salida")"
) >"$TODO/caso-11" 2>&1 &

(
echo "12. La nueva responde y se cae después"
simular && desplegar 1 && anotar uno
desplegar "2 fugaz"
comprobar "vuelve sola" "1 FIN MAL 1 responde uno" "$? $(fin) $(estado) $(notas)"
) >"$TODO/caso-12" 2>&1 &

(
echo "13. Cabe el respaldo, pero no lo que haría falta para volver"
simular && desplegar 1 && anotar uno
touch "$M/poco-sitio" && echo 1 >"$M/huecos"
desplegar "2 rota"
comprobar "se niega sin parar nada" "1 FIN NO ACTIVADA 1 responde uno 1" "$? $(fin) $(estado) $(notas) $(paradas)"
) >"$TODO/caso-13" 2>&1 &

(
echo "14. No se puede escribir el añadido"
simular && desplegar 1 && anotar uno
echo "# otro" >>"$M/repo/personal/fork.conf" && touch "$M/añadido-roto"
desplegar 2
comprobar "sigue la de antes, con su añadido" "1 FIN MAL 1 responde uno 0" "$? $(fin) $(estado) $(notas) $(cmp "$M/casa/actual/fork.conf" "$HOME/.config/systemd/user/t3code.service.d/fork.conf" >/dev/null 2>&1; echo $?)"
) >"$TODO/caso-14" 2>&1 &

(
echo "15. Muchos despliegues tras volver con datos"
simular && desplegar 1 && anotar uno && desplegar 2 && anotar dos && volver --con-datos
for _ in 1 2 3 4 5 6 7; do desplegar 2; done
comprobar "queda la única copia de lo hecho con la nueva" 1 "$(con_nota dos)"
) >"$TODO/caso-15" 2>&1 &

(
echo "16. Falla la lectura del nivel nada más activar"
simular && touch "$M/lectura-rota" && desplegar 1
rm "$M/lectura-rota" && desplegar 2
volver
comprobar "volver a esa versión a secas se niega, sin parar nada" "1 2 responde 2" "$? $(estado) $(paradas)"
) >"$TODO/caso-16" 2>&1 &

(
echo "17. Ajustes y secretos"
simular && desplegar 1
mkdir -m 700 "$M/diario/userdata/secrets" && echo x >"$M/diario/userdata/secrets/uno" && echo x >"$M/diario/userdata/settings.json"
desplegar 2
comprobar "van en el respaldo, y cerrados" "700 700 x x" "$(cd "$M"/diario/respaldos-fork/*-m1 && stat -c %a . secrets | xargs) $(cat "$M"/diario/respaldos-fork/*-m1/{secrets/uno,settings.json} | xargs)"
) >"$TODO/caso-17" 2>&1 &

(
echo "18. Dos activaciones a la vez"
simular && desplegar 1
echo "la primera" >"$M/casa/activacion.txt" && touch "$M/activando" "$M/carrera"
desplegar 2
comprobar "la segunda se rechaza, sin pisar lo que cuenta la primera" "1 la primera 1" "$? $(cat "$M/casa/activacion.txt") $(paradas)"
) >"$TODO/caso-18" 2>&1 &

(
echo "19. Se estaba usando el oficial, que ya migró la base más allá"
simular && desplegar 1 && anotar uno
systemctl --user stop t3code.service
rm "$HOME/.config/systemd/user/t3code.service.d/fork.conf" && echo 5 >"$M/oficial"
systemctl --user daemon-reload && systemctl --user start t3code.service
anotar dos
desplegar 3
comprobar "vuelve al oficial, y lo dice" "1 FIN MAL: sigue el T3 oficial, con los datos de antes" "$? $(grep '^FIN' "$M/casa/activacion.txt")"
comprobar "que responde, con sus datos y sin añadido" "responde uno,dos no" "$(estado | cut -d' ' -f2) $(notas) $([ -e "$HOME/.config/systemd/user/t3code.service.d/fork.conf" ] && echo sí || echo no)"
comprobar "sin apuntar su nivel al fork viejo" 1 "$(cat "$M"/casa/versiones/*-c1/respondio)"
desplegar 6
comprobar "y un fork más nuevo sí entra" "0 6 responde uno,dos" "$? $(estado) $(notas)"
) >"$TODO/caso-19" 2>&1 &

(
echo "20. Se va la luz mientras deshace"
simular && desplegar 1 && anotar uno && desplegar 2 && anotar dos
echo '*-c2 *actual.nuevo' >"$M/corte-en"
desplegar "3 rota"
comprobar "se queda a medias" "1 3 rota caído" "$? $(estado)"
volver --con-datos --forzar
comprobar "se vuelve a la de antes, con sus datos" "0 2 responde uno,dos" "$? $(estado) $(notas)"
) >"$TODO/caso-20" 2>&1 &

(
echo "21. Se va la luz al recuperar los datos"
simular && desplegar 1 && anotar uno && desplegar 2 && anotar dos
echo '*.restaurar.sqlite *' >"$M/corte-en"
volver --con-datos
comprobar "lo que se deja atrás ya está marcado" "1 1" "$? $(ls "$M"/diario/respaldos-fork/*-m2/conservar 2>/dev/null | wc -l)"
) >"$TODO/caso-21" 2>&1 &

(
echo "22. El corte daña la base: la salida a mano del README"
simular && desplegar 1 && anotar uno && desplegar 2 && anotar dos
touch "$M/corte"
desplegar 3
base="$M/diario/userdata/statev2.sqlite"
rm -f "$base"-* && head -c 5000 /dev/zero | tr '\0' x >"$base"
volver --con-datos --forzar
comprobar "volver.sh se niega con la base dañada" "1 FIN NO ACTIVADA" "$? $(fin)"
mkdir "$M/apartada" && /bin/mv "$base"* "$M/apartada/" && /bin/cp "$(ls -d "$M"/diario/respaldos-fork/*-m2 | tail -1)/statev2.sqlite" "$base"
volver --con-datos --forzar
comprobar "y con la del respaldo en su sitio, vuelve" "0 2 responde uno,dos" "$? $(estado) $(notas)"
) >"$TODO/caso-22" 2>&1 &

wait
cat "$TODO"/caso-*
bien="$(cat "$TODO"/caso-* | grep -c '^  bien')" fallos="$(cat "$TODO"/caso-* | grep -c '^  MAL')"
echo "$bien bien, $fallos mal."
# Un caso que se corta a la mitad no dice MAL: tienen que salir todas las que hay escritas.
[ "$fallos" -eq 0 ] && [ "$bien" -eq "$(grep -c '^comprobar "' "$AQUI/probar-activacion.sh")" ]
