# Examples

Each folder holds a `tools.yaml` you can run `tp` against. Start with `sqlite`, which needs no setup.

| Folder | What it shows | Needs |
|---|---|---|
| [`sqlite`](sqlite) | Three tools on a small SQLite file: search, count, and a slow query | Nothing |
| [`postgres`](postgres) | Tools on Postgres, credentials from environment variables, an `execute-sql` tool and a read-only group | Podman or Docker; run `./setup.sh`, then `export PGPASSWORD=tp_local_pw` |
| [`multi-db`](multi-db) | One config with two databases: live orders in Postgres, archived orders in SQLite | The `postgres` example's container and `PGPASSWORD` |
| [`agent`](agent) | Instructions to paste into an agent's `AGENTS.md` or `CLAUDE.md` so it uses `tp` | Nothing |

The guides in [`../docs`](../docs) walk through each one.
