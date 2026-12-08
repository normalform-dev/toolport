#!/usr/bin/env bash
# Compares per-call latency of `toolbox invoke`, a cold tp call and warm tp
# calls through each engine, sequentially and with parallel callers. Needs hyperfine and a built bin/tp.
# Usage: scripts/bench.sh <example-dir> <tool> '<json-args>' <tp-flags...>
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="$1"; tool="$2"; json="$3"; shift 3
cd "$dir"
"$root/bin/tp" "$tool" "$@" >/dev/null   # warm the process and the schema cache
"$root/bin/tp" --engine direct "$tool" "$@" >/dev/null
hyperfine -N --warmup 3 --runs "${RUNS:-30}" --export-markdown "${OUT:-/dev/null}" \
  -n 'toolbox invoke' "toolbox --config tools.yaml --log-level error invoke $tool '$json'" \
  -n 'tp --cold' "$root/bin/tp $tool $* --cold" \
  -n 'tp (warm, mcporter engine)' "$root/bin/tp $tool $*" \
  -n 'tp (warm, direct engine)' "$root/bin/tp --engine direct $tool $*"
par() { local s e; s=$(date +%s%N); for _ in 1 2 3 4 5 6 7 8; do "$@" >/dev/null & done; wait; e=$(date +%s%N); echo "$(( (e - s) / 1000000 ))"; }
echo "8 parallel callers, wall time (ms):"
echo "  toolbox invoke: $(par toolbox --config tools.yaml --log-level error invoke "$tool" "$json")"
echo "  tp mcporter:     $(par "$root/bin/tp" "$tool" "$@")"
echo "  tp direct:       $(par "$root/bin/tp" --engine direct "$tool" "$@")"
