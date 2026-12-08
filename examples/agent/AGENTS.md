## Database tools (`tp`)

This project's database tools are defined in `tools.yaml` and run with the `tp` command. Use `tp` instead of connecting to the database yourself.
<!-- If the tools are reached through a link, replace `tp` with `tp @<name>` below. -->

- Run `tp` to list the tools as JSON (name and description).
- Run `tp schema <tool>` to see a tool's parameters as JSON Schema before calling it.
- Call a tool with flags, `tp <tool> --customer-id 42`, or with one JSON object, `tp <tool> --json '{"customer_id": 42}'`.
- Results are a JSON array of rows on stdout. Add `--output ndjson` for one row per line when you pipe a large result into another command.
- Errors are on stderr. The exit code says what to do next:
  - 0: success.
  - 1: the tool reported an error, such as a SQL error; read the message and fix the arguments (or the SQL, for a tool that takes SQL).
  - 2: a usage error, and nothing reached the database; fix the command rather than retrying it unchanged.
  - 3: Toolbox could not start, or could not reach the database; report it rather than retrying in a loop.
  - 4: the call timed out and may still have run; check before repeating anything that changes data.
- Don't edit `tools.yaml` unless you are asked to add or change a tool.
