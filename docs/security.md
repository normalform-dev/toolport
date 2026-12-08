# Security

`tp` runs a tool as soon as it is called, with no approval prompt and no log of who called what. It is not a sandbox: anyone who can run `tp` as you can also call any of your links or connect to the database directly with the credentials in their environment. **The database user's privileges, and which credentials a caller can reach, are what limit what it can do.**

## What is and isn't protected

| | Protected? |
|---|---|
| Passwords in `${NAME}` variables | Kept out of files; passed only to Toolbox. `tp` drops every other variable from Toolbox's environment |
| Passwords written directly in `tools.yaml` | Stored in plain text, in your file and in `tp`'s copy of it under `~/.toolport` (readable only by you) |
| Who can call tools with the default engine | Only programs running as your user, through MCPorter's private socket |
| Who can call tools with the direct engine | Any program on the machine, including other users', through a local port with no password, while the server runs |
| Web pages calling the direct engine's port | Blocked: Toolbox rejects requests addressed to any host name but `127.0.0.1` |
| Tools outside a `--group` | Not offered when that group is passed, but anyone who leaves out `--group` sees every tool. A group is not a barrier |
| Tools left out of a config | Not offered through that config, but still reachable through your other configs and links. A config is not a barrier either |
| A binary from `tp build` (a standalone command) | Contains no credentials. Built from a local config, it runs only under your account; built against a server URL, anyone who can reach that URL can use it |

## Hardening checklist

- Connect with a database user that has only the privileges the tools need, read-only wherever possible. This is the one control that holds regardless of how `tp` is called.
- Keep passwords in environment variables (`${PGPASSWORD}`), not in `tools.yaml`.
- Prefer fixed statements with parameters over `execute-sql` tools. Toolbox passes parameters to the database separately from the SQL, so a parameter value can't change the statement.
- Give an agent a read-only database user, with a `statement_timeout`, and start it from a shell holding only that user's password ([guide](guides/agents.md#limit-what-the-agent-can-do)). Don't rely on `--group` or a separate config alone, because the agent can go around both.
- Use the direct engine only on a computer no one else logs into. On a shared machine, stay with the default engine.
- Tell agents what each exit code means ([`examples/agent/AGENTS.md`](../examples/agent/AGENTS.md)), so a timed-out change (exit 4) isn't blindly repeated.
