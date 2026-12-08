# toolport (`tp`)

`tp` turns the database tools in an [MCP Toolbox for Databases](https://github.com/googleapis/mcp-toolbox) config into terminal commands. (MCP, the Model Context Protocol, is a standard way for AI applications to call tools; you don't need to know it to use `tp`.) You describe each tool, a named SQL statement with typed parameters, in a `tools.yaml` file, and you can call it straight away as `tp <tool> --param value`. There is no build step and no server to start, and results come back as JSON, so scripts and AI agents can use them directly.

## What you need

- [Bun](https://bun.sh) 1.4.4 or newer (`bun --version`)
- MCP Toolbox on your `PATH`: follow Toolbox's [install instructions](https://mcp-toolbox.dev/documentation/introduction/#install-toolbox), then check with `toolbox --version`

## Install

From the `toolport` folder, install the dependencies, build the `tp` binary, and link it into a folder on your `PATH`. This uses `~/.local/bin`; check that it is on your `PATH` with `echo $PATH`, or pick another folder that is:

```bash
bun install
bun run build
mkdir -p ~/.local/bin
ln -sf "$PWD/bin/tp" ~/.local/bin/tp
```

`tp --version` now prints `0.1.0`.

## Try it with the SQLite example

The SQLite example needs no database setup: its database file, `shop.db`, is in the folder, and Toolbox reads it without a separate SQLite install. Go to its folder, because `tp` uses the nearest `tools.yaml` in the current folder or a parent:

```bash
cd examples/sqlite
```

List the tools:

```bash
tp
```

```text
Tools from /path/to/toolport/examples/sqlite/tools.yaml:

  order-count    Count all orders.
  search-orders  Find a customer's orders, newest first.
  slow-sum       Deliberately slow query for concurrency tests.

Run `tp <tool> --help` for a tool's parameters.
```

See a tool's parameters. They come from its definition in `tools.yaml`, with underscores in names turned into dashes:

```bash
tp search-orders --help
```

```text
Usage: tp search-orders --customer-id <integer> [--limit <integer>]

Parameters:
  --customer-id <integer>  The customer's ID. (required)
  --limit <integer>        Maximum rows to return. (default: 20)
```

Call it:

```bash
tp search-orders --customer-id 42
```

The rows come back as one JSON array:

```json
[{"id":2,"customer_id":42,"total":7.25,"created_at":"2026-12-05"},{"id":1,"customer_id":42,"total":19.5,"created_at":"2026-12-01"}]
```

The first call starts Toolbox, which takes a few hundred milliseconds. Later calls reuse it and its open database connection, so they take tens of milliseconds.

## Docs

### Get started

1. [Quickstart](docs/quickstart.md): the steps above in more detail, with output formats and error handling.
2. [Use your own database](docs/guides/your-database.md): write tools for your Postgres database.
3. [Give the tools to an AI agent](docs/guides/agents.md): discovery, JSON arguments, exit codes and a ready-made instructions block.

### Guides

- [Work with several databases](docs/guides/multiple-databases.md)
- [Make calls faster](docs/guides/speed.md)
- [Build a standalone command](docs/guides/standalone-command.md)

### Reference

- [Commands, options and environment variables](docs/reference.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Security](docs/security.md)
- [Examples](examples/README.md)

## How it works

Toolbox is Google's open-source server for database tools: it reads `tools.yaml`, connects to the databases it names, and runs the tools when asked. `tp` starts Toolbox for you and keeps it running in the background between commands, so the database connection stays open and later calls don't reconnect.

```mermaid
flowchart LR
  A["You, a script or an agent"] -->|"tp search-orders --customer-id 42"| T[tp]
  T -->|"finds tools.yaml, checks the flags"| W["Toolbox, kept running"]
  W -->|SQL| D[(Database)]
  D --> W -->|rows| T -->|JSON on stdout| A
```

By default `tp` reaches Toolbox through [MCPorter](https://github.com/openclaw/mcporter), a library that `tp` installs with its other dependencies. MCPorter runs a background service, called its daemon, that holds the running Toolbox. A faster engine that talks to Toolbox's own HTTP server is available as `--engine direct`; [Make calls faster](docs/guides/speed.md) compares the two.

Three terms come up throughout the docs:

- **Source**: a database connection in `tools.yaml`, such as a Postgres server or a SQLite file.
- **Tool**: a SQL statement with parameters, run against one source. Each tool becomes a `tp` command.
- **Target**: the config `tp` uses for a command. It is the nearest `tools.yaml` unless you point `tp` elsewhere.

## Development

```bash
bun test                      # unit, CLI and contract tests (uses its own daemon)
bun run test:contract         # only the assumptions about MCPorter and Toolbox
bun run format                # format src with Biome
scripts/bench.sh examples/sqlite search-orders '{"customer_id":42}' --customer-id 42
```

[DESIGN.md](DESIGN.md) explains how `tp` works and why, with benchmark results.
