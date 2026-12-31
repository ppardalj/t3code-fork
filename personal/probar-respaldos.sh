#!/usr/bin/env bash
# Ensaya desplegar.sh y volver.sh con un servidor simulado, en una carpeta temporal: ni compila ni
# toca la instancia. Comprueba que un despliegue que sale mal nunca deja sin vuelta atrás.
#   personal/probar-respaldos.sh [carpeta con los guiones a probar]
set -uo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUIONES="$(cd "${1:-$AQUI}" && pwd)"
NODO="$(source "$AQUI/entorno.sh" && command -v node)"
fallos=0
TODO="$(mktemp -d)"
trap 'rm -rf "$TODO"' EXIT

# Un programa simulado por fichero. `systemctl start` arranca la versión activa como lo haría T3:
# migra la base hasta su nivel, y se niega si la base ya va por delante.
simular() {
  M="$(mktemp -d -p "$TODO")"
  mkdir -p "$M/repo" "$M/bin" "$M/casa/userdata" "$M/home"
  cp -r "$GUIONES" "$M/repo/personal"
  export M NODO HOME="$M/home" T3FORK_CASA="$M/casa" T3FORK_HERRAMIENTAS="$M/bin" T3FORK_MONITOR="$M"
  cat >"$M/bin/node" <<'S'
#!/bin/bash
case "$*" in
  *build-exe*) exit 0 ;;
  *build-cli-archive*)
    while [ $# -gt 0 ]; do [ "$1" = --output-dir ] && salida="$2"; shift; done
    mkdir -p "$M/paquete/t3-x" && /bin/cp "$M/siguiente" "$M/paquete/t3-x/nivel"
    printf '#!/bin/sh\n' >"$M/paquete/t3-x/t3" && chmod +x "$M/paquete/t3-x/t3"
    exec tar czf "$salida/t3-x.tar.gz" -C "$M/paquete" t3-x ;;
esac
exec "$NODO" "$@"
S
  cat >"$M/bin/systemctl" <<'S'
#!/bin/bash
case "$*" in
  *" stop "*) rm -f "$M/arriba" ;;
  *" start "*) exec "$NODO" --no-warnings "$M/servidor.mjs" ;;
esac
S
  cat >"$M/servidor.mjs" <<'S'
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
const { M } = process.env;
const [nivel, rota] = readFileSync(`${M}/casa/actual/nivel`, "utf8").trim().split(" ");
const db = new DatabaseSync(`${M}/casa/userdata/statev2.sqlite`);
db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS effect_sql_migrations(migration_id INTEGER)");
db.exec("CREATE TABLE IF NOT EXISTS notas(t TEXT)");
const { n } = db.prepare("SELECT coalesce(max(migration_id), 0) n FROM effect_sql_migrations").get();
if (n > Number(nivel)) process.exit(0);
if (n < Number(nivel)) db.exec(`INSERT INTO effect_sql_migrations VALUES (${nivel})`);
if (rota === undefined) writeFileSync(`${M}/arriba`, "");
db.close();
S
  printf '#!/bin/sh\n[ -e "$M/arriba" ]\n' >"$M/bin/curl"
  printf '#!/bin/sh\n[ "$1" = 1 ] || exec /bin/sleep "$1"\n' >"$M/bin/sleep"
  printf '#!/bin/sh\ncase "$*" in status*) ;; describe*) echo v1 ;; *) echo abc ;; esac\n' >"$M/bin/git"
  printf '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done; shift; exec "$@"\n' >"$M/bin/systemd-run"
  printf '#!/bin/sh\n' >"$M/bin/pnpm"
  cp "$M/bin/pnpm" "$M/bin/vp"
  printf '#!/bin/sh\ncase "$*" in *sqlite*) ;; *) exec /bin/cp "$@" ;; esac\n[ ! -e "$M/disco-lleno" ] || { echo "cp: No space left on device" >&2; exit 1; }\nexec /bin/cp "$@"\n' >"$M/bin/cp"
  chmod +x "$M"/bin/*
}
desplegar() { # nivel de migración y, si acaso, cómo sale mal
  echo "$*" >"$M/siguiente"
  /bin/sleep 1.1 # las versiones llevan la hora en el nombre
  bash "$M/repo/personal/desplegar.sh" >>"$M/salida" 2>&1
}
volver() { bash "$M/repo/personal/volver.sh" "$@" >>"$M/salida" 2>&1; }
sql() { "$NODO" --no-warnings -e 'const d=new (require("node:sqlite").DatabaseSync)(process.argv[1]);const s=d.prepare(process.argv[2]);console.log(/^select/i.test(process.argv[2])?s.all().map((r)=>Object.values(r)[0]).join(","):s.run().changes)' "$M/casa/userdata/statev2.sqlite" "$1"; }
anotar() { sql "INSERT INTO notas VALUES ('$1')" >/dev/null; }
notas() { sql "SELECT t FROM notas ORDER BY rowid"; }
en_uso() { cat "$M/casa/actual/nivel"; }
comprobar() { # qué, esperado, obtenido
  if [ "$2" = "$3" ]; then echo "  bien  $1"; else
    echo "  MAL   $1: esperaba «$2» y hay «$3»"
    fallos=$((fallos + 1))
  fi
}
arriba() { [ -e "$M/arriba" ] && echo sí || echo no; }

echo "1. La versión nueva migra y no arranca"
simular && desplegar 1 && anotar uno
desplegar 2 rota
volver
volver
volver --con-datos
comprobar "vuelve la versión anterior" 1 "$(en_uso)"
comprobar "y responde" sí "$(arriba)"
comprobar "con sus datos" uno "$(notas)"

echo "2. La anterior se cayó y dejó el diario de escritura sin recoger"
simular && desplegar 1 && anotar uno
{ "$NODO" --no-warnings -e '
  const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
  db.prepare("INSERT INTO notas VALUES (?)").run("dos");
  process.kill(process.pid, "SIGKILL")' "$M/casa/userdata/statev2.sqlite"; } 2>/dev/null
[ -s "$M/casa/userdata/statev2.sqlite-wal" ] || echo "  (no ha quedado diario: el caso no prueba nada)"
desplegar 1
volver && anotar tres
volver
volver --con-datos
comprobar "no se pierde nada de lo escrito" uno,dos,tres "$(notas)"

echo "3. No se puede hacer el respaldo (disco lleno)"
simular && desplegar 1 && anotar uno
touch "$M/disco-lleno"
desplegar 2 && salida=0 || salida=1
comprobar "el despliegue sale con error" 1 "$salida"
comprobar "sigue la versión anterior" "1 sí" "$(en_uso) $(arriba)"
comprobar "y la base no se ha migrado" 1 "$(sql 'SELECT max(migration_id) FROM effect_sql_migrations')"

echo "4. Dos despliegues seguidos salen mal"
simular && desplegar 1 && anotar uno
desplegar 2 rota
desplegar 3 rota
volver --con-datos
comprobar "vuelve a la última que respondió" "1 sí" "$(en_uso) $(arriba)"
comprobar "con sus datos" uno "$(notas)"

echo "5. Muchos despliegues tras una migración"
simular && desplegar 1 && anotar uno
for _ in 1 2 3 4 5 6 7; do desplegar 2; done
comprobar "queda el respaldo previo a la migración" 1 "$(ls -d "$M"/casa/respaldos/*-m1 2>/dev/null | wc -l)"
comprobar "y no más de seis en total" sí "$([ "$(ls "$M/casa/respaldos" 2>/dev/null | wc -l)" -le 6 ] && echo sí || echo no)"

[ "$fallos" -eq 0 ] && echo "Todo bien." || echo "$fallos mal."
exit "$((fallos > 0))"
