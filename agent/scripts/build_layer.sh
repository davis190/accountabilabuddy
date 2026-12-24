#!/usr/bin/env bash
# Lambda deps layer (arm64, python3.13): the `layer` group from uv.lock → .build/layer/python
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf .build/layer && mkdir -p .build/layer/python
uv export --frozen --quiet --no-dev --only-group layer --no-emit-project -o .build/requirements-layer.txt
uv pip install --quiet --python-platform aarch64-manylinux_2_28 --python-version 3.13 \
  --only-binary=:all: --target .build/layer/python -r .build/requirements-layer.txt
find .build/layer -name "__pycache__" -type d -prune -exec rm -rf {} +
echo "layer: $(du -sh .build/layer | cut -f1)"
