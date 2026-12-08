// Everything tp knows about MCP Toolbox lives here. tp does not interpret
// tools.yaml: tool names, parameters and types come from Toolbox itself over
// MCP (tools/list), so new source types, parameter types and config formats
// work without a tp change. The three things tp does read from the config
// files are deliberately shallow: which ${VAR}s they reference, which tools a
// group contains, and the files' bytes for hashing.
import { execFileSync } from 'node:child_process';
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseAllDocuments } from 'yaml';
import { UsageError } from '../errors';

export interface ToolboxBinary {
  /** The path as found (e.g. /opt/homebrew/bin/toolbox), which stays valid across upgrades. */
  path: string;
  /** Changes whenever the binary behind the path is replaced (e.g. brew upgrade). */
  fingerprint: string;
}

export function resolveToolbox(explicit?: string): ToolboxBinary {
  const candidate = explicit ?? process.env.TP_TOOLBOX ?? Bun.which('toolbox');
  if (!candidate) {
    throw new UsageError(
      'MCP Toolbox is not installed. Install it with `brew install mcp-toolbox`, or set TP_TOOLBOX to the binary path.',
    );
  }
  const real = realpathSync(candidate);
  const st = statSync(real);
  return { path: candidate, fingerprint: `${real}:${st.size}:${st.mtimeMs}` };
}

export function toolboxVersion(bin: ToolboxBinary): string {
  return execFileSync(bin.path, ['--version'], { encoding: 'utf8' })
    .trim()
    .replace(/^toolbox version /, '');
}

/** Toolbox config files in a --config-folder (it loads *.yaml and *.yml). */
export function folderConfigFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort()
    .map((f) => join(dir, f));
}

export interface ConfigInput {
  files: string[];
  folder?: string;
  prebuilt: string[];
}

/** Toolbox CLI arguments that select the config. */
export function configArgs(input: ConfigInput): string[] {
  const args: string[] = [];
  if (input.folder) args.push('--config-folder', input.folder);
  else if (input.files.length === 1) args.push('--config', input.files[0]!);
  else if (input.files.length > 1) args.push('--configs', input.files.join(','));
  for (const p of input.prebuilt) args.push('--prebuilt', p);
  return args;
}

/** Toolbox CLI arguments that start a stdio server on the given inputs. */
export function stdioArgs(input: ConfigInput): string[] {
  // tp gives each config version its own process, so Toolbox's own reload is unnecessary
  return [...configArgs(input), '--stdio', '--disable-reload', '--log-level', 'warn'];
}

/**
 * Toolbox CLI arguments that start an HTTP server on 127.0.0.1:<port> for the
 * direct engine. Toolbox has no authentication, so tp limits what it can:
 * --allowed-hosts rejects requests whose Host header is not 127.0.0.1
 * (DNS rebinding), and --allowed-origins stops browser pages on other origins.
 */
export function httpArgs(input: ConfigInput, port: number): string[] {
  return [
    ...configArgs(input),
    '--address',
    '127.0.0.1',
    '--port',
    String(port),
    '--allowed-hosts',
    '127.0.0.1',
    '--allowed-origins',
    'http://127.0.0.1',
    '--disable-reload',
    '--log-level',
    'warn',
  ];
}

/** Environment variables referenced as ${VAR} or ${VAR:default} in config text. */
export function referencedEnv(text: string): { name: string; hasDefault: boolean }[] {
  return [...text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(:[^}]*)?\}/g)].map((m) => ({
    name: m[1]!,
    hasDefault: m[2] !== undefined,
  }));
}

/**
 * Prebuilt configs read variables named after their source type, for example
 * `--prebuilt postgres` reads POSTGRES_HOST. tp passes every variable with
 * that prefix through to Toolbox.
 */
export function prebuiltEnvPrefixes(prebuilt: string[]): string[] {
  return prebuilt.map((p) => `${p.split('/')[0]!.replace(/-/g, '_').toUpperCase()}_`);
}

/**
 * Tool names in a group (flat `kind: group`/`kind: toolset` documents) or a
 * legacy `toolsets:` map. Returns undefined when the group is not defined.
 */
export function groupTools(configTexts: string[], group: string): string[] | undefined {
  for (const text of configTexts) {
    for (const doc of parseAllDocuments(text)) {
      const value = doc.toJS() as Record<string, unknown> | null;
      if (!value || typeof value !== 'object') continue;
      if ((value.kind === 'group' || value.kind === 'toolset') && value.name === group) {
        return Array.isArray(value.tools) ? value.tools.map(String) : [];
      }
      const legacy = value.toolsets as Record<string, unknown> | undefined;
      if (legacy && Array.isArray(legacy[group])) return (legacy[group] as unknown[]).map(String);
    }
  }
  return undefined;
}

export interface ToolResult {
  isError: boolean;
  /** One item per row (parsed JSON), or per text block when it is not JSON. */
  items: unknown[];
  raw: unknown;
}

/**
 * Toolbox returns SQL results as one text content item per row, each a JSON
 * string, and sets structuredContent on some tools. tp prefers
 * structuredContent and otherwise parses each text item, so it works for both
 * today's shape and a future one.
 */
export function normalizeResult(raw: unknown): ToolResult {
  const r = (raw ?? {}) as { isError?: boolean; content?: unknown[]; structuredContent?: unknown };
  const isError = r.isError === true;
  if (!isError && r.structuredContent !== undefined && r.structuredContent !== null) {
    const s = r.structuredContent;
    return { isError, items: Array.isArray(s) ? s : [s], raw };
  }
  const items: unknown[] = [];
  for (const c of r.content ?? []) {
    const block = c as { type?: string; text?: string };
    if (block.type !== 'text' || block.text === undefined) {
      items.push(c);
      continue;
    }
    if (isError) {
      items.push(block.text);
      continue;
    }
    try {
      const parsed = JSON.parse(block.text);
      if (parsed !== null) items.push(parsed);
    } catch {
      items.push(block.text);
    }
  }
  return { isError, items, raw };
}
