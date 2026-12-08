# Quickstart

By the end of this page you will have `tp` installed and will have called a database tool from your terminal. We'll use the SQLite example that ships with `tp`, so there is no database to set up.

## What you need

- [Bun](https://bun.sh) 1.4.4 or newer. Check with `bun --version`.
- MCP Toolbox on your `PATH`. Install it with `brew install mcp-toolbox`, then check with `toolbox --version`.
- The `toolport` folder on your computer, which holds `tp`'s source and the examples. Run the commands on this page from inside it.

## Install tp

From the `toolport` folder, install the dependencies, which include the MCPorter library `tp` uses, and build the `tp` binary:

```bash
bun install
bun run build
```

The binary is now at `bin/tp`. Link it into a folder on your `PATH`. This uses `~/.local/bin`; run `echo $PATH` to check that it is listed, or pick another folder that is:

```bash
mkdir -p ~/.local/bin
ln -sf "$PWD/bin/tp" ~/.local/bin/tp
```

`tp --version` now prints `0.1.0`.

## Call your first tool

### Go to the example

`tp` uses the nearest `tools.yaml` in the current folder or a parent, so start in the folder that holds one:

```bash
cd examples/sqlite
```

### List the tools

Run `tp` on its own:

```bash
tp
```

It prints each tool with its description:

```text
Tools from /path/to/toolport/examples/sqlite/tools.yaml:

  order-count    Count all orders.
  search-orders  Find a customer's orders, newest first.
  slow-sum       Deliberately slow query for concurrency tests.

Run `tp <tool> --help` for a tool's parameters.
```

The first command takes a moment, because `tp` starts Toolbox and keeps it running in the background.

### See a tool's parameters

Add `--help` after the tool's name:

```bash
tp search-orders --help
```

The flags come from the tool's `parameters` in `tools.yaml`, with underscores turned into dashes:

```text
search-orders: Find a customer's orders, newest first.

Usage: tp search-orders --customer-id <integer> [--limit <integer>]

Parameters:
  --customer-id <integer>  The customer's ID. (required)
  --limit <integer>        Maximum rows to return. (default: 20)
```

### Call the tool

Pass the parameters as flags:

```bash
tp search-orders --customer-id 42
```

You get the matching rows as JSON:

```json
[
  {
    "id": 2,
    "customer_id": 42,
    "total": 7.25,
    "created_at": "2026-12-05"
  },
  {
    "id": 1,
    "customer_id": 42,
    "total": 19.5,
    "created_at": "2026-12-01"
  }
]
```

In a terminal the JSON is indented. When the output goes to a file or another program, it is printed on one line.

## Try the output formats

Add `--table` for a quick look at the rows:

```bash
tp search-orders --customer-id 42 --table
```

```text
id  customer_id  total  created_at
--  -----------  -----  ----------
2   42           7.25   2026-12-05
1   42           19.5   2026-12-01
```

`--output ndjson` prints one JSON row per line, which suits `grep`, `jq` and other line-based tools.

## Check it works

`tp` checks every flag before it runs anything, and its exit code says what went wrong. Leave out the required parameter:

```bash
tp search-orders
echo $?
```

```text
tp: search-orders needs --customer-id.
2
```

Exit code 2 means the command itself was wrong; [the reference](reference.md#exit-codes) lists every code. If instead you see an error about Toolbox, see [Troubleshooting](troubleshooting.md).

## Next steps

- [Use your own database](guides/your-database.md): write tools for a Postgres database.
- [Give the tools to an AI agent](guides/agents.md).
- [Commands and options](reference.md).
