# Make calls faster

`tp` is fast by default: after the first call, Toolbox and its database connection stay running, so a call skips the connection step. This guide explains what happens on the first and later calls, how to switch to the faster direct engine, and how parallel calls behave.

## Warm and cold calls

The first call for a config is **cold**: `tp` starts Toolbox, which connects to the database, and that takes a few hundred milliseconds. Later calls are **warm**: they reuse the running Toolbox. A Toolbox that gets no calls for 10 minutes stops on its own, and the next call is cold again.

| Per call, measured on the examples | Local SQLite | Local Postgres |
|---|---|---|
| Cold | about 200 ms | about 200 ms |
| Warm, default engine | 45 ms | 57 ms |
| Warm, direct engine | 24 ms | 28 ms |

Keeping Toolbox warm matters most for databases that are slow to connect to, such as a remote server, a TLS connection or a cloud database that authenticates on every connection. There a warm call can be several times faster than connecting afresh.

To keep Toolbox running longer between calls, set `TP_IDLE_MS` (in milliseconds) in the shell that runs `tp`:

```bash
export TP_IDLE_MS=3600000   # one hour
```

## Use the direct engine

The default engine reaches Toolbox through MCPorter's background service (its daemon). The direct engine starts Toolbox's own HTTP server on a random local port and sends each call straight to it, which halves the time of a warm call.

**Use the direct engine when** you make many calls in a row or in parallel, typically an agent, on a computer no one else logs into. **Stay with the default** on a shared machine, or when a few tens of milliseconds per call don't matter to you.

Turn it on for one command with `--engine direct`:

```bash
tp --engine direct search-orders --customer-id 42
```

To use it for everything in a shell, set `TP_ENGINE`:

```bash
export TP_ENGINE=direct
```

To use it whenever you call a saved link, save the link with the flag:

```bash
tp --engine direct link shop
```

To go back to the default engine for a link, save it again without the flag: `tp link shop`.

Both engines return the same results, output formats and exit codes, so scripts don't change. Only some error messages are worded differently.

> [!WARNING]
> The direct engine's port has no password. While it runs, any program on the machine, including one run by another user, can call your tools. Use it on a computer only you use, with a read-only database user. [Security](../security.md) explains the difference between the engines.

### See and stop direct-engine servers

`tp ps` lists the Toolbox servers the direct engine is running:

```bash
tp ps
```

```text
key                                label                                     port   pid    idleSeconds
---------------------------------  ----------------------------------------  -----  -----  -----------
da621ae519f5af75-499dce0de899aabb  /path/to/toolport/examples/sqlite/tools…  54495  96405  0
```

Each row is one config and environment; `key` identifies it, and `port` and `pid` are the Toolbox server's. `tp stop` stops the server for the current config, and `tp stop --all` stops every one. Servers also stop on their own after `TP_IDLE_MS`.

## Parallel calls

Calls made at the same time, for example by an agent that runs several commands at once, run in parallel:

- **Default engine:** Toolbox, as the default engine runs it, answers one call at a time, so `tp` starts up to four Toolbox processes per config, adding them only when calls actually overlap. Change the limit with `--slots <n>` or `TP_SLOTS`. Each process uses about 60 MB of memory.
- **Direct engine:** one Toolbox HTTP server answers many calls at once, so nothing extra starts. Eight calls at once took about 110 ms in total on the examples, against about 250 ms with the default engine.

## Skip the warm process

`--cold` starts a fresh Toolbox for one call and stops it afterwards, which helps when you suspect the running one is in a bad state. It always goes through MCPorter, whichever engine is set:

```bash
tp search-orders --customer-id 42 --cold
```

To end all warm processes at once, run `tp daemon stop` for the default engine and `tp stop --all` for the direct engine. `tp daemon stop` ends every MCPorter background server you run, not only `tp`'s.

## Check it works

Call the same tool three times with the direct engine and time it. The first call is slower than the other two:

```bash
for i in 1 2 3; do time tp --engine direct order-count >/dev/null; done
```

## Next steps

- [Security](../security.md), before using the direct engine on a shared machine.
- [Environment variables](../reference.md#environment-variables).
