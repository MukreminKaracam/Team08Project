#!/usr/bin/env bash
set -euo pipefail
EMOTION_WEB_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$EMOTION_WEB_ROOT"
if [ ! -x .venv-emotion/bin/python ]; then
  python3 -m venv .venv-emotion
fi
.venv-emotion/bin/python -m pip install --disable-pip-version-check 'torch==2.15.0+cpu' --index-url https://download.pytorch.org/whl/cpu
.venv-emotion/bin/python -m pip install --disable-pip-version-check -r emotion/requirements.lock.txt
.venv-emotion/bin/python emotion/worker.py --download
