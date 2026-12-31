#!/usr/bin/env bash
# Escribe un enlace nuevo, de un solo uso y 15 minutos, para entrar en la instancia de prueba.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"
exec "$CASA/actual/t3" pair --base-dir "$CASA" --ttl 15m --tailscale --tailscale-serve-port 8443
