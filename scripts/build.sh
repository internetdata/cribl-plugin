#!/bin/bash
# Writes the Pack as the .crbl file Cribl imports: bash scripts/build.sh <file>
set -euo pipefail
out="$(realpath "${1:?usage: build.sh <file>}")"
cd "$(dirname "$0")/.."
tar -czf "$out" README.md LICENSE package.json default data
