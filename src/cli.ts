#!/usr/bin/env bun
import { join } from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { Exit, UsageError } from './errors';
import { acquireSlot, DEFAULT_SLOTS } from './pool';
import { isToolFlag, parseToolArgs, readSchemaCache, toolHelp, writeSchemaCache } from './schema';
import { directKey, listServers, openDirectSession, serve, stopServers } from './direct';
import {
  type Engine,
  readLinks,
  removeLink,
  resolveTarget,
  saveLink,
  stateDir,
  type Target,
  type TargetOptions,
} from './target';
import type { Session, ToolInfo } from './upstream/mcporter';
import { httpArgs, normalizeResult, resolveToolbox, toolboxVersion } from './upstream/toolbox';

const USAGE = `tp: run MCP Toolbox database tools as commands

Usage:
  tp [target] <tool> [--param value ...] [--output json|ndjson|table|raw]
  tp [target]                    list the tools
  tp [target] <tool> --help      show a tool's parameters
  tp [target] schema [<tool>]    print input schemas as JSON
  tp [target] call <tool> ...    call a tool whose name collides with a tp command
  tp [target] link <name>        save this target so \`tp @<name>\` works anywhere
  tp unlink <name> | tp links
  tp [target] build <name> [-o <path>]   compile a standalone CLI with MCPorter
  tp [target] doctor             show versions and where state lives
  tp daemon status|stop|restart  manage MCPorter's keep-alive daemon
  tp ps                          list the Toolbox servers the direct engine runs
  tp [target] stop | tp stop --all   stop direct-engine servers

Target (default: the nearest tools.yaml in this directory or a parent):
  -f, --config <file>     a Toolbox config file (repeatable)
  --configs <a,b>         several config files
  --config-folder <dir>   every .yaml/.yml file in a folder
  --prebuilt <name>       a Toolbox prebuilt config, e.g. postgres or postgres/data
  --url <url>             a running Toolbox HTTP server, e.g. http://127.0.0.1:5000/mcp
  --group <name>          only the tools in this group
  -C <dir>                resolve the target from <dir>
  @<name>                 a saved link
  --toolbox <path>        the toolbox binary (default: TP_TOOLBOX or PATH)
  --engine <name>         mcporter (default) or direct; also TP_ENGINE or a link's setting

Call options:
  --output <fmt>          json (default), ndjson, table or raw
  --json <object>         tool arguments as one JSON object; - reads it from stdin
  --timeout <ms>          per-call timeout (default 60000)
  --cold                  skip the warm process for this call

Exit codes: 0 ok, 1 tool error, 2 usage error, 3 connection error, 4 timeout`;

interface CallFlags {
  output: 'json' | 'ndjson' | 'table' | 'raw';
  timeoutMs: number;
  cold: boolean;
  help: boolean;
  jsonArgs?: string;
  stdinArgs: boolean;
}

let currentTarget: Target | undefined;
const TIMEOUT_COOLDOWN_MS = Number(process.env.TP_TIMEOUT_COOLDOWN_MS ?? 30_000);

/** Returned by main when the process must stay alive (the MCPorter daemon host). */
const KEEP_RUNNING = -1;

// MCPorter is loaded only when a call goes through it, so the direct engine
// does not pay for loading it.
const mcporter = () => import('./upstream/mcporter');

async function main(argv: string[]): Promise<number> {
  if (argv[0] === '__serve') {
    await serve();
    return KEEP_RUNNING;
  }
  const target: TargetOptions = { files: [], prebuilt: [] };
  let slots = DEFAULT_SLOTS;
  let i = 0;
  const value = (flag: string) => {
    const v = argv[++i];
    if (v === undefined) throw new UsageError(`${flag} needs a value.`);
    return v;
  };
  for (; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-f' || a === '--config') target.files.push(value(a));
    else if (a === '--configs') target.files.push(...value(a).split(','));
    else if (a === '--config-folder') target.folder = value(a);
    else if (a === '--prebuilt') target.prebuilt.push(value(a));
    else if (a === '--url') target.url = value(a);
    else if (a === '--group') target.group = value(a);
    else if (a === '-C') target.dir = value(a);
    else if (a === '--toolbox') target.toolbox = value(a);
    else if (a === '--slots') slots = Number(value(a));
    else if (a === '--engine') target.engine = value(a) as Engine;
    else if (a.startsWith('@') && a.length > 1) target.link = a.slice(1);
    else if (a === '-h' || a === '--help') return print(USAGE);
    else if (a === '-v' || a === '--version') return print(pkg.version);
    else break;
  }
  const rest = argv.slice(i);
  const command = rest[0];

  // Commands that need no target.
  if (command === 'help') return print(USAGE);
  if (command === 'links') return print(JSON.stringify(readLinks(), null, 2));
  if (command === 'unlink') {
    if (!rest[1]) throw new UsageError('tp unlink <name>');
    if (removeLink(rest[1])) return Exit.ok;
    console.error(`No link named ${rest[1]}.`);
    return Exit.usage;
  }
  if (command === 'ps')
    return printRows(
      listServers().map(({ key, label, port, pid, idleSeconds }) => ({ key, label, port, pid, idleSeconds })),
    );
  if (command === 'stop' && rest[1] === '--all') return print(`Stopped ${stopServers()} server(s).`);
  if (command === 'daemon') {
    const { handleDaemonCli } = await mcporter();
    await handleDaemonCli(rest.slice(1), { configPath: join(stateDir, 'daemon.json'), configExplicit: false });
    // MCPorter starts its daemon by re-running this binary as
    // `tp daemon start --foreground`; that process must keep running.
    return rest[1] === 'start' && rest.includes('--foreground') ? KEEP_RUNNING : Exit.ok;
  }
  if (command === 'link') {
    if (!rest[1]) throw new UsageError('tp link <name>');
    const stored = saveLink(rest[1], target);
    console.error(
      `Linked @${rest[1]} to ${stored.url ?? stored.folder ?? (stored.files.join(', ') || `prebuilt ${stored.prebuilt.join(', ')}`)}.`,
    );
    return Exit.ok;
  }

  const t = resolveTarget(target);
  currentTarget = t;
  // Toolbox inherits tp's environment; keep it to the fixed set tp computed
  // so every caller shares the same warm process.
  if (t.kind === 'stdio') replaceEnv(t.env);
  const prefix = target.link ? `tp @${target.link}` : 'tp';

  if (command === undefined) return listTools(t, await tools(t, slots));
  if (command === 'schema') return schema(t, await tools(t, slots), rest[1]);
  if (command === 'doctor') return doctor(t, slots);
  if (command === 'build') return build(t, await tools(t, slots), rest.slice(1));
  if (command === 'stop') return print(`Stopped ${t.kind === 'stdio' ? stopServers([directKey(t)]) : 0} server(s).`);

  const callArgv = command === 'call' ? rest.slice(1) : rest;
  const toolName = callArgv[0];
  if (!toolName) throw new UsageError('tp call <tool> ...');
  const all = await tools(t, slots);
  const tool = all.find((x) => x.name === toolName);
  if (!tool) {
    throw new UsageError(
      `Unknown tool "${toolName}". Tools: ${all.map((x) => x.name).join(', ') || 'none'}. Run \`${prefix}\` to list them.`,
    );
  }
  const { flags, toolArgv } = splitCallFlags(tool, callArgv.slice(1));
  if (flags.help) return print(toolHelp(tool, prefix));
  let base: Record<string, unknown> = {};
  if (flags.jsonArgs !== undefined) base = parseJsonArgs(flags.jsonArgs);
  if (flags.stdinArgs) base = { ...base, ...parseJsonArgs(await Bun.stdin.text()) };
  const args = parseToolArgs(tool, toolArgv, base);
  return callTool(t, tool.name, args, flags, slots);
}

/** Separates tp's own call flags from the tool's flags. A tool parameter with the same name wins; tp's flag stays reachable as --tp-<flag>. */
function splitCallFlags(tool: ToolInfo, argv: string[]) {
  const flags: CallFlags = { output: 'json', timeoutMs: 60_000, cold: false, help: false, stdinArgs: false };
  const toolArgv: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    const [rawName, inline] = token.startsWith('--') ? token.slice(2).split(/=(.*)/s, 2) : [token, undefined];
    const name = rawName!.startsWith('tp-') ? rawName!.slice(3) : rawName!;
    const ours = token.startsWith('--') && (rawName!.startsWith('tp-') || !isToolFlag(tool, rawName!));
    const take = () => {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new UsageError(`--${name} needs a value.`);
      return v;
    };
    if (token === '-') flags.stdinArgs = true;
    else if (token === '-h' || (ours && name === 'help')) flags.help = true;
    else if (ours && name === 'output') {
      const v = take();
      if (!['json', 'ndjson', 'table', 'raw'].includes(v))
        throw new UsageError(`--output must be json, ndjson, table or raw.`);
      flags.output = v as CallFlags['output'];
    } else if (ours && (name === 'ndjson' || name === 'table' || name === 'raw')) flags.output = name;
    else if (ours && name === 'timeout') {
      const v = Number(take());
      if (!(v > 0)) throw new UsageError('--timeout expects milliseconds greater than 0.');
      flags.timeoutMs = v;
    } else if (ours && name === 'json') flags.jsonArgs = take();
    else if (ours && name === 'cold') flags.cold = true;
    else toolArgv.push(token);
  }
  return { flags, toolArgv };
}

function parseJsonArgs(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {}
  throw new UsageError('Tool arguments must be a JSON object, e.g. {"customer_id": 42}.');
}

// --- talking to Toolbox ---

async function serverConfig(t: Target, slot: number | 'cold') {
  const name = `tp-${t.id}-${slot === 'cold' ? 'cold' : `s${slot}`}`;
  const entry = slot === 'cold' ? { ...t.entry(0), lifecycle: 'ephemeral' as const } : t.entry(slot);
  // The file is written once and never rewritten, so its name covers every
  // setting in the entry (idle timeout, toolbox path), not only the config id.
  const hash = Bun.hash(JSON.stringify(entry)).toString(16);
  const { writeServerConfig } = await mcporter();
  return { name, path: writeServerConfig(join(stateDir, 'servers', `${name}-${hash}.json`), name, entry) };
}

async function withSession<T>(
  t: Target,
  slots: number,
  cold: boolean,
  timeoutMs: number,
  fn: (s: Session) => Promise<T>,
): Promise<T> {
  if (t.engine === 'direct' && !cold) return fn(await openDirectSession(t));
  // HTTP servers handle concurrent requests themselves, so they need no pool.
  const lease = t.kind === 'stdio' && !cold ? await acquireSlot(t.id, slots, timeoutMs) : undefined;
  const { name, path } = await serverConfig(t, cold ? 'cold' : (lease?.slot ?? 0));
  const { openSession } = await mcporter();
  const session = await openSession(path, name);
  try {
    return await fn(session);
  } catch (error) {
    if (lease && exitCodeFor(error) === Exit.timeout) lease.cooldown(TIMEOUT_COOLDOWN_MS);
    throw error;
  } finally {
    await session.close().catch(() => {});
    lease?.release();
  }
}

async function tools(t: Target, slots: number): Promise<ToolInfo[]> {
  let list = readSchemaCache(t.id, t.schemaTtlMs);
  if (!list) {
    list = await withSession(t, slots, false, 60_000, (s) => s.listTools());
    writeSchemaCache(t.id, list);
  }
  return t.allowTools ? list.filter((x) => t.allowTools!.includes(x.name)) : list;
}

async function callTool(t: Target, tool: string, args: Record<string, unknown>, flags: CallFlags, slots: number) {
  const raw = await withSession(t, slots, flags.cold, flags.timeoutMs, (s) => s.callTool(tool, args, flags.timeoutMs));
  const result = normalizeResult(raw);
  if (result.isError) {
    if (flags.output === 'raw') print(JSON.stringify(raw));
    console.error(result.items.map(String).join('\n') || `${tool} failed.`);
    return Exit.toolError;
  }
  const out = process.stdout.isTTY;
  if (flags.output === 'raw') print(JSON.stringify(raw, null, out ? 2 : 0));
  else if (flags.output === 'ndjson') print(result.items.map((r) => JSON.stringify(r)).join('\n'));
  else if (flags.output === 'table') print(table(result.items));
  else print(JSON.stringify(result.items, null, out ? 2 : 0));
  return Exit.ok;
}

// --- other commands ---

function listTools(t: Target, list: ToolInfo[]) {
  if (!process.stdout.isTTY) return print(JSON.stringify(list.map(({ name, description }) => ({ name, description }))));
  const width = Math.max(0, ...list.map((x) => x.name.length));
  return print(
    [
      `Tools from ${t.label}:`,
      '',
      ...list.map((x) => `  ${x.name.padEnd(width)}  ${firstLine(x.description)}`),
      '',
      "Run `tp <tool> --help` for a tool's parameters.",
    ].join('\n'),
  );
}

function schema(_t: Target, list: ToolInfo[], name?: string) {
  if (!name) return print(JSON.stringify(list, null, 2));
  const tool = list.find((x) => x.name === name);
  if (!tool) throw new UsageError(`Unknown tool "${name}".`);
  return print(JSON.stringify(tool, null, 2));
}

async function doctor(t: Target, slots: number) {
  const info: Record<string, unknown> = {
    tp: pkg.version,
    mcporter: await (await mcporter()).mcporterVersion(),
    target: t.label,
    transport: t.kind,
    engine: t.engine,
    id: t.id,
    stateDir,
    slots: t.kind === 'stdio' ? slots : undefined,
    schemaCached: readSchemaCache(t.id, t.schemaTtlMs) !== undefined,
  };
  if (t.kind === 'stdio') {
    const bin = resolveToolbox(process.env.TP_TOOLBOX);
    info.toolbox = { path: bin.path, version: toolboxVersion(bin) };
    info.toolboxEnv = Object.keys(t.env).sort();
    const entry = t.entry(0);
    const args = t.engine === 'direct' ? httpArgs(t.toolbox!.config, 5000) : entry.args!;
    info.toolboxCommand = `cd ${entry.cwd} && ${entry.command} ${args.join(' ')}`;
    if (t.engine === 'direct') info.directServer = listServers().find((r) => r.key === directKey(t)) ?? 'not running';
  }
  return print(JSON.stringify(info, null, 2));
}

async function build(t: Target, list: ToolInfo[], argv: string[]) {
  const name = argv[0];
  if (!name || name.startsWith('-')) throw new UsageError('tp build <name> [-o <path>]');
  const oi = argv.indexOf('-o');
  const out = oi !== -1 && argv[oi + 1] ? argv[oi + 1]! : name;
  const version = await (await mcporter()).mcporterVersion();
  const cmd = [
    'bunx',
    `mcporter@${version}`,
    'generate-cli',
    '--name',
    name,
    '--server',
    // generate-cli reads a server's location only from `command`, which also takes a URL.
    JSON.stringify(t.kind === 'http' ? { name, command: t.url } : { name, ...t.entry(0) }),
    '--include-tools',
    list.map((x) => x.name).join(','),
    '--runtime',
    'bun',
    '--compile',
    out,
  ];
  console.error(`Building ${out} with MCPorter ${version}...`);
  const proc = Bun.spawn(cmd, { stdout: 'inherit', stderr: 'inherit', env: { ...process.env, ...t.env } });
  return (await proc.exited) === 0 ? Exit.ok : Exit.connection;
}

// --- helpers ---

function replaceEnv(env: Record<string, string>) {
  for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
  Object.assign(process.env, env);
}

function printRows(rows: object[]) {
  return print(process.stdout.isTTY ? table(rows) : JSON.stringify(rows));
}

function table(rows: unknown[]): string {
  if (rows.length === 0) return '(no rows)';
  if (!rows.every((r) => r && typeof r === 'object' && !Array.isArray(r)))
    return rows.map((r) => JSON.stringify(r)).join('\n');
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r as object)))];
  const cell = (v: unknown) =>
    v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const body = rows.map((r) => cols.map((c) => cell((r as Record<string, unknown>)[c])));
  const widths = cols.map((c, i) => Math.max(c.length, ...body.map((row) => row[i]!.length)));
  const line = (cells: string[]) =>
    cells
      .map((v, i) => v.padEnd(widths[i]!))
      .join('  ')
      .trimEnd();
  return [line(cols), line(widths.map((w) => '-'.repeat(w))), ...body.map(line)].join('\n');
}

const firstLine = (s?: string) => (s ?? '').split('\n')[0]!;

// Writes to a pipe complete asynchronously, so each write's completion is
// awaited before exit; otherwise a large result piped to jq would be cut off.
// (Bun.write(Bun.stdout) is not used: on Bun 1.4.5 it repeats chunks when a
// pipe fills up.)
let output: Promise<unknown> = Promise.resolve();

function print(text: string): number {
  output = output.then(
    () => new Promise<void>((resolve, reject) => process.stdout.write(`${text}\n`, (e) => (e ? reject(e) : resolve()))),
  );
  return Exit.ok;
}

function describeError(error: unknown, t?: Target): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    t?.kind === 'stdio' &&
    t.engine === 'mcporter' &&
    /CONNECTION_CLOSED|connection closed|did not become ready/i.test(message)
  ) {
    return `${message}\nToolbox stopped before answering, usually because it could not connect to the database. Run \`tp doctor\` for the exact toolbox command, and run it by hand to see Toolbox's own error.`;
  }
  return message;
}

function exitCodeFor(error: unknown): number {
  if (error instanceof UsageError) return Exit.usage;
  const message = error instanceof Error ? error.message : String(error);
  return /timed? ?out|timeout/i.test(message) ? Exit.timeout : Exit.connection;
}

/**
 * Exits once stdout has flushed, so large results piped to another program
 * are not cut off. tp exits explicitly because MCPorter's client can leave
 * sockets open that would otherwise keep the process alive.
 */
function exit(code: number) {
  output.then(
    () => process.exit(code),
    () => process.exit(code),
  );
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== KEEP_RUNNING) exit(code);
  },
  (error) => {
    console.error(`tp: ${describeError(error, currentTarget)}`);
    exit(exitCodeFor(error));
  },
);
