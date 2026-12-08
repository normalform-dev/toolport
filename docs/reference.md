# Reference

## Commands

| Command | What it does |
|---|---|
| `tp` | Lists the tools. In a terminal it prints a table; otherwise JSON with each tool's name and description |
| `tp <tool> [--param value ...]` | Calls a tool |
| `tp <tool> --help` | Shows a tool's parameters without calling it |
| `tp schema [<tool>]` | Prints input schemas as JSON Schema, for one tool or all of them |
| `tp call <tool> ...` | Calls a tool whose name is also a `tp` command, such as a tool named `schema` |
| `tp link <name>` | Saves the current target, so `tp @<name> ...` works from any folder |
| `tp unlink <name>` | Removes a saved target |
| `tp links` | Prints the saved targets as JSON |
| `tp build <name> [-o <path>]` | Compiles a standalone command with MCPorter ([guide](guides/standalone-command.md)) |
| `tp doctor` | Prints versions, the target, the engine, the environment Toolbox gets and the exact Toolbox command |
| `tp ps` | Lists the Toolbox servers the direct engine is running |
| `tp stop` | Stops the direct engine's server for the current target |
| `tp stop --all` | Stops every direct-engine server |
| `tp daemon status\|stop\|restart` | Manages MCPorter's background service, which holds the default engine's Toolbox processes. `stop` ends every MCPorter background server you run, not only `tp`'s |
| `tp --version` | Prints the version |

## Target options

These choose the config and go before the tool name, for example `tp --group reporting order-stats`.

| Option | Meaning | Default |
|---|---|---|
| (none) | The nearest `tools.yaml` or `tools.yml` in the current folder or a parent | |
| `-f, --config <file>` | A config file. Repeat it for several files | |
| `--configs <a,b>` | Several config files, comma-separated | |
| `--config-folder <dir>` | Every `.yaml` and `.yml` file in a folder | |
| `--prebuilt <name>` | A Toolbox prebuilt config, such as `postgres` or `sqlite` | |
| `--url <url>` | A Toolbox server already running over HTTP, such as `http://127.0.0.1:5050/mcp` | |
| `--group <name>` | Only the tools in this group | All tools |
| `-C <dir>` | Look for the config starting from `<dir>` | Current folder |
| `@<name>` | A saved link | |
| `--engine mcporter\|direct` | How `tp` reaches Toolbox ([guide](guides/speed.md)) | `mcporter`, or `TP_ENGINE` |
| `--slots <n>` | Most Toolbox processes per config for parallel calls (default engine) | 4, or `TP_SLOTS` |
| `--toolbox <path>` | The `toolbox` binary | `TP_TOOLBOX`, then `PATH` |

Relative paths inside a config, such as a SQLite file, resolve from the folder that holds the config file. With `--config-folder`, they resolve from the folder that contains the config folder.

A link stores the config's absolute paths, group, engine and Toolbox binary. Options given with `@<name>` override the link's group, engine and Toolbox binary.

## Call options

These go after the tool name. If a tool has a parameter with the same name, the parameter wins, and the `tp` option stays available as `--tp-<name>`, for example `--tp-timeout`.

| Option | Meaning | Default |
|---|---|---|
| `--output json\|ndjson\|table\|raw` | Output format: one JSON array of rows, one row per line, an aligned table, or the MCP response unchanged | `json` |
| `--ndjson`, `--table`, `--raw` | Shorthands for `--output` | |
| `--json <object>` | All arguments as one JSON object. Flags given as well override its values | |
| `-` | Read the JSON arguments object from stdin | |
| `--timeout <ms>` | Per-call timeout | 60000 |
| `--cold` | Start a fresh Toolbox for this call only. It always goes through MCPorter, whichever engine is set | |
| `-h`, `--help` | Show the tool's parameters | |

Flag names come from the tool's parameters: `customer_id` accepts `--customer-id`, `--customer_id` and `--customer-id=42`. Boolean parameters work as bare flags (`--active`). Array parameters accept a repeated flag (`--id 1 --id 2`) or a JSON array (`--id '[1,2]'`). Object parameters take JSON.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | The tool reported an error, such as a SQL error. The message is on stderr |
| 2 | A usage error: unknown tool or flag, a bad or missing value, a missing config, or an unset variable. Nothing reached the database |
| 3 | Toolbox could not start, or could not reach the database |
| 4 | The call timed out. It may still have run |

## Environment variables

| Variable | Meaning | Default |
|---|---|---|
| `TP_ENGINE` | Default for `--engine` | `mcporter` |
| `TP_IDLE_MS` | How long an unused Toolbox keeps running, with either engine | 600000 (10 minutes) |
| `TP_SLOTS` | Default for `--slots` | 4 |
| `TP_TIMEOUT_COOLDOWN_MS` | How long the default engine skips a Toolbox process after one of its calls times out | 30000 |
| `TP_PASS_ENV` | Extra variable names, comma-separated, to pass to Toolbox | |
| `TP_TOOLBOX` | The `toolbox` binary | The one on `PATH` |
| `TP_HOME` | Where `tp` keeps its state | `~/.toolport` |

Toolbox receives only a fixed set of variables, so every shell can share the same running Toolbox:

- `HOME`, `PATH`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `LC_ALL`, `TZ`, `SSL_CERT_FILE` and `SSL_CERT_DIR`;
- every variable the config references as `${NAME}`;
- every variable starting with `GOOGLE_`, `XDG_` or `MCPORTER_`;
- for each `--prebuilt` source, the variables starting with its name, such as `POSTGRES_` for `--prebuilt postgres`;
- the names listed in `TP_PASS_ENV`.

## Config syntax tp relies on

`tp` passes `tools.yaml` to Toolbox unchanged; Toolbox's [configuration docs](https://mcp-toolbox.dev/documentation/configuration/) describe every source and tool type. `tp` itself reads only these parts:

| Syntax | What `tp` does with it |
|---|---|
| `${NAME}` | Requires `NAME` to be set before calling, and passes it to Toolbox |
| `${NAME:default}` | Passes `NAME` if set; Toolbox uses the default otherwise |
| `kind: group` | Defines the tool lists `--group` selects. Toolbox's older formats, `kind: toolset` and a `toolsets:` map, work too |

## State

`tp` keeps its state in `TP_HOME` (`~/.toolport` by default), readable only by you, because it holds copies of your configs.

| Path | Contents |
|---|---|
| `snapshots/` | A copy of each config version Toolbox was started with |
| `schemas/` | Each config version's tool list, so `tp` doesn't ask Toolbox every time |
| `links.json` | Saved links |
| `servers/`, `locks/` | The default engine's MCPorter entries and parallel-call locks |
| `run/` | The direct engine's running servers, with each one's Toolbox log |

Deleting the folder is safe when no `tp` command is running; run `tp daemon stop` and `tp stop --all` first.

## Upgrading

Run `scripts/upgrade.sh` from the repository to take the newest MCPorter that `tp` allows. It runs the test suite and rebuilds `bin/tp`, and if the tests fail it puts the previous MCPorter back. Add `--toolbox` to upgrade Toolbox through Homebrew as well, or `--latest` to allow a new major version of MCPorter.

After upgrading Toolbox any other way, you don't need to do anything: `tp` notices the new binary and starts fresh Toolbox processes on it.
