# Build a standalone command

`tp build` compiles your tools into one standalone command, such as `shop`, with a subcommand per tool. It suits a script or scheduled job that should call a fixed set of tools without depending on `tp` or on which folder it runs in. This page builds one from the SQLite example.

## What you need

- `tp` installed, and a `tools.yaml` whose tools you want to share ([Quickstart](../quickstart.md)).
- Internet access on the first build, because `tp build` downloads MCPorter's command generator.

## Build the command

From the folder that holds `tools.yaml`, give the command a name:

```bash
cd examples/sqlite
tp build shop
```

`tp build` hands your tools to MCPorter's `generate-cli`, which compiles a binary named `shop` in the current folder:

```text
Building shop with MCPorter 0.17.2...
Compiled executable created at /path/to/toolport/examples/sqlite/shop
```

Use `-o <path>` to write it somewhere else. To include only some tools, pass a group: `tp --group reporting build shop`.

## Use the command

The new command has one subcommand per tool, with the same flags as in `tp`:

```bash
./shop search-orders --customer-id 42
```

It prints one row per line:

```text
{"id":2,"customer_id":42,"total":7.25,"created_at":"2026-12-05"}
{"id":1,"customer_id":42,"total":19.5,"created_at":"2026-12-01"}
```

`./shop --help` lists the tools and the command's own options, such as `--output json`. Calls take a few hundred milliseconds each, several times slower than warm `tp` calls, so keep using `tp` yourself.

## Where a command built from a local config runs

The binary records how to start Toolbox: the path of the `toolbox` binary and the path of `tp`'s copy of your config under `~/.toolport`, which only your account can read. It contains no database credentials. So the command works:

- under your user account, on this machine;
- while `~/.toolport` and Toolbox stay where they are;
- when the config's environment variables, such as `PGPASSWORD`, are set in the shell that runs it.

It can't be copied to another person or computer, and it doesn't pick up later edits to `tools.yaml`. Rebuild it after you change the tools. The binary is about 90 MB, because it includes its own JavaScript runtime.

## Build a command others can use

A command built against a Toolbox server that is already running elsewhere records only the server's URL, so it runs on any computer that can reach that URL. Run Toolbox as a server on a shared host (for example `toolbox --config tools.yaml --address 0.0.0.0 --port 5050`), then build against its address:

```bash
tp --url http://toolbox.example.com:5050/mcp build shop
```

Replace `toolbox.example.com:5050` with your server's address. The person you give `shop` to needs only network access to the server, and the same operating system and processor type as yours; they don't need Toolbox, `tp`, `tools.yaml` or any database password, because the server holds those. The command stops working when the server stops or moves.

Toolbox's server has no password of its own, so anyone who can reach the URL can call every tool on it. Run it on a private network, connect it with a read-only database user, and see [Security](../security.md).

## Check it works

Change to any other folder and run the command by its full path, such as `/path/to/toolport/examples/sqlite/shop search-orders --customer-id 42`. It should print the two rows shown above.

## Next steps

- [Security](../security.md).
