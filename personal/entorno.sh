# Variables comunes de los scripts del fork. Se carga con `source`, no se ejecuta.
# En zsh no hay BASH_SOURCE, y $0 es el fichero que se carga.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
CASA="${T3FORK_CASA:-$HOME/.t3-fork}"
VERSIONES="$CASA/versiones"
RESPALDOS="$CASA/respaldos"
BASE="$CASA/userdata/statev2.sqlite"
SERVICIO=t3code-fork.service
PUERTO=3873
# Node, pnpm y patchelf propios: el sistema tiene otros y otros proyectos dependen de ellos.
HERRAMIENTAS="${T3FORK_HERRAMIENTAS:-$HOME/.local/share/t3fork-toolchain/node-v26.15.1-linux-x64/bin}"
export PATH="$HERRAMIENTAS:$REPO/node_modules/.bin:$PATH"

# Cada paso pesado va con tope de memoria: la máquina es compartida.
con_tope() {
  local tope="$1"
  shift
  systemd-run --user --scope --quiet --collect -p "MemoryMax=$tope" -p MemorySwapMax=0 -- \
    timeout -k 10 900 "$@"
}

esperar_servidor() {
  for _ in $(seq 60); do
    curl -fsS -o /dev/null "http://127.0.0.1:$PUERTO/" 2>/dev/null && return 0
    sleep 1
  done
  return 1
}

# Cambia un enlace de una vez, sin un instante en que no exista.
apuntar() {
  ln -sfn "$2" "$1.nuevo" && mv -T "$1.nuevo" "$1"
}

# Última migración de una base (0 si no hay base). Al abrirla y cerrarla, SQLite recoge en ella lo
# que quedara en su diario de escritura (-wal).
nivel_de() {
  [ -e "$1" ] || { echo 0; return; }
  node --no-warnings -e '
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
    if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error("base dañada");
    console.log(db.prepare("SELECT max(migration_id) n FROM effect_sql_migrations").get().n ?? 0);
    db.close();' "$1"
}

# Copia la base, con el servidor parado, a una carpeta nueva `<fecha>-m<migración>`. Nunca escribe
# sobre un respaldo anterior, y si algo falla no deja ninguno a medias.
respaldar() {
  local parcial nivel
  [ -e "$BASE" ] || return 0
  mkdir -p "$RESPALDOS" && parcial="$(mktemp -d "$RESPALDOS/.a-medias.XXXXXX")" || return 1
  if cp -a "$BASE"* "$parcial/" && nivel="$(nivel_de "$parcial/statev2.sqlite")" &&
    mv -T --update=none-fail "$parcial" "$RESPALDOS/$(date +%Y%m%d-%H%M%S-%3N)-m$nivel"; then
    return 0
  fi
  rm -rf "$parcial"
  return 1
}

# El respaldo más reciente que entiende una versión que llega hasta esa migración.
respaldo_para() {
  local tope="$1" uno
  [ -d "$RESPALDOS" ] || return 0
  ls -1r "$RESPALDOS" | while read -r uno; do
    [ "${uno##*-m}" -gt "$tope" ] || { echo "$RESPALDOS/$uno"; break; }
  done
}

# Quedan los cinco últimos y, siempre, el previo a la última migración.
podar_respaldos() {
  local ultima previo uno
  [ -d "$RESPALDOS" ] || return 0
  ultima="$({ nivel_de "$BASE"; ls -1 "$RESPALDOS" | sed 's/.*-m//'; } | sort -n | tail -1)"
  previo="$(respaldo_para "$((ultima - 1))")"
  ls -1r "$RESPALDOS" | tail -n +6 | while read -r uno; do
    [ "$RESPALDOS/$uno" = "$previo" ] || rm -rf "${RESPALDOS:?}/$uno"
  done
}

# Una versión que ha respondido guarda hasta qué migración llega: es lo que permite volver a ella.
marcar_buena() { nivel_de "$BASE" >"$1/respondio"; }
