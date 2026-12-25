#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$0")"
case "${1:-plus}" in
  plus) plan=plus; default_port=8755 ;;
  basic) plan=basic; default_port=8757 ;;
  *) echo "Укажите basic или plus." >&2; exit 2 ;;
esac
if [[ -n "${KIP_PYTHON:-}" ]]; then
  runner="$KIP_PYTHON"
elif [[ -x .venv/bin/python ]]; then
  runner=.venv/bin/python
elif [[ -x "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3" ]]; then
  runner="$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3"
else
  runner=python3
fi
if ! "$runner" -c 'import openpyxl; from PIL import Image' >/dev/null 2>&1; then
  echo "Нужны Python 3.11+, Pillow и openpyxl." >&2
  echo "Создайте виртуальное окружение, установите зависимости из requirements.txt и укажите путь к Python в KIP_PYTHON." >&2
  exit 1
fi
exec "$runner" server.py --demo --plan "$plan" --port "${2:-$default_port}" --db "data/kip-$plan.sqlite"
