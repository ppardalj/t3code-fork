# Variables comunes de los scripts del fork. Se carga con `source`, no se ejecuta.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CASA="${T3FORK_CASA:-$HOME/.t3-fork}"
VERSIONES="$CASA/versiones"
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
