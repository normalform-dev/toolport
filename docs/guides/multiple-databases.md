# Work with several databases

`tp` can reach any number of databases. You can put them all in one config, so one set of commands covers them, or keep a config per database and switch between them by name. This guide shows both, using the [`multi-db`](../../examples/multi-db) example: live orders in Postgres and an archive of old orders in SQLite.

## What you need

- `tp` installed ([Quickstart](../quickstart.md)).
- The sample Postgres database running, and its password set:

  ```bash
  examples/postgres/setup.sh
  export PGPASSWORD=tp_local_pw
  ```

## Option 1: one config with several sources

### Define a source per database

A `tools.yaml` can hold any number of sources, and each tool names the one it runs against. The example defines `live` (Postgres) and `archive` (SQLite):

```yaml
kind: source
name: live
type: postgres
host: ${PGHOST:127.0.0.1}
port: ${PGPORT:55432}
database: shop
user: ${PGUSER:tp}
password: ${PGPASSWORD}
---
kind: source
name: archive
type: sqlite
database: ../sqlite/shop.db
```

Its tools are `orders` and `top-customers`, which use `live`, and `archived-orders`, which uses `archive`. The full file is [`examples/multi-db/tools.yaml`](../../examples/multi-db/tools.yaml).

### Call tools from both

From the example's folder, the tools of both databases appear in one list:

```bash
cd examples/multi-db
tp
```

Each call goes to its own tool's database:

```bash
tp top-customers --top 2
tp archived-orders --customer-id 42
```

```json
[{"customer_id":99,"revenue":4999},{"customer_id":49,"revenue":4999}]
[{"id":2,"customer_id":42,"total":7.25,"created_at":"2026-12-05"},{"id":1,"customer_id":42,"total":19.5,"created_at":"2026-12-01"}]
```

Both databases share one running Toolbox, so this costs no more than a single database.

### Split the config into files

Once the file grows, you can keep one file per database in a folder, here called `configs`, and load them together. `<tool>` stands for any tool in those files:

```bash
tp --config-folder configs <tool>
```

`tp` loads every `.yaml` and `.yml` file in the folder. Relative paths in those files, such as a SQLite file, resolve from the folder that contains `configs`. `-f a.yaml -f b.yaml` does the same with named files.

> [!NOTE]
> Tool, source and group names must be unique across everything one command loads. Toolbox refuses to start when two files define the same name.

## Option 2: one config per database

Keep each database's tools in its own folder, and save each folder under a name with `tp link`:

```bash
(cd examples/sqlite && tp link archive)
(cd examples/postgres && tp link live)
```

Then pick the database with `@name`, from any folder. `order-stats` is one of the Postgres example's tools:

```bash
tp @archive order-count
tp @live order-stats --top 1
```

```json
[{"n":3}]
[{"customer_id":99,"orders":100,"revenue":4999}]
```

Each link gets its own Toolbox with only its own environment variables, so one database's password never reaches another. This suits databases that belong to different projects, or an agent that should see only one of them.

## Combine results from two databases

Each tool runs on exactly one source, so no single query can join a Postgres table to a SQLite table. Combine the results in the shell instead. This merges a customer's live and archived orders, newest first, with [`jq`](https://jqlang.org):

```bash
cd examples/multi-db
{ tp orders --customer-id 42 --limit 2; tp archived-orders --customer-id 42; } \
  | jq -c -s 'add | sort_by(.created_at) | reverse'
```

```json
[{"id":2,"customer_id":42,"total":7.25,"created_at":"2026-12-05"},{"id":1,"customer_id":42,"total":19.5,"created_at":"2026-12-01"},{"id":542,"customer_id":42,"total":42.99,"created_at":"2026-08-31"},{"id":242,"customer_id":42,"total":42.99,"created_at":"2026-08-31"}]
```

`jq -s` reads both JSON arrays and `add` joins them into one. An agent can do the same thing in two calls.

## Prebuilt configs

Toolbox's prebuilt configs (`--prebuilt postgres`, `--prebuilt sqlite` and others) each define generic tools such as `execute_sql` and `list_tables`. Two prebuilt configs can't be loaded together, because their tool names clash. Use a link for each instead:

```bash
tp --prebuilt sqlite link lite
tp --prebuilt postgres link pg
```

Each prebuilt reads its connection from environment variables (for example `SQLITE_DATABASE`, or `POSTGRES_HOST` and `POSTGRES_PASSWORD`), which must be set when you call it.

## Check it works

In `examples/multi-db`, `tp` should list `archived-orders`, `orders` and `top-customers`, and `tp archived-orders --customer-id 7` should return one row with a total of 99.

## Next steps

- [Make calls faster](speed.md).
- [Troubleshooting](../troubleshooting.md), including the duplicate-name error.
