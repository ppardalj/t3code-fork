#!/usr/bin/env bash
# Lleva el fork a otra versión del original, en una rama y un worktree aparte. No despliega, no
# publica y no mueve la rama de partida.
#   personal/actualizar.sh <tag> [rama]   empieza; rama es la de partida, `personal` si no se dice
#   personal/actualizar.sh --seguir       sigue desde el worktree nuevo, tras arreglar lo que paró
# Sale con 0 si todo es mecánico, con 2 si hace falta criterio y con 1 si algo no se puede hacer.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"

MINIMO_MB=8000
# Donde un cambio del original puede tocarle a YouTrack sin dar conflicto.
ZONA=(
  packages/source-control-core/src/server/IssueTracker.ts
  packages/source-control-core/src/server/IssueTrackerHost.ts
  packages/contracts/src/issue.ts
  packages/issue-tracker-jira packages/issue-tracker-linear
  apps/server/src/issue apps/server/src/mcp/toolkits/issues
  apps/web/src/components/issue apps/web/src/components/settings/IssueTrackerSettings.tsx
  packages/client-runtime/src/issue\*.ts packages/client-runtime/src/state/issue\*.ts
)

parar() {
  printf '\n== HACE FALTA CRITERIO: %s\n' "$1"
  shift
  printf '%s\n' "$@"
  exit 2
}
imposible() {
  printf 'No sigo: %s\n' "$*" >&2
  exit 1
}
paso() { printf '== %s (%s s)\n' "$1" "$SECONDS"; }
base_de() { git describe --tags --abbrev=0 --match 'v*' "$1"; }

if [ "${1:-}" = "--seguir" ]; then
  rama="$(git -C "$REPO" branch --show-current)"
  partida="$(git -C "$REPO" config "branch.$rama.partida" || true)"
  [ -n "$partida" ] || imposible "esto no es un worktree creado por este guion."
  nuevo="$REPO"
  cd "$nuevo"
  [ -z "$(git status --porcelain)" ] || imposible "hay cambios sin confirmar en $nuevo."
  tag="$(base_de HEAD)"
else
  tag="${1:?Uso: personal/actualizar.sh <tag> [rama] | --seguir}"
  origen="${2:-personal}"
  cd "$REPO"
  partida="$(git rev-parse --verify --quiet "$origen^{commit}")" || imposible "no existe $origen."
  rama="update/${tag##*.}"
  principal="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
  nuevo="$(dirname "$principal")/worktrees/$(basename "$principal")-${tag##*.}"
  git show-ref --verify --quiet "refs/heads/$rama" && imposible "ya existe la rama $rama."
  [ ! -e "$nuevo" ] || imposible "ya existe $nuevo."
  libres="$(df -BM --output=avail "$principal" | tail -1 | tr -dc 0-9)"
  [ "$libres" -ge "$MINIMO_MB" ] || imposible "quedan $libres MB de disco y pido $MINIMO_MB."

  paso "Traer $tag"
  git fetch --quiet --no-tags original "refs/tags/$tag:refs/tags/$tag"
  paso "Rebase en $rama"
  git worktree add --quiet -b "$rama" "$nuevo" "$partida"
  git config "branch.$rama.partida" "$partida"
  cd "$nuevo"
  if ! git rebase --onto "$tag" "$(base_de "$partida")" >/dev/null 2>&1; then
    parar "el rebase choca en $(git log -1 --format='«%s»' REBASE_HEAD)" \
      "$(git diff --name-only --diff-filter=U)" "" \
      "Resuélvelo en $nuevo, acaba con «git rebase --continue» y después:" \
      "  $nuevo/personal/actualizar.sh --seguir"
  fi
fi

source "$nuevo/personal/entorno.sh"
antes="$(base_de "$partida")"
dudas=()

# «=» es un commit que llega igual; cualquier otra cosa se adaptó, sobra o falta.
distintos="$(git range-diff --no-color -s "$antes..$partida" "$tag..HEAD" | grep -vE '^ *[0-9]+: +[0-9a-f]+ = ' || true)"
[ -z "$distintos" ] || dudas+=("Commits que no han llegado iguales:" "$distintos" "")

pide="$(node -p 'const p = require("./package.json"); [p.engines.node, p.packageManager.split("@")[1].split("+")[0]].join(" ")')"
tengo="$(node -p 'process.versions.node') $(cd / && pnpm --version)"
[ "$pide" = "$tengo" ] || parar "el original pide otro Node o pnpm" \
  "Pide «$pide» y en $HERRAMIENTAS hay «$tengo»." \
  "Instálalos aparte, cambia HERRAMIENTAS en personal/entorno.sh, confírmalo y usa --seguir."

registros="$(mktemp -d)"
paso "Instalar"
con_tope 5G pnpm install --frozen-lockfile --prefer-offline >"$registros/instalar.log" 2>&1 ||
  parar "no instala" "$(tail -20 "$registros/instalar.log")" "Si es el lockfile: pnpm install, confirmar y --seguir."

# Los tests de la web piden un Chromium concreto; vale el Chrome del sistema puesto en su sitio.
export PLAYWRIGHT_BROWSERS_PATH="$HERRAMIENTAS/../../navegadores"
revision="$(cd apps/server && node -p 'require(path.join(path.dirname(require.resolve("playwright-core/package.json")), "browsers.json")).browsers.find((b) => b.name === "chromium-headless-shell").revision')"
navegador="$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-$revision/chrome-headless-shell-linux64/chrome-headless-shell"
if [ ! -x "$navegador" ] && command -v google-chrome >/dev/null; then
  mkdir -p "$(dirname "$navegador")"
  printf '#!/bin/sh\nexec google-chrome --headless=new "$@"\n' >"$navegador"
  chmod +x "$navegador"
fi

paso "Tests"
probar() {
  local nombre="$1" carpeta="$2" tope="$3"
  shift 3
  (cd "$carpeta" && con_tope "$tope" vp test run "$@") >"$registros/$nombre.log" 2>&1 ||
    echo "$nombre: $registros/$nombre.log" >>"$registros/fallos"
}
probar youtrack packages/issue-tracker-youtrack 1G &
probar servidor apps/server 3G src/issue src/mcp/toolkits/issues &
probar cliente packages/client-runtime 2G src/issue src/state/issue &
probar web apps/web 3G src/components/issue src/components/settings/settingsSearch.test.ts &
wait
paso "check:changed"
con_tope 7G vp run check:changed "$tag" --compact >"$registros/check.log" 2>&1 ||
  echo "check:changed: $registros/check.log" >>"$registros/fallos"
[ ! -e "$registros/fallos" ] || parar "hay comprobaciones en rojo" "$(cat "$registros/fallos")" \
  "Arréglalas, confirma y usa --seguir. Si fallan también en $tag sin nuestros commits, son suyas."

cambios="$(git diff --stat=110 "$antes" "$tag" -- "${ZONA[@]}")"
[ -z "$cambios" ] || dudas+=("Cambios del original en la zona de tareas, por si a YouTrack le tocan:" "$cambios"
  "Léelos con: git -C $nuevo log -p $antes..$tag -- packages/issue-tracker-jira …" "")
migraciones="$(git diff --name-only --diff-filter=A "$antes" "$tag" -- apps/server/src/persistence/Migrations)"
[ -z "$migraciones" ] || dudas+=("Migra la base de datos; para volver atrás hará falta «volver.sh --con-datos»:" "$migraciones" "")

paso "Todo en verde sobre $tag, en $nuevo"
[ "${#dudas[@]}" -eq 0 ] || parar "en verde, pero léelo antes de desplegar" "${dudas[@]}" "Lista completa: personal/README.md, «Actualizar»."
echo "Siguiente: $nuevo/personal/desplegar.sh"
