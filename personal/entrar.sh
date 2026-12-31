#!/usr/bin/env bash
# Escribe un enlace nuevo, de un solo uso y 15 minutos, para entrar en el T3 de diario desde la
# tailnet. Con --prueba, en el que levanta `desplegar.sh --probar`.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/entorno.sh"
donde=(--base-dir "$DATOS")
[ "${1:-}" != "--prueba" ] || donde=(--base-dir "$CASA" --tailscale-serve-port 8443)
exec "$CASA/actual/t3" pair "${donde[@]}" --ttl 15m --tailscale
