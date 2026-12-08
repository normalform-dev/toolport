// The direct engine: tp runs Toolbox's own HTTP server on a loopback port and
// sends each call to it as one plain HTTP request, with no MCPorter daemon in
// between. Toolbox's HTTP server handles concurrent requests, so this engine
// needs no slot pool.
//
// Each config version and environment gets one server. A small supervisor
// process (`tp __serve`) starts Toolbox, records it in run/<key>.json, and
// stops it when it has been idle for idleMs, when Toolbox exits, or when
// `tp stop` removes the run file. Callers touch the run file on every call,
// so its mtime is the last-used time.
import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type Target, stateDir } from './target';
import type { Session } from './upstream/mcporter';
import { httpArgs, type ConfigInput } from './upstream/toolbox';
import { HttpConnectRefused, listTools, rpc } from './upstream/toolbox-http';

const START_TIMEOUT_MS = 30_000;
const runDir = () => join(stateDir, 'run');

export interface RunInfo {
  key: string;
  label: string;
  port: number;
  /** Toolbox's pid. */
  pid: number;
  supervisorPid: number;
  startedAt: number;
  idleMs: number;
}

interface ServeSpec {
  key: string;
  label: string;
  command: string;
  config: ConfigInput;
  cwd: string;
  idleMs: number;
}

const files = (key: string) => {
  const d = runDir();
  return {
    run: join(d, `${key}.json`),
    lock: join(d, `${key}.lock`),
    log: join(d, `${key}.log`),
    err: join(d, `${key}.err`),
  };
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Whether a pid still runs the process tp recorded, checked by its command
 * line, since after a reboot or a crash the pid may belong to something else.
 */
function isOurs(pid: number, needle: string): boolean {
  if (!alive(pid)) return false;
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).includes(needle);
  } catch {
    return false;
  }
}

/** Ends a recorded server: its supervisor stops Toolbox; if the supervisor is gone, Toolbox is stopped directly. */
function retire(run: RunInfo) {
  rmSync(files(run.key).run, { force: true });
  const target = isOurs(run.supervisorPid, '__serve')
    ? run.supervisorPid
    : isOurs(run.pid, `--port ${run.port}`)
      ? run.pid
      : undefined;
  if (target) {
    try {
      process.kill(target, 'SIGTERM');
    } catch {}
  }
}

function readRun(path: string): RunInfo | undefined {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RunInfo;
  } catch {
    return undefined;
  }
}

/** The server key: the config id plus the environment, since credentials in the environment change what Toolbox connects to. */
export function directKey(t: Target): string {
  const env = Object.entries(t.env).sort(([a], [b]) => a.localeCompare(b));
  return `${t.id}-${Bun.hash(JSON.stringify(env)).toString(16)}`;
}

// --- client side ---

export async function openDirectSession(t: Target): Promise<Session> {
  if (t.kind === 'http') return httpSession(() => Promise.resolve(new URL(t.url!)));
  const key = directKey(t);
  let url: URL | undefined;
  const endpoint = async (restart = false) => {
    if (restart) {
      // A refused connection proves nothing listens on the recorded port.
      const run = readRun(files(key).run);
      if (run) retire(run);
    }
    if (!url || restart) url = new URL(`http://127.0.0.1:${await ensureServer(t, key)}/mcp`);
    return url;
  };
  return httpSession(endpoint, () => touch(files(key).run));
}

function httpSession(endpoint: (restart?: boolean) => Promise<URL>, touched?: () => void): Session {
  // A refused connection means the server stopped since it was recorded; the
  // request was never sent, so it is retried once against a fresh server.
  const once = async <T>(fn: (url: URL) => Promise<T>): Promise<T> => {
    touched?.();
    try {
      return await fn(await endpoint());
    } catch (e) {
      if (!(e instanceof HttpConnectRefused) || !touched) throw e;
      return fn(await endpoint(true));
    }
  };
  return {
    listTools: () => once((url) => listTools(url, 60_000)),
    callTool: (tool, args, timeoutMs) =>
      once((url) => rpc(url, 'tools/call', { name: tool, arguments: args }, timeoutMs)),
    close: async () => {},
  };
}

function touch(path: string) {
  const now = new Date();
  try {
    utimesSync(path, now, now);
  } catch {}
}

/** Returns the port of a running server for this key, starting one if needed. */
async function ensureServer(t: Target, key: string): Promise<number> {
  const f = files(key);
  const deadline = Date.now() + START_TIMEOUT_MS;
  let started = false;
  let supervisorExit: number | null | undefined;
  for (;;) {
    const run = readRun(f.run);
    if (run && alive(run.pid) && alive(run.supervisorPid)) return run.port;
    // Toolbox or its supervisor died; without the supervisor nothing would idle Toolbox out.
    if (run) retire(run);
    if (started && existsSync(f.err)) {
      const message = readFileSync(f.err, 'utf8').trim();
      rmSync(f.err, { force: true });
      throw new Error(`Toolbox did not start:\n${message}`);
    }
    if (started && supervisorExit !== undefined) {
      rmSync(f.lock, { force: true });
      throw new Error(`The tp supervisor exited (code ${supervisorExit}) before Toolbox was ready; see ${f.log}.`);
    }
    // Each caller starts at most one supervisor; others wait for its run file.
    if (!started && takeLock(f.lock)) {
      started = true;
      rmSync(f.err, { force: true });
      startSupervisor(t, key).on('exit', (code) => {
        supervisorExit = code;
      });
    }
    if (Date.now() > deadline)
      throw new Error(`Toolbox did not become ready within ${START_TIMEOUT_MS / 1000}s; see ${f.log}.`);
    await Bun.sleep(20);
  }
}

/** One caller starts the server; the lock holds its pid so a crashed starter does not block others. */
function takeLock(path: string): boolean {
  mkdirSync(runDir(), { recursive: true });
  try {
    const fd = openSync(path, 'wx');
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch {
    let owner = 0;
    try {
      owner = Number(readFileSync(path, 'utf8') || 0);
    } catch {
      return takeLock(path); // the holder released it in between
    }
    if (owner && alive(owner)) return false;
    rmSync(path, { force: true });
    return takeLock(path);
  }
}

function startSupervisor(t: Target, key: string) {
  const spec: ServeSpec = { key, label: t.label, ...t.toolbox! };
  // A compiled tp re-runs itself; from source, bun runs cli.ts again.
  const compiled = process.argv[1]?.startsWith('/$bunfs/');
  const args = compiled ? ['__serve'] : [process.argv[1]!, '__serve'];
  // The spec travels in the environment, next to the credentials, so nothing
  // secret is written to disk.
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: { ...t.env, TP_HOME: stateDir, TP_SERVE_SPEC: JSON.stringify(spec) },
  });
  child.unref();
  return child;
}

// --- supervisor side (`tp __serve`) ---

export async function serve() {
  const spec = JSON.parse(process.env.TP_SERVE_SPEC ?? '{}') as ServeSpec;
  delete process.env.TP_SERVE_SPEC;
  delete process.env.TP_HOME;
  const f = files(spec.key);
  const fail = (message: string) => {
    writeFileSync(f.err, message);
    rmSync(f.lock, { force: true });
    process.exit(1);
  };

  let toolbox: ReturnType<typeof Bun.spawn> | undefined;
  let port = 0;
  for (let attempt = 0; attempt < 3 && !toolbox; attempt++) {
    port = freePort();
    const log = openSync(f.log, 'w');
    const proc = Bun.spawn([spec.command, ...httpArgs(spec.config, port)], {
      cwd: spec.cwd,
      env: process.env,
      stdin: 'ignore',
      stdout: log,
      stderr: log,
    });
    closeSync(log);
    const ready = await waitReady(proc, port);
    if (ready) toolbox = proc;
    else {
      const log = existsSync(f.log) ? readFileSync(f.log, 'utf8').trim() : '';
      // Another program took the port between probing and binding: try another.
      if (/address already in use/i.test(log)) continue;
      fail(log.split('\n').slice(-5).join('\n') || `toolbox exited with code ${proc.exitCode}`);
    }
  }
  if (!toolbox) return fail('no free port after 3 attempts');

  const info: RunInfo = {
    key: spec.key,
    label: spec.label,
    port,
    pid: toolbox.pid,
    supervisorPid: process.pid,
    startedAt: Date.now(),
    idleMs: spec.idleMs,
  };
  const tmp = `${f.run}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info));
  renameSync(tmp, f.run);
  rmSync(f.lock, { force: true });

  const shutdown = () => {
    toolbox!.kill();
    if (readRun(f.run)?.supervisorPid === process.pid) rmSync(f.run, { force: true });
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  toolbox.exited.then(shutdown);
  setInterval(() => {
    let lastUsed: number;
    try {
      lastUsed = statSync(f.run).mtimeMs;
    } catch {
      return shutdown(); // `tp stop` removed the run file
    }
    if (readRun(f.run)?.supervisorPid !== process.pid || Date.now() - lastUsed > spec.idleMs) shutdown();
  }, 1000);
}

function freePort(): number {
  const server = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } });
  const port = server.port;
  server.stop(true);
  return port;
}

/** Waits until Toolbox answers tools/list, or exits. */
async function waitReady(proc: ReturnType<typeof Bun.spawn>, port: number): Promise<boolean> {
  const url = new URL(`http://127.0.0.1:${port}/mcp`);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) return false;
    try {
      await rpc(url, 'tools/list', {}, 2000);
      return true;
    } catch {
      await Bun.sleep(25);
    }
  }
  proc.kill();
  return false;
}

// --- tp ps / tp stop ---

export function listServers(): (RunInfo & { idleSeconds: number })[] {
  if (!existsSync(runDir())) return [];
  return readdirSync(runDir())
    .filter((n) => n.endsWith('.json'))
    .flatMap((n) => {
      const path = join(runDir(), n);
      const run = readRun(path);
      if (!run || !alive(run.pid)) return [];
      return [{ ...run, idleSeconds: Math.round((Date.now() - statSync(path).mtimeMs) / 1000) }];
    });
}

/** Stops the servers with the given keys, or all of them. Returns how many were running. */
export function stopServers(keys?: string[]): number {
  const running = listServers().filter((r) => !keys || keys.includes(r.key));
  for (const r of running) retire(r);
  return running.length;
}
