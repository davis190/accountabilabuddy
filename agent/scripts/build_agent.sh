#!/usr/bin/env bash
# AgentCore Runtime direct-code-deploy zip: arm64 wheels + abbagent + main.py at the root → .build/agent.zip
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=.build/agent
rm -rf "$OUT" .build/agent.zip && mkdir -p "$OUT"
uv export --frozen --quiet --no-dev --group agent --no-emit-project -o .build/requirements-agent.txt
uv pip install --quiet --python-platform aarch64-manylinux_2_28 --python-version 3.13 \
  --only-binary=:all: --target "$OUT" -r .build/requirements-agent.txt
for f in "$OUT"/bin/*; do [ -f "$f" ] && sed -i.bak '1s|^#!.*python.*$|#!/usr/bin/env python3|' "$f" && rm -f "$f.bak"; done
cp -R src/abbagent "$OUT/abbagent"
cp agent_main.py "$OUT/main.py"
find "$OUT" -name "__pycache__" -type d -prune -exec rm -rf {} +
find "$OUT" -type d -exec chmod 755 {} + && find "$OUT" -type f -exec chmod 644 {} +
chmod 755 "$OUT/bin/"* 2>/dev/null || true
(cd "$OUT" && zip -qr -X ../agent.zip .)
echo "agent package: $(du -sh "$OUT" | cut -f1) unzipped, $(du -h .build/agent.zip | cut -f1) zipped"
