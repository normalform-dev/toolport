# Use your own database

This guide takes you from an empty folder to `tp` commands that query your own Postgres database. We'll do it in three parts: connect to the database, write a tool, then add a general-purpose SQL tool and keep it away from agents that should only read.

The example is a `shop` database with an `orders` table. If you don't have one, `examples/postgres/setup.sh` starts it for you in a container, with 10,000 sample orders.

## What you need

- `tp` installed ([Quickstart](../quickstart.md)).
- A Postgres database you can connect to, and a user and password for it. To use the sample instead, run `examples/postgres/setup.sh` (it needs Podman or Docker); it listens on port 55432 with user `tp` and password `tp_local_pw`, so also run `export PGPORT=55432 PGUSER=tp`.

Other databases work the same way: only the source's `type` and connection fields change. Toolbox's [source list](https://mcp-toolbox.dev/documentation/configuration/) has the fields for each one.

> [!TIP]
> To explore a database before writing any tools, Toolbox's ready-made Postgres config gives you `execute_sql`, `list_tables` and similar tools at once. That config (a "prebuilt") uses its own variable names: set `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DATABASE`, `POSTGRES_USER` and `POSTGRES_PASSWORD`, then run `tp --prebuilt postgres`.

## Connect to the database

### Create the config

Make a folder for your tools and create `tools.yaml` in it. This first entry is the **source**, the database connection. Change `database: shop` to your database's name. For the host, port and user, either set the variables (`PGHOST`, `PGPORT`, `PGUSER`) or change the fallback after each colon:

```yaml
kind: source
name: shop-pg
type: postgres
host: ${PGHOST:127.0.0.1}
port: ${PGPORT:5432}
database: shop
user: ${PGUSER}
password: ${PGPASSWORD}
```

`${PGHOST:127.0.0.1}` reads the `PGHOST` environment variable and falls back to `127.0.0.1` when it isn't set. The password has no fallback, so it never has to be written in the file.

### Set the password

Set the user and password in the shell that will run `tp` (these are the sample's):

```bash
export PGUSER=tp PGPASSWORD=tp_local_pw
```

If you forget, `tp` stops before touching the database and tells you which variable is missing.

## Write a tool

### Add the tool

Append a **tool** to `tools.yaml`. Each `---` starts a new entry. The tool names its source, describes itself, declares its parameters, and gives the SQL, where `$1` and `$2` are the parameters in order:

```yaml
---
kind: tool
name: search-orders
type: postgres-sql
source: shop-pg
description: Find a customer's orders, newest first.
parameters:
  - name: customer_id
    type: integer
    description: The customer's ID.
  - name: limit
    type: integer
    description: Maximum rows to return.
    default: 20
statement: >-
  SELECT id, customer_id, total::float AS total, created_at::text
  FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT $2;
```

A parameter with a `default` is optional on the command line. The casts in the SQL (`::float`, `::text`) make Postgres return numbers and dates as plain JSON values.

### Call it

From the folder that holds `tools.yaml`, call the tool:

```bash
tp search-orders --customer-id 5 --limit 2
```

```json
[{"id":205,"customer_id":5,"total":5.99,"created_at":"2026-07-25"},{"id":505,"customer_id":5,"total":5.99,"created_at":"2026-07-25"}]
```

The first call starts Toolbox and connects to Postgres; later calls reuse that connection.

### Change it

Edit `tools.yaml` and save it. The next `tp` command picks up the change on its own, whether you edited a statement, added a parameter or added a new tool. You never restart anything.

## Add a tool that runs any SQL

### Add execute-sql

A fixed statement is the safest kind of tool, but while you explore a database it helps to run arbitrary SQL. Toolbox's `postgres-execute-sql` type does that, with a single `sql` parameter:

```yaml
---
kind: tool
name: execute-sql
type: postgres-execute-sql
source: shop-pg
description: Run any SQL statement against the shop database.
```

Call it with the statement as one argument:

```bash
tp execute-sql --sql 'SELECT count(*) AS n FROM orders'
```

```json
[{"n":10000}]
```

When the database rejects a statement, `tp` prints Postgres's message and exits with code 1.

### Keep it away from read-only users

`execute-sql` runs anything the database user is allowed to run, including `DELETE`. A **group** names a subset of tools. Add one that leaves `execute-sql` out:

```yaml
---
kind: group
name: reporting
description: Read-only reporting tools.
tools:
  - search-orders
```

With `--group reporting`, only the listed tools exist, and anything else is refused as an unknown tool:

```bash
tp --group reporting execute-sql --sql 'SELECT 1'
```

```text
tp: Unknown tool "execute-sql". Tools: search-orders. Run `tp` to list them.
```

A group is a convenience, not a lock: anyone who leaves out `--group` sees every tool again. The database user's privileges are what actually protect the data. [Security](../security.md) covers both.

## Use the tools from anywhere

`tp` looks for `tools.yaml` from the current folder upward. To call these tools from any folder, save the config under a name:

```bash
tp link shop
```

Now `tp @shop search-orders --customer-id 5` works anywhere. The link stores the file's path, so later edits to `tools.yaml` apply through it too. `tp links` lists the saved names, and `tp unlink shop` removes one.

## Check it works

From another folder, list the tools through the link:

```bash
cd ~ && tp @shop
```

You should see `execute-sql` and `search-orders`. The complete version of this config is in [`examples/postgres/tools.yaml`](../../examples/postgres/tools.yaml).

## Next steps

- [Give the tools to an AI agent](agents.md).
- [Work with several databases](multiple-databases.md).
- [Troubleshooting](../troubleshooting.md), if Toolbox can't reach the database.
