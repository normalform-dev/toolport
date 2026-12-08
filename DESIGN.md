# toolport (`tp`): design

*2026-12-08. Covers the MVP in this repository (tp 0.1.0, MCPorter 0.17.2, MCP Toolbox 1.19.0, Bun 1.4.5).*

## Summary

`tp` lets a developer write database tools in an MCP Toolbox `tools.yaml` and call them immediately as terminal commands, without a build step. By default it starts Toolbox over stdio through MCPorter's keep-alive daemon; with `--engine direct` it runs Toolbox's own HTTP server instead and calls it without MCPorter. Either way the Toolbox process and its database connections survive between commands, and `tp` gets every tool's parameters from Toolbox itself rather than parsing `tools.yaml`.

The MVP works end to end and has 53 passing tests, including contract tests that pin down what `tp` assumes about each upstream project. Against a database with 40 ms round trips, a warm `tp` call takes 114 ms, compared with 404 ms for Toolbox's built-in `toolbox invoke`, which reconnects on every call. Against a database on the same machine, where connecting is cheap, the default engine about ties `toolbox invoke`, while the direct engine takes about half as long as either (28 ms against 50–57 ms on local Postgres). The last section describes the direct engine and what it trades for that speed.

## How a call works

When an agent runs `tp search-orders --customer-id 42`, `tp` does the following:

1. **Find the config.** It looks for the nearest `tools.yaml` (or uses `-f`, `--config-folder`, `--prebuilt`, `--url` or a saved `@link`).
2. **Compute the config's identity.** It hashes the config files' contents, the folder they live in, any prebuilt names, and a fingerprint of the Toolbox binary (its real path, size and modification time). The first 16 hex characters of that hash name everything else that belongs to this version of the config.
3. **Snapshot the config.** It copies the files once to `~/.toolport/snapshots/<id>/` and points Toolbox at the copy, with its working directory set to the original folder so that relative paths still resolve.
4. **Load the tool schemas.** It reads them from `~/.toolport/schemas/<id>.json`. On the first call for a new identity, it asks Toolbox (`tools/list`) and writes that file.
5. **Parse the flags** against the tool's JSON Schema, so a bad value fails with exit code 2 before anything reaches the database.
6. **Take a slot.** It locks the first free slot in a small pool (described under Concurrency), writes an MCPorter server entry for that slot if one doesn't exist, and calls the tool through MCPorter's daemon. The direct engine skips this step and sends the call to its Toolbox HTTP server instead (see the last section).
7. **Print the result.** Toolbox returns one JSON string per row; `tp` parses them into a single JSON array and maps failures to exit codes.

Because the snapshot, the server entry, the warm process and the schema cache are all named by the identity, an edit to `tools.yaml` can never leave the schemas and the server out of step. A changed file gets a new identity, so the next call starts a new Toolbox that loaded exactly that version, and the old process stops on its own after `TP_IDLE_MS`. An unchanged file keeps reusing the same warm process.

## Designed to absorb upstream updates

`tp` depends on two projects that release often, so it keeps its knowledge of each in one file, uses only their public interfaces, and tests its assumptions about them directly.

**MCP Toolbox** is reached only through its command line and the MCP protocol, and all of that lives in `src/upstream/toolbox.ts`. Tool names, parameters, types, defaults and descriptions all come from Toolbox over MCP, so new source types, new parameter types, prebuilt configs and changes to the config format work without any change to `tp`. The file reads `tools.yaml` in only three shallow ways: it hashes the bytes, it finds `${VAR}` references so it can pass those variables through, and it reads group membership (`kind: group`, `kind: toolset`, or a legacy `toolsets:` map) for `--group`. The result normaliser prefers `structuredContent` if Toolbox ever sets it, and otherwise parses the per-row text items it returns today. A Toolbox upgrade changes the binary fingerprint, so `tp` starts new processes on the new binary without being told.

**MCPorter** is reached only through `src/upstream/mcporter.ts`, which uses three public exports (`loadServerDefinitions`, `createRuntime` and `createGeneratedKeepAliveRuntime`), plus `handleDaemonCli` for `tp daemon`. Server definitions are written in MCPorter's documented JSON config format rather than its internal types. `package.json` accepts any MCPorter release below 1.0 (`>=0.17.2 <1.0.0`), and the lockfile pins the version actually tested.

**Contract tests** (`tests/contract.test.ts`) state each assumption as a test: the exports exist, the config format with an object `lifecycle` loads, keep-alive sessions reuse one process, a different `TOOLPORT_SLOT` value gets its own process, Toolbox accepts the flags `tp` passes, `tools/list` returns JSON Schema with `required` and `default`, SQL rows can be recovered by the normaliser, and a SQL error comes back as a tool error. `scripts/upgrade.sh` installs the newest allowed MCPorter (and, with `--toolbox`, the newest Toolbox), runs the contract tests and the full suite, and restores the previous MCPorter if anything fails. A failing contract test names the assumption that changed and the one file that has to change with it.

## Concurrency and the environment

Two behaviours found during the build shaped the runtime.

**Toolbox's stdio server handles one call at a time.** Four calls sent down one stdio connection to a bare Toolbox returned at about 590, 1170, 1780 and 2400 ms. Through MCPorter's daemon the result is the same, because the daemon shares one connection per server. `tp` therefore keeps a pool of up to `TP_SLOTS` (default 4) Toolbox processes per config, which differ only in a `TOOLPORT_SLOT` environment variable that MCPorter counts as part of the process's identity. Each call takes a lock file for the first free slot, so sequential use only ever touches slot 0, and extra processes start only when calls actually overlap. Four parallel calls dropped from about 2.8 s to 0.8 s. Each Toolbox process uses about 60 MB of memory.

**MCPorter's daemon treats the whole inherited environment as part of a process's identity.** Changing one unrelated variable started a new Toolbox process, which means agents running in slightly different shells would each pay for a cold start. `tp` therefore replaces its own environment, before it calls MCPorter, with a fixed set: a few basics (`HOME`, `PATH` and similar), every variable the config references, `GOOGLE_*`, `XDG_*` and `MCPORTER_*` variables, prefixes for `--prebuilt` sources (`postgres` passes `POSTGRES_*`), and anything named in `TP_PASS_ENV`. Callers whose environments differ in other ways now share one warm process. Callers with different database credentials still get separate processes, which is correct.

## Measurements

Each figure is the mean wall time of 20 to 30 runs, taken with `scripts/bench.sh` on an Apple Silicon Mac under moderate load (load average about 6.5, where starting `/usr/bin/true` takes 12 ms). The query is `search-orders`, returning two to five rows. The 40 ms case puts a proxy that delays each packet by 20 ms in each direction in front of the same Postgres container.

| Per call | Local SQLite | Local Postgres | Postgres, 40 ms round trips |
|---|---|---|---|
| `toolbox invoke` | 42 ms | 54 ms | 404 ms |
| `tp`, warm | 48 ms | 57 ms | 114 ms |
| `tp --cold` (fresh Toolbox through MCPorter) | 195 ms | 215 ms | 568 ms |
| Eight parallel callers, `toolbox invoke` | 146 ms | 236 ms | 494 ms |
| Eight parallel callers, warm `tp` | 297 ms | 258 ms | 255 ms |

Two other clients were measured against a warm Toolbox on local Postgres, under heavier load (load average about 9): MCPorter's generated CLI (`tp build`) took 229 ms per call, while a direct HTTP request to Toolbox's HTTP server from a small Go program took 22 ms.

A warm `tp` call breaks down as follows: starting a compiled Bun program takes about 19 ms, loading MCPorter's client library about 11 ms (it measured 40 ms earlier in the day, on Bun 1.3.8 and under heavier load; both builds used bytecode compilation, so the drop comes from the Bun upgrade and the lighter load, in an unknown mix), and the call through MCPorter's daemon to Toolbox and back about 10 ms. The rest is reading the config, hashing it and taking a pool slot. The warm path wins as soon as opening a database connection costs more than a few tens of milliseconds, which is the case for remote databases, TLS, and cloud databases that authenticate with IAM. Against an embedded or local database, `toolbox invoke` is just as fast for single calls and faster for bursts of parallel calls, because eight `toolbox invoke` processes run fully in parallel while `tp` shares four warm processes between them.

## Failures and timeouts

`tp` maps every failure to an exit code that an agent can act on: 1 when the tool itself reported an error (such as a SQL error), 2 for anything wrong with the command or the config (checked before Toolbox is involved, including arguments given as JSON), 3 when Toolbox could not start or lost its connection, and 4 when the call timed out. When Toolbox exits before answering, which is what happens when it cannot reach the database, the message suggests running the Toolbox command that `tp doctor` prints, to see Toolbox's own error.

A timed-out call keeps running inside Toolbox, and because Toolbox's stdio loop handles one call at a time, the next call to the same process would wait behind it. `tp` therefore marks that pool slot unavailable for `TP_TIMEOUT_COOLDOWN_MS` (30 seconds by default), so later calls use another process. In a test, the call after a timeout took 186 ms instead of 5.7 s.

The direct engine needs no cooldown, because Toolbox's HTTP server keeps answering other calls while a timed-out query finishes. When its Toolbox cannot start, the error message carries Toolbox's own last log lines instead of a hint. A run file left behind by a crash or a reboot is not trusted on its pid alone: `tp` also requires the supervisor to be alive, and before signalling either recorded process it checks the process's command line, so it never stops an unrelated program that reused the pid.

## Security

A `tp` command has none of the approval prompts or audit trail of an MCP client, so `tools.yaml` and the database user's privileges are the security boundary; the user docs (`docs/security.md`) tell users to give agents a read-only user or a read-only `--group`. Connection secrets stay in environment variables, and a test confirmed that `tp build` does not embed them in the compiled binary. `~/.toolport` is created with mode 0700, because its snapshots are copies of `tools.yaml`, which may contain inline passwords. With the default engine, the warm processes are owned by MCPorter's daemon, which listens on a per-user Unix socket. The direct engine's servers listen on loopback TCP ports with no authentication; the last section covers what that exposes.

## Known limits

- Every config version and every pool slot is a separate Toolbox process until it idles out (10 minutes by default). Editing `tools.yaml` repeatedly during development leaves several old processes running for that long; `tp daemon stop` (MCPorter engine) or `tp stop --all` (direct engine) ends them at once.
- A schema change made by upgrading Toolbox in place (same path, same size and modification time) would not be noticed. Package managers always change at least the modification time.
- `--url` targets cache the tool list for 60 seconds, because the server owns its own config.
- `tp build` records the Toolbox path as found on `PATH` (for example `/opt/homebrew/bin/toolbox`), so it survives Homebrew upgrades, but the generated CLI does not apply `tp`'s fixed environment or its pool. It also points Toolbox at the config snapshot in the builder's `~/.toolport`, which is private to that user, so the binary runs only under the account that built it and cannot be shared.

## The direct engine

The MVP first shipped with only the MCPorter engine, and this section weighed three options: keep it, add a direct engine beside it, or rewrite `tp` in Go. Adam chose the second, so `--engine direct` (or `TP_ENGINE`, or a link's saved setting) now selects an engine that does not use MCPorter at all. MCPorter stays the default and still backs `--cold`, `tp build` and `tp daemon`.

**How it works.** `src/direct.ts` keeps one Toolbox HTTP server per config identity and environment. The key is the config id plus a hash of the environment `tp` passes to Toolbox, because different credentials must reach different servers. On the first call, the caller takes a lock file and starts a small detached supervisor, `tp __serve`, which receives its instructions and the database credentials through its environment, so no secret is written to disk. The supervisor picks a free port, starts Toolbox with `--address 127.0.0.1 --allowed-hosts 127.0.0.1`, waits until `tools/list` answers, and writes `~/.toolport/run/<key>.json` with the port and both process ids. If Toolbox cannot start, the supervisor writes Toolbox's last log lines to `<key>.err`, and the caller reports them with exit code 3. Every call touches the run file, so its modification time is the last time the server was used. The supervisor checks once a second and stops Toolbox when it has been idle for `TP_IDLE_MS`, when Toolbox has exited, or when `tp stop` has removed the run file. A caller that finds the recorded Toolbox dead removes the run file and starts a new server, and a refused connection during a call is retried once against a new server, because the request was never sent.

**The client** (`src/upstream/toolbox-http.ts`) sends each request as one stateless JSON-RPC POST, with `MCP-Protocol-Version: 2025-06-18`, over a raw TCP socket rather than `fetch`, because `fetch`'s first use in a compiled Bun binary costs tens of milliseconds. MCPorter is loaded lazily, so a direct call never pays the cost of loading it. Toolbox's HTTP server handles concurrent requests, so the direct engine needs no pool and no timeout cooldown: a timed-out query keeps running in Toolbox without blocking other calls. The CLI test suite passes on both engines (`TP_ENGINE=direct bun test tests/cli.test.ts`), including a 20,000-row result. Contract tests check that Toolbox accepts the HTTP flags, answers stateless calls at that protocol version, and rejects requests whose `Host` header is not the loopback address.

**Measured on 2026-12-08** with `scripts/bench.sh` (40 runs each, load average about 5), on the same examples as above:

| Per call | Local SQLite | Local Postgres |
|---|---|---|
| `toolbox invoke` | 50 ms | 50 ms |
| `tp`, warm, MCPorter engine | 45 ms | 57 ms |
| `tp`, warm, direct engine | 24 ms | 28 ms |
| Eight parallel callers, `toolbox invoke` | 167 ms | 204 ms |
| Eight parallel callers, MCPorter engine | 219 ms | 288 ms |
| Eight parallel callers, direct engine | 105 ms | 109 ms |

A direct call also uses less memory in the `tp` process (27 MB against 48 MB), because MCPorter's client is never loaded. The 40 ms latency case was not rerun; since the direct engine removes a fixed cost on the client side, it should save the same 20–30 ms there.

**What it costs.** `tp` now owns port allocation, readiness checks, idle shutdown and crash recovery for this engine, which the MCPorter daemon handles for the default one. The larger cost is security: Toolbox listens on a loopback TCP port with no authentication, so any local process, including one belonging to another user, can call the tools while the server runs. The `Host` check stops web pages from reaching it through DNS rebinding, but not local programs. The user docs say to use the direct engine only on a single-user machine and with a read-only database user. A per-user Unix socket would close this gap, but Toolbox's HTTP server listens only on TCP today.
