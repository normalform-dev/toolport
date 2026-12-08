# Troubleshooting

Each entry starts with the message `tp` prints. `tp doctor` shows the config, engine and exact Toolbox command in use, which helps with most of them.

## `The config references ${PGPASSWORD}, which is not set.`

The config reads a variable without a default, and the shell that ran `tp` doesn't have it. Set it, for example `export PGPASSWORD=...`, or give it a default in the config: `${PGPASSWORD:value}`. A script such as `setup.sh` can't set it for you, because a variable it exports disappears when the script ends.

## `No tools.yaml found in /some/folder or its parents.`

`tp` looks for `tools.yaml` or `tools.yml` from the current folder upward. Change to the folder that holds it, point at it with `-f <file>`, or save it once with `tp link <name>` and call `tp @<name> ...` from anywhere.

## `Unknown tool "search-order". Tools: order-count, search-orders, ...`

The name doesn't match a tool in the config, or the tool isn't in the `--group` you passed. The message lists the tools that do exist. Tool names are exact, including dashes.

## `Unknown flag --customer for search-orders. Its flags are: --customer-id, --limit.`

The flag doesn't match a parameter. Run `tp <tool> --help` for the tool's parameters and their types.

## `Toolbox did not start:` followed by Toolbox's error

The direct engine shows Toolbox's own startup error. The most common causes are a database that isn't running or can't be reached (`connection refused`), a wrong password, and a prebuilt config whose variables aren't set (`environment variable not found`). Fix what Toolbox names, then call again.

## `MCP operation failed (CONNECTION_CLOSED)` / `Toolbox stopped before answering`

With the default engine, Toolbox exited before answering, almost always because it couldn't connect to the database. Run `tp doctor`, copy its `toolboxCommand`, and run that yourself to see Toolbox's own error. Calling once with `--engine direct` also prints it.

## `resource conflicts detected: tool 'execute_sql' (file #2)`

Two loaded files define the same tool, source or group name, which Toolbox refuses. Rename one of them. Two `--prebuilt` configs always conflict, so give each prebuilt its own link instead ([guide](guides/multiple-databases.md#prebuilt-configs)).

## `Operation timed out; outcome unknown.` (exit code 4)

The call took longer than `--timeout` (60 seconds by default). The query may still finish in the database, so check before repeating anything that changes data. Raise the limit with `--timeout <ms>` if the query is legitimately slow.

## `ECONNREFUSED: Unable to connect` / `Cannot connect to Toolbox at 127.0.0.1:5999`

With `--url`, nothing is listening at that address; the first message comes from the default engine and the second from the direct engine. Check that the Toolbox server is running, and that the URL's port and its `/mcp` path are right.

## `Non-200 status code (403)` / `Toolbox answered HTTP 403`

With `--url` on a Mac, port 5000, Toolbox's default, belongs to the AirPlay Receiver, which answers with 403. Start Toolbox on another port (`toolbox --port 5050 ...`) and use that port in the URL, or turn off AirPlay Receiver in System Settings.

## A change to `tools.yaml` doesn't show up

`tp` picks up edits on the next call, so this usually means it is reading a different file. `tp doctor` prints the config it uses as `target`. A link stores the file's path, so it follows edits to that file but not a file you moved.

## Old Toolbox processes are still running

Each config version keeps its Toolbox until it has been idle for 10 minutes, so editing often leaves a few running for a while. `tp daemon stop` ends them for the default engine, and `tp stop --all` for the direct engine.
