# Give the tools to an AI agent

Any agent that can run shell commands, such as Claude Code, Codex or a script you wrote, can use your database tools through `tp`. This guide shows the four things an agent does with `tp` (discover, inspect, call, react to errors) and ends with an instructions block you can paste into the agent's project file.

The examples use [`examples/sqlite`](../../examples/sqlite), so they run as shown.

## What you need

- `tp` installed, and a `tools.yaml` the agent should use ([Quickstart](../quickstart.md)).
- A way for the agent to find the config. Either the agent works in the folder that holds `tools.yaml` (or a folder below it), or you save the config as a link with `tp link shop` and the agent runs `tp @shop ...` from anywhere, including its own code repository.
- The config's environment variables, such as `PGPASSWORD`, set in the environment the agent's commands run in. An agent usually inherits them from the terminal you start it from.

## Discover the tools

When its output is not a terminal, which is always the case for an agent, `tp` lists the tools as JSON:

```bash
tp
```

```json
[{"name":"order-count","description":"Count all orders."},{"name":"search-orders","description":"Find a customer's orders, newest first."},{"name":"slow-sum","description":"Deliberately slow query for concurrency tests."}]
```

Descriptions are what the agent uses to choose a tool, so write them in `tools.yaml` as you would explain the tool to a colleague.

## Inspect a tool

`tp schema <tool>` prints the tool's parameters as JSON Schema, the format models already know:

```bash
tp schema search-orders
```

```json
{
  "name": "search-orders",
  "description": "Find a customer's orders, newest first.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "customer_id": { "type": "integer", "description": "The customer's ID." },
      "limit": { "type": "integer", "description": "Maximum rows to return.", "default": 20 }
    },
    "required": ["customer_id"]
  }
}
```

`tp schema` with no tool name prints every tool's schema at once.

## Call a tool

Agents can pass arguments as flags, but one JSON object with the schema's property names is often easier for them to produce:

```bash
tp search-orders --json '{"customer_id": 42, "limit": 1}'
```

```json
[{"id":2,"customer_id":42,"total":7.25,"created_at":"2026-12-05"}]
```

A lone `-` reads the JSON object from stdin instead, which avoids quoting problems with long arguments:

```bash
echo '{"customer_id": 42}' | tp search-orders -
```

For large results, `--output ndjson` prints one row per line, so the agent can pipe it into `head`, `jq` or `wc -l` instead of reading everything.

## React to errors

Errors go to stderr and the result, if any, to stdout. The exit code tells the agent what kind of failure it was, and therefore what to do next:

| Code | Meaning ([reference](../reference.md#exit-codes)) | What the agent should do |
|---|---|---|
| 0 | Success | Use the result |
| 1 | The tool reported an error, such as a SQL error | Read the message, fix the SQL or arguments |
| 2 | A usage error; nothing reached the database | Fix the command; retrying it unchanged will fail again |
| 3 | Toolbox could not start, or could not reach the database | Report it rather than retrying in a loop |
| 4 | The call timed out; it may still have run | Check before repeating anything that changes data |

`tp` checks the arguments against the schema before anything reaches the database, so a wrong type fails fast with code 2:

```bash
tp search-orders --json '{"customer_id": "42"}'
```

```text
tp: "customer_id" must be an integer, got "42".
```

## Tell the agent about tp

Agents read a project instructions file, such as `AGENTS.md` or Claude Code's `CLAUDE.md`. Copy [`examples/agent/AGENTS.md`](../../examples/agent/AGENTS.md) into that file. It tells the agent to use `tp` instead of its own database connection, how to discover and call tools, and what each exit code means. If the agent reaches the tools through a link, replace `tp` with `tp @<link>` throughout the block, for example `tp @shop-ro`.

## Limit what the agent can do

`tp` is not a sandbox. An agent that can run shell commands can do anything your account can: call any saved link, start `tp --prebuilt postgres`, or run `psql` with a password it finds in its environment. So the real limit is **which database credentials the agent can reach**, and the database enforces it.

### Create a read-only database user

In Postgres, create a user that can only read, and cap how long its queries may run:

```sql
CREATE ROLE shop_reader LOGIN PASSWORD 'choose-a-password';
GRANT CONNECT ON DATABASE shop TO shop_reader;
GRANT USAGE ON SCHEMA public TO shop_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO shop_reader;
ALTER ROLE shop_reader SET statement_timeout = '10s';
```

The timeout matters because a read-only user can still run expensive queries.

### Give the agent only that user's credentials

Write a config for the agent in its own folder, holding only the tools it needs, with its own password variable:

```yaml
kind: source
name: shop-ro
type: postgres
host: ${PGHOST:127.0.0.1}
port: ${PGPORT:5432}
database: shop
user: shop_reader
password: ${SHOP_READER_PASSWORD}
```

Link it with `tp link shop-ro`, and start the agent from a shell where `SHOP_READER_PASSWORD` is set and your own database password is not. The agent can then do no more than `shop_reader` can, whichever command it runs. The smaller config also keeps the agent on task, because it sees only the tools you chose.

## Check it works

Start the agent in `examples/sqlite` and ask a question only the database can answer, such as "How many orders are there?". It should run `tp`, then `tp order-count`, and answer 3.

## Next steps

- [Make calls faster](speed.md): useful when an agent makes many calls in a row.
- [Commands and options](../reference.md).
