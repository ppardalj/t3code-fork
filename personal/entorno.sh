# Variables comunes de los scripts del fork. Se carga con `source`, no se ejecuta.
# En zsh no hay BASH_SOURCE, y $0 es el fichero que se carga.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
# Las versiones compiladas, y cuál se usa.
CASA="${T3FORK_CASA:-$HOME/.t3-fork}"
VERSIONES="$CASA/versiones"
RESULTADO="$CASA/activacion.txt"
# El T3 de diario: el servicio y los datos son los del oficial.
DATOS="${T3FORK_DATOS:-$HOME/.t3}"
BASE="$DATOS/userdata/statev2.sqlite"
RESPALDOS="$DATOS/respaldos-fork"
SERVICIO="${T3FORK_SERVICIO:-t3code.service}"
PUERTO="${T3FORK_PUERTO:-3773}"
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

# Hilos y flujos trabajando ahora, uno por línea. Con un argumento, ese hilo no cuenta.
trabajando() {
  [ -e "$BASE" ] || return 0
  node --no-warnings -e '
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1], { readOnly: true });
    const filas = db.prepare(`
      SELECT coalesce(t.title, r.thread_id) n FROM orchestration_v2_projection_runs r
      LEFT JOIN orchestration_v2_projection_threads t USING (thread_id)
      WHERE r.status IN (\u0027preparing\u0027, \u0027queued\u0027, \u0027starting\u0027, \u0027running\u0027, \u0027waiting\u0027)
        AND r.thread_id <> ?
      UNION SELECT title FROM workflow_runs WHERE status = \u0027running\u0027`).all(process.argv[2] ?? "");
    for (const { n } of filas) console.log(`  - ${n}`);' "$BASE" "${1:-}"
}

# Cambia un enlace de una vez, sin un instante en que no exista.
apuntar() {
  ln -sfn "$2" "$1.nuevo" && mv -T "$1.nuevo" "$1"
}

# Última migración de una base (0 si no hay base). Al abrirla y cerrarla, SQLite recoge en ella lo
# que quedara en su diario de escritura (-wal); con `viva` solo la lee, que es lo que toca en marcha.
nivel_de() {
  [ -e "$1" ] || { echo 0; return; }
  node --no-warnings -e '
    const viva = process.argv[2] === "viva";
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1], { readOnly: viva });
    if (!viva && db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error("base dañada");
    console.log(db.prepare("SELECT max(migration_id) n FROM effect_sql_migrations").get().n ?? 0);
    db.close();' "$1" "${2:-}"
}

# Si caben el respaldo, una vuelta atrás y lo que crezca la base al migrar, con medio giga de margen.
hay_sitio() {
  local base
  base="$(du -cBM "$BASE"* 2>/dev/null | tail -1 | tr -dc 0-9)"
  [ "$(df --output=avail -BM "$DATOS" | tail -1 | tr -dc 0-9)" -ge $((base * 3 + 500)) ]
}

# Copia la base, los ajustes y los secretos, con el servidor parado, a una carpeta nueva
# `<fecha UTC>-m<migración>` que solo lee su dueño. Nunca escribe sobre un respaldo anterior, y si algo
# falla no deja ninguno a medias. Deja la ruta en HECHO.
respaldar() {
  local parcial nivel
  HECHO=""
  [ -e "$BASE" ] || return 0
  mkdir -p "$RESPALDOS" && parcial="$(mktemp -d "$RESPALDOS/.a-medias.XXXXXX")" || return 1
  # shellcheck disable=SC2046
  if (cd "$DATOS/userdata" && cp -a $(ls -d statev2.sqlite* settings.json keybindings.json secrets 2>/dev/null) "$parcial/") &&
    nivel="$(nivel_de "$parcial/statev2.sqlite")" &&
    HECHO="$RESPALDOS/$(date -u +%Y%m%d-%H%M%S-%3N)-m$nivel" &&
    mv -T --update=none-fail "$parcial" "$HECHO" && sync -f "$HECHO"; then
    return 0
  fi
  HECHO=""
  rm -rf "$parcial"
  return 1
}

# Pone la base de un respaldo en su sitio, con el servidor parado.
restaurar() {
  local nueva="$DATOS/userdata/.restaurar.sqlite"
  cp -a "$1/statev2.sqlite" "$nueva" && sync -f "$nueva" || { rm -f "$nueva"; return 1; }
  # Primero fuera los diarios de la base vieja: junto a la recuperada la estropearían.
  rm -f "$BASE"-* && mv "$nueva" "$BASE"
}

# El respaldo más reciente que entiende una versión que llega hasta esa migración.
respaldo_para() {
  local tope="$1" uno
  [ -d "$RESPALDOS" ] || return 0
  ls -1r "$RESPALDOS" | while read -r uno; do
    [ "${uno##*-m}" -gt "$tope" ] || { echo "$RESPALDOS/$uno"; break; }
  done
}

# Quedan los cinco últimos y, siempre, el previo a la última migración y los marcados para conservar.
podar_respaldos() {
  local ultima previo uno
  [ -d "$RESPALDOS" ] || return 0
  ultima="$({ nivel_de "$BASE" viva; ls -1 "$RESPALDOS" | sed 's/.*-m//'; } | sort -n | tail -1)"
  previo="$(respaldo_para "$((ultima - 1))")"
  ls -1r "$RESPALDOS" | tail -n +6 | while read -r uno; do
    [ "$RESPALDOS/$uno" = "$previo" ] || [ -e "$RESPALDOS/$uno/conservar" ] || rm -rf "${RESPALDOS:?}/$uno"
  done
}
