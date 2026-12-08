// Turns the JSON Schema that Toolbox reports for each tool into command-line
// flags and help. Because the schema comes from Toolbox over MCP, tp never
// needs to know Toolbox's parameter types or config format.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError } from './errors';
import { stateDir } from './target';
import type { ToolInfo } from './upstream/mcporter';

interface PropSchema {
  type?: string | string[];
  description?: string;
  default?: unknown;
  items?: PropSchema;
  enum?: unknown[];
}

interface ObjectSchema {
  properties?: Record<string, PropSchema>;
  required?: string[];
}

// --- cache: one tools/list per config version ---

export function readSchemaCache(id: string, ttlMs?: number): ToolInfo[] | undefined {
  const path = join(stateDir, 'schemas', `${id}.json`);
  if (!existsSync(path)) return undefined;
  const cached = JSON.parse(readFileSync(path, 'utf8')) as { fetchedAt: number; tools: ToolInfo[] };
  if (ttlMs !== undefined && Date.now() - cached.fetchedAt > ttlMs) return undefined;
  return cached.tools;
}

export function writeSchemaCache(id: string, tools: ToolInfo[]) {
  const dir = join(stateDir, 'schemas');
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${id}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ fetchedAt: Date.now(), tools }));
  renameSync(tmp, join(dir, `${id}.json`));
}

// --- flags ---

const kebab = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
const typeOf = (p: PropSchema) => (Array.isArray(p.type) ? p.type.find((t) => t !== 'null') : p.type) ?? 'string';

function props(tool: ToolInfo) {
  const schema = (tool.inputSchema ?? {}) as ObjectSchema;
  return { properties: schema.properties ?? {}, required: new Set(schema.required ?? []) };
}

/** Maps every accepted spelling (--customer-id, --customer_id, --customerId) to the property name. */
function flagIndex(tool: ToolInfo): Map<string, string> {
  const index = new Map<string, string>();
  for (const name of Object.keys(props(tool).properties)) {
    index.set(name, name);
    index.set(kebab(name), name);
  }
  return index;
}

export function isToolFlag(tool: ToolInfo, flag: string): boolean {
  return flagIndex(tool).has(flag);
}

/** Parses `--flag value`, `--flag=value` and boolean `--flag` into tool arguments. */
export function parseToolArgs(tool: ToolInfo, argv: string[], base: Record<string, unknown>): Record<string, unknown> {
  const { properties, required } = props(tool);
  const index = flagIndex(tool);
  for (const [key, value] of Object.entries(base)) {
    const prop = properties[key];
    if (!prop) {
      throw new UsageError(
        `Unknown parameter "${key}" for ${tool.name}. Its parameters are: ${Object.keys(properties).join(', ') || 'none'}.`,
      );
    }
    checkValue(prop, value, key);
  }
  const args: Record<string, unknown> = { ...base };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith('--')) {
      throw new UsageError(`Unexpected argument "${token}". Tool parameters are passed as --name value.`);
    }
    const eq = token.indexOf('=');
    const flag = token.slice(2, eq === -1 ? undefined : eq);
    const name = index.get(flag);
    if (!name) {
      const known = [...new Set(Object.keys(properties).map(kebab))].map((f) => `--${f}`).join(', ') || 'none';
      throw new UsageError(`Unknown flag --${flag} for ${tool.name}. Its flags are: ${known}.`);
    }
    const prop = properties[name]!;
    let raw: string | undefined = eq === -1 ? undefined : token.slice(eq + 1);
    if (raw === undefined) {
      const next = argv[i + 1];
      if (typeOf(prop) === 'boolean' && (next === undefined || !/^(true|false)$/.test(next))) {
        args[name] = true;
        continue;
      }
      if (next === undefined) throw new UsageError(`--${flag} needs a value.`);
      raw = next;
      i++;
    }
    const value = coerce(prop, raw, flag);
    if (typeOf(prop) === 'array' && !raw.trimStart().startsWith('[')) {
      // a repeated array flag appends: --id 1 --id 2
      args[name] = [...((args[name] as unknown[] | undefined) ?? []), ...(value as unknown[])];
    } else {
      args[name] = value;
    }
  }
  const missing = [...required].filter((r) => args[r] === undefined && properties[r]?.default === undefined);
  if (missing.length) {
    throw new UsageError(`${tool.name} needs ${missing.map((m) => `--${kebab(m)}`).join(', ')}.`);
  }
  return args;
}

/** Type-checks a value given as JSON (from --json or stdin), as flags are checked when parsed. */
function checkValue(prop: PropSchema, value: unknown, name: string) {
  const type = typeOf(prop);
  const ok =
    value === null ||
    (type === 'integer' && Number.isInteger(value)) ||
    (type === 'number' && typeof value === 'number') ||
    (type === 'boolean' && typeof value === 'boolean') ||
    (type === 'string' && typeof value === 'string') ||
    (type === 'array' && Array.isArray(value)) ||
    (type === 'object' && typeof value === 'object' && !Array.isArray(value)) ||
    !['integer', 'number', 'boolean', 'string', 'array', 'object'].includes(type);
  if (!ok)
    throw new UsageError(
      `"${name}" must be ${type === 'integer' ? 'an integer' : `a ${type}`}, got ${JSON.stringify(value)}.`,
    );
  if (prop.enum && type !== 'array' && !prop.enum.includes(value)) {
    throw new UsageError(`"${name}" must be one of ${prop.enum.join(', ')}.`);
  }
}

function coerce(prop: PropSchema, raw: string, flag: string): unknown {
  const type = typeOf(prop);
  const fail = (what: string): never => {
    throw new UsageError(`--${flag} expects ${what}, got "${raw}".`);
  };
  let value: unknown;
  switch (type) {
    case 'integer':
      value = /^-?\d+$/.test(raw) ? Number(raw) : fail('an integer');
      break;
    case 'number':
      value = raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : fail('a number');
      break;
    case 'boolean':
      value = raw === 'true' ? true : raw === 'false' ? false : fail('true or false');
      break;
    case 'array': {
      if (raw.trimStart().startsWith('[')) {
        try {
          value = JSON.parse(raw);
        } catch {
          fail('a JSON array');
        }
      } else {
        value = [coerce(prop.items ?? {}, raw, flag)];
      }
      break;
    }
    case 'object':
      try {
        value = JSON.parse(raw);
      } catch {
        fail('a JSON object');
      }
      break;
    default:
      value = raw;
  }
  if (prop.enum && type !== 'array' && !prop.enum.includes(value)) fail(`one of ${prop.enum.join(', ')}`);
  return value;
}

// --- help ---

export function toolHelp(tool: ToolInfo, prefix: string): string {
  const { properties, required } = props(tool);
  const rows = Object.entries(properties).map(([name, p]) => {
    const t = typeOf(p);
    const flag = `--${kebab(name)} <${t === 'array' ? `${typeOf(p.items ?? {})}...` : t}>`;
    const notes = [
      required.has(name) && p.default === undefined ? 'required' : undefined,
      p.default !== undefined ? `default: ${JSON.stringify(p.default)}` : undefined,
      p.enum ? `one of: ${p.enum.join(', ')}` : undefined,
    ].filter(Boolean);
    return [flag, `${p.description ?? ''}${notes.length ? ` (${notes.join('; ')})` : ''}`] as const;
  });
  const usage = Object.entries(properties)
    .map(([n, p]) => {
      const f = `--${kebab(n)} <${typeOf(p)}>`;
      return required.has(n) && p.default === undefined ? f : `[${f}]`;
    })
    .join(' ');
  const width = Math.max(0, ...rows.map(([f]) => f.length));
  return [
    `${tool.name}: ${tool.description ?? ''}`.trim(),
    '',
    `Usage: ${prefix} ${tool.name} ${usage}`.trimEnd(),
    ...(rows.length ? ['', 'Parameters:', ...rows.map(([f, d]) => `  ${f.padEnd(width)}  ${d}`)] : []),
    '',
    'Output: --output json|ndjson|table|raw (default json), --timeout <ms>, --json <args-object>, - (args from stdin)',
  ].join('\n');
}
