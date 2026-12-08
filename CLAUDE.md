# toolport (`tp`)

Runs MCP Toolbox database tools as terminal commands through MCPorter. Read `DESIGN.md` before changing how calls flow; `README.md` and `docs/` are the user guide; `examples/` holds the configs they use, so keep the two in step.

- Bun only: `bun test`, `bun run build` (compiles `bin/tp` with `--bytecode`, so no top-level `await` in `src/`), `bun run typecheck`.
- Upstream knowledge stays in one file per project: `src/upstream/mcporter.ts` is the only importer of `mcporter` (public exports only), and `src/upstream/toolbox.ts` (command line, config) plus `src/upstream/toolbox-http.ts` (the HTTP client the direct engine uses) hold everything tp knows about Toolbox. Do not parse `tools.yaml` beyond what that file already does; tool schemas come from Toolbox over MCP.
- Every new assumption about MCPorter or Toolbox gets a test in `tests/contract.test.ts`. `scripts/upgrade.sh` relies on those tests to accept or reject upstream releases.
- Tests run their own MCPorter daemon (`MCPORTER_DAEMON_DIR`) and tp state (`TP_HOME`); keep it that way so tests never touch the user's warm processes.
- Two engines: `mcporter` (default, stdio through MCPorter's daemon, `src/pool.ts`) and `direct` (`src/direct.ts`, Toolbox's HTTP server run by a `tp __serve` supervisor). Behaviour and exit codes must match across both; `tests/direct.test.ts` covers the direct one.
- Exit codes (0 ok, 1 tool error, 2 usage, 3 connection, 4 timeout) are part of the interface.
