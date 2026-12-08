// Resolves which Toolbox a tp command talks to, and gives each version of the
// config its own content-addressed identity. The identity names the config
// snapshot, the MCPorter server entry, the warm process and the schema cache,
// so an edit to tools.yaml (or a Toolbox upgrade) can never mix old and new.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { UsageError } from './errors';
import type { RawServerEntry } from './upstream/mcporter';
import {
  type ConfigInput,
  folderConfigFiles,
  groupTools,
  prebuiltEnvPrefixes,
  referencedEnv,
  resolveToolbox,
  stdioArgs,
} from './upstream/toolbox';

/** Bump when the snapshot layout or server entry shape changes. */
const STATE_VERSION = 1;
const IDLE_TIMEOUT_MS = Number(process.env.TP_IDLE_MS ?? 10 * 60_000);
const HTTP_SCHEMA_TTL_MS = 60_000;

export const stateDir = process.env.TP_HOME ?? join(homedir(), '.toolport');

export interface TargetOptions {
  files: string[];
  folder?: string;
  prebuilt: string[];
  url?: string;
  group?: string;
  dir?: string;
  link?: string;
  toolbox?: string;
  engine?: Engine;
}

/** mcporter: stdio through MCPorter's daemon (default). direct: tp runs Toolbox's HTTP server and calls it itself. */
export type Engine = 'mcporter' | 'direct';

export interface Target {
  id: string;
  label: string;
  kind: 'stdio' | 'http';
  /** MCPorter server entry for one pool slot. Slots differ only in TOOLPORT_SLOT. */
  entry(slot: number): RawServerEntry;
  /** Environment the Toolbox process receives (stdio only). */
  env: Record<string, string>;
  /** How to start Toolbox for this config (stdio targets only). */
  toolbox?: { command: string; config: ConfigInput; cwd: string; idleMs: number };
  /** For --url targets: the server's MCP endpoint, including any group. */
  url?: string;
  engine: Engine;
  /** Tools visible through tp, or undefined for all of them. */
  allowTools?: string[];
  /** How long a cached tool list stays valid; undefined means until the id changes. */
  schemaTtlMs?: number;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * tp's state holds copies of tools.yaml, which can contain inline passwords,
 * so the directory is private to the user.
 */
export function ensureStateDir() {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
}

export function resolveTarget(given: TargetOptions): Target {
  ensureStateDir();
  const opts = given.link ? mergeLink(given) : given;
  const engine = opts.engine ?? (process.env.TP_ENGINE as Engine | undefined) ?? 'mcporter';
  if (engine !== 'mcporter' && engine !== 'direct') throw new UsageError(`--engine must be mcporter or direct.`);
  if (opts.url) return { ...httpTarget(opts.url, opts.group), engine };
  return { ...stdioTarget(opts), engine };
}

function httpTarget(url: string, group?: string): Omit<Target, 'engine'> {
  const baseUrl = group ? `${url.replace(/\/+$/, '')}/${group}` : url;
  return {
    id: `h${sha(`${STATE_VERSION}:${baseUrl}`).slice(0, 16)}`,
    label: baseUrl,
    kind: 'http',
    // The server is already running and handles concurrent requests, so each
    // call uses its own short MCP session instead of a shared one.
    entry: () => ({ baseUrl, lifecycle: 'ephemeral' }),
    env: {},
    url: baseUrl,
    schemaTtlMs: HTTP_SCHEMA_TTL_MS,
  };
}

function stdioTarget(opts: TargetOptions): Omit<Target, 'engine'> {
  const start = resolve(opts.dir ?? process.cwd());
  let files = opts.files.map((f) => resolve(start, f));
  const folder = opts.folder ? resolve(start, opts.folder) : undefined;
  if (!folder && files.length === 0 && opts.prebuilt.length === 0) {
    const found = findUp(start, ['tools.yaml', 'tools.yml']);
    if (!found) {
      throw new UsageError(
        `No tools.yaml found in ${start} or its parents. Pass -f <file>, --config-folder <dir> or --prebuilt <name>.`,
      );
    }
    files = [found];
  }
  const configFiles = folder ? folderConfigFiles(folder) : files;
  for (const f of configFiles) if (!existsSync(f)) throw new UsageError(`Config file not found: ${f}`);
  const texts = configFiles.map((f) => readFileSync(f, 'utf8'));
  // Relative paths inside the config (a SQLite file, a resource file) resolve
  // against the process's working directory, as when you run toolbox by hand
  // next to the file.
  const cwd = folder ? dirname(folder) : configFiles.length ? dirname(configFiles[0]!) : start;
  const bin = resolveToolbox(opts.toolbox);

  const id = sha(
    JSON.stringify({
      v: STATE_VERSION,
      toolbox: bin.fingerprint,
      cwd,
      prebuilt: opts.prebuilt,
      folder: Boolean(folder),
      files: configFiles.map((f, i) => [basename(f), sha(texts[i]!)]),
    }),
  ).slice(0, 16);

  const snap = snapshot(id, configFiles, texts, Boolean(folder));
  const config: ConfigInput = { files: snap.files, folder: snap.folder, prebuilt: opts.prebuilt };
  const args = stdioArgs(config);
  const env = toolboxEnv(texts, opts.prebuilt);

  let allowTools: string[] | undefined;
  if (opts.group) {
    allowTools = groupTools(texts, opts.group);
    if (!allowTools) throw new UsageError(`Group "${opts.group}" is not defined in ${configFiles.join(', ')}.`);
  }

  const label = folder ?? (configFiles.length ? configFiles.join(', ') : `prebuilt ${opts.prebuilt.join(', ')}`);
  return {
    id,
    label: opts.group ? `${label} (group ${opts.group})` : label,
    kind: 'stdio',
    entry: (slot) => ({
      description: `tp: ${label}`,
      command: bin.path,
      args,
      cwd,
      env: { TOOLPORT_SLOT: String(slot) },
      lifecycle: { mode: 'keep-alive', idleTimeoutMs: IDLE_TIMEOUT_MS },
    }),
    env,
    allowTools,
    toolbox: { command: bin.path, config, cwd, idleMs: IDLE_TIMEOUT_MS },
  };
}

/** Copies the config into a directory named by its id, once. */
function snapshot(id: string, files: string[], texts: string[], isFolder: boolean) {
  const dir = join(stateDir, 'snapshots', id);
  const names = files.map((f, i) => (isFolder ? basename(f) : `${i}-${basename(f)}`));
  if (!existsSync(dir)) {
    const tmp = `${dir}.${process.pid}.tmp`;
    mkdirSync(tmp, { recursive: true });
    for (const [i, n] of names.entries()) writeFileSync(join(tmp, n), texts[i]!);
    try {
      renameSync(tmp, dir);
    } catch {
      rmSync(tmp, { recursive: true, force: true }); // another tp process won the race
    }
  }
  return isFolder ? { files: [], folder: dir } : { files: names.map((n) => join(dir, n)), folder: undefined };
}

const BASE_ENV = [
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
];
const BASE_PREFIXES = ['MCPORTER_', 'XDG_', 'GOOGLE_'];

/**
 * The environment Toolbox gets. MCPorter's daemon treats the environment as
 * part of a process's identity, so passing the caller's whole shell
 * environment would give every agent shell its own Toolbox process. tp passes
 * a fixed set instead: a few base variables, everything the config references,
 * prebuilt source prefixes, and names listed in TP_PASS_ENV.
 */
function toolboxEnv(texts: string[], prebuilt: string[]): Record<string, string> {
  const names = new Set(BASE_ENV);
  const missing: string[] = [];
  for (const text of texts) {
    for (const ref of referencedEnv(text)) {
      names.add(ref.name);
      if (!ref.hasDefault && process.env[ref.name] === undefined) missing.push(ref.name);
    }
  }
  for (const n of (process.env.TP_PASS_ENV ?? '').split(',').filter(Boolean)) names.add(n.trim());
  const prefixes = [...BASE_PREFIXES, ...prebuiltEnvPrefixes(prebuilt)];
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && (names.has(k) || prefixes.some((p) => k.startsWith(p)))) env[k] = v;
  }
  if (missing.length) {
    const names = [...new Set(missing)];
    throw new UsageError(
      `The config references ${names.map((m) => `\${${m}}`).join(', ')}, which ${names.length > 1 ? 'are' : 'is'} not set. ` +
        `Set ${names.length > 1 ? 'them' : 'it'} in this shell first, e.g. export ${names[0]}=..., ` +
        `or give ${names.length > 1 ? 'each' : 'it'} a default in the config: \${${names[0]}:value}.`,
    );
  }
  return env;
}

function findUp(dir: string, names: string[]): string | undefined {
  for (let d = dir; ; d = dirname(d)) {
    for (const n of names) if (existsSync(join(d, n))) return join(d, n);
    if (dirname(d) === d) return undefined;
  }
}

// --- links: `tp link shop` lets `tp @shop <tool>` run from any directory ---

const linksPath = () => join(stateDir, 'links.json');

export function readLinks(): Record<string, TargetOptions> {
  return existsSync(linksPath()) ? JSON.parse(readFileSync(linksPath(), 'utf8')) : {};
}

export function saveLink(name: string, opts: TargetOptions) {
  const start = resolve(opts.dir ?? process.cwd());
  const stored: TargetOptions = {
    ...opts,
    link: undefined,
    dir: start,
    files: opts.files.map((f) => resolve(start, f)),
    folder: opts.folder ? resolve(start, opts.folder) : undefined,
  };
  if (!stored.url && !stored.folder && stored.files.length === 0 && stored.prebuilt.length === 0) {
    const found = findUp(start, ['tools.yaml', 'tools.yml']);
    if (!found) throw new UsageError(`No tools.yaml found in ${start} or its parents.`);
    stored.files = [found];
  }
  const links = readLinks();
  links[name] = stored;
  ensureStateDir();
  writeFileSync(linksPath(), JSON.stringify(links, null, 2));
  return stored;
}

export function removeLink(name: string): boolean {
  const links = readLinks();
  if (!(name in links)) return false;
  delete links[name];
  writeFileSync(linksPath(), JSON.stringify(links, null, 2));
  return true;
}

function mergeLink(given: TargetOptions): TargetOptions {
  const link = readLinks()[given.link!];
  if (!link) throw new UsageError(`No link named @${given.link}. Create one with \`tp link ${given.link}\`.`);
  return {
    ...link,
    group: given.group ?? link.group,
    toolbox: given.toolbox ?? link.toolbox,
    engine: given.engine ?? link.engine,
  };
}
