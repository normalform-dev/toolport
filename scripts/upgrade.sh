#!/usr/bin/env bash
# Takes the newest MCPorter (within package.json's range) and, with --toolbox,
# the newest MCP Toolbox, then runs the contract tests and the full suite.
# If MCPorter fails them, the lockfile is restored so tp keeps the last
# version that passed. Toolbox is a system binary, so a failure there is
# reported with the command to go back.
#
#   scripts/upgrade.sh            # MCPorter only
#   scripts/upgrade.sh --toolbox  # MCPorter and Toolbox (Homebrew)
#   scripts/upgrade.sh --latest   # also allow a new MCPorter major version
set -euo pipefail
cd "$(dirname "$0")/.."

upgrade_toolbox=false
latest=false
for arg in "$@"; do
  case "$arg" in
    --toolbox) upgrade_toolbox=true ;;
    --latest) latest=true ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

mcporter_version() { bun -e "console.log(require('mcporter/package.json').version)"; }
toolbox_version() { toolbox --version | sed 's/^toolbox version //'; }

old_mcporter=$(mcporter_version)
old_toolbox=$(toolbox_version)
cp bun.lock bun.lock.before-upgrade
cp package.json package.json.before-upgrade

if $latest; then bun add mcporter@latest >/dev/null; else bun update mcporter >/dev/null; fi
if $upgrade_toolbox; then brew upgrade mcp-toolbox || true; fi

new_mcporter=$(mcporter_version)
new_toolbox=$(toolbox_version)
echo "MCPorter: $old_mcporter -> $new_mcporter"
echo "Toolbox:  $old_toolbox -> $new_toolbox"

if bun test tests/contract.test.ts && bun test; then
  rm bun.lock.before-upgrade package.json.before-upgrade
  bun run build >/dev/null
  echo "All contract and CLI tests pass; bin/tp rebuilt."
  if [ "$new_toolbox" != "$old_toolbox" ]; then
    echo "Warm Toolbox processes from the old binary idle out on their own; tp starts new ones because the binary's fingerprint changed."
  fi
else
  status=$?
  mv bun.lock.before-upgrade bun.lock
  mv package.json.before-upgrade package.json
  bun install >/dev/null
  echo "Tests failed; package.json and bun.lock restored (MCPorter $(mcporter_version)). The failing contract test names the assumption that changed: see src/upstream/mcporter.ts, src/upstream/toolbox.ts or src/upstream/toolbox-http.ts." >&2
  if [ "$new_toolbox" != "$old_toolbox" ]; then
    echo "Toolbox $new_toolbox failed the tests. Fix src/upstream/toolbox.ts, or go back with: brew uninstall mcp-toolbox && brew install mcp-toolbox@$old_toolbox (if Homebrew still has it)." >&2
  fi
  exit "$status"
fi
