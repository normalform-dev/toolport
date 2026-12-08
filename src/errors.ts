/** Exit codes are part of tp's interface: agents branch on them. */
export const Exit = {
  ok: 0,
  /** The tool ran and reported an error (for example, a SQL error). */
  toolError: 1,
  /** Bad arguments, an unknown tool, or a config tp cannot use. */
  usage: 2,
  /** Toolbox could not start, or the server or database connection failed. */
  connection: 3,
  /** The call timed out. Its outcome is unknown. */
  timeout: 4,
} as const;

export class UsageError extends Error {}
