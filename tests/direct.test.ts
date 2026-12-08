// End-to-end tests of the direct engine (--engine direct): tp runs Toolbox's
// HTTP server itself and calls it without MCPorter.
import { afterAll, expect, test } from 'bun:test';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { root, sandbox } from './helpers';

const sb = sandbox();
const direct = { TP_ENGINE: 'direct' };
const run = (args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}) =>
  sb.run(args, { ...opts, env: { ...direct, ...opts.env } });
const servers = () => JSON.parse(run(['ps']).out) as { key: string; port: number; pid: number }[];
afterAll(() => sb.cleanup());

test('calls a tool through a server tp starts, then reuses it', () => {
  const r = run(['search-orders', '--customer-id', '42']);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out)).toHaveLength(2);
  const [first] = servers();
  expect(run(['order-count']).code).toBe(0);
  expect(servers()).toEqual([expect.objectContaining({ pid: first!.pid })]);
});

test('exit codes match the MCPorter engine', () => {
  expect(run(['slow-sum', '--n', '50000000', '--timeout', '200']).code).toBe(4);
  expect(run(['order-count']).code).toBe(0); // a timed-out call does not block the next one
  expect(run(['nope']).code).toBe(2);
  const env = { SQLITE_DATABASE: join(sb.work, 'shop.db') };
  const r = run(['--prebuilt', 'sqlite', 'execute_sql', '--sql', 'SELECT * FROM missing_table'], { env });
  expect(r.code).toBe(1);
  expect(r.err).toContain('no such table');
});

test('a Toolbox that cannot start reports its own error (exit 3)', () => {
  const r = run(['--prebuilt', 'sqlite', 'execute_sql', '--sql', 'SELECT 1']); // SQLITE_DATABASE unset
  expect(r.code).toBe(3);
  expect(r.err).toContain('SQLITE_DATABASE');
});

test('concurrent first calls share one server', async () => {
  run(['stop', '--all']);
  const calls = Array.from({ length: 6 }, () =>
    Bun.spawn(['bun', join(root, 'src', 'cli.ts'), 'order-count'], { cwd: sb.work, env: { ...sb.env, ...direct }, stdout: 'ignore' }).exited,
  );
  expect(await Promise.all(calls)).toEqual([0, 0, 0, 0, 0, 0]);
  expect(servers()).toHaveLength(1);
});

test('a crashed Toolbox is replaced on the next call', async () => {
  const [s] = servers();
  process.kill(s!.pid, 'SIGKILL');
  await Bun.sleep(100);
  expect(run(['order-count']).code).toBe(0);
  expect(servers()[0]!.pid).not.toBe(s!.pid);
});

test('an edit to tools.yaml gets its own server', () => {
  const before = servers().map((s) => s.key);
  appendFileSync(join(sb.work, 'tools.yaml'), '---\nkind: tool\nname: one\ntype: sqlite-sql\nsource: shop-db\ndescription: One.\nstatement: SELECT 1 AS one;\n');
  expect(JSON.parse(run(['one']).out)).toEqual([{ one: 1 }]);
  expect(servers().map((s) => s.key).filter((k) => !before.includes(k))).toHaveLength(1);
});

test('--url calls a running Toolbox directly', () => {
  const [s] = servers();
  const r = run(['--url', `http://127.0.0.1:${s!.port}/mcp`, 'order-count'], { cwd: '/' });
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out)).toEqual([{ n: 3 }]);
  expect(run(['--url', 'http://127.0.0.1:1/mcp', 'order-count'], { cwd: '/' }).code).toBe(3);
});

test('tp stop and idle retirement end the server', async () => {
  expect(run(['stop']).out).toContain('Stopped 1');
  expect(servers().map((s) => s.key)).toHaveLength(1); // the server for the older config is still up
  expect(run(['stop', '--all']).code).toBe(0);
  expect(servers()).toEqual([]);
  expect(run(['order-count'], { env: { TP_IDLE_MS: '1000' } }).code).toBe(0);
  const [s] = servers();
  await Bun.sleep(3000);
  expect(servers()).toEqual([]);
  let alive = true;
  try {
    process.kill(s!.pid, 0);
  } catch {
    alive = false;
  }
  expect(alive).toBe(false);
});

test('a run file left by a crash, whose pid now belongs to another program, is replaced', async () => {
  expect(run(['one']).code).toBe(0);
  const [s] = servers();
  const stranger = Bun.spawn(['sleep', '30']);
  const runFile = join(sb.dir, 'state', 'run', `${s!.key}.json`);
  run(['stop', '--all']);
  await Bun.sleep(200);
  writeFileSync(runFile, JSON.stringify({ ...s, pid: stranger.pid, supervisorPid: stranger.pid, port: 1, startedAt: 0, idleMs: 60_000 }));
  expect(run(['one']).code).toBe(0);
  expect(run(['stop', '--all']).code).toBe(0);
  expect(stranger.killed || stranger.exitCode !== null).toBe(false); // tp never signalled it
  stranger.kill();
});

test('large results arrive whole', () => {
  const sql = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 20000) SELECT x FROM c';
  const r = run(['--prebuilt', 'sqlite', 'execute_sql', '--sql', sql, '--output', 'ndjson'], { env: { SQLITE_DATABASE: join(sb.work, 'shop.db') } });
  expect(r.code).toBe(0);
  const lines = r.out.trim().split('\n');
  expect(lines).toHaveLength(20000);
  expect(lines[19999]).toBe('{"x":20000}');
});

test('the compiled binary starts its own supervisor', () => {
  const bin = join(root, 'bin', 'tp');
  if (!existsSync(bin)) return; // built by `bun run build`
  const p = Bun.spawnSync([bin, 'order-count'], { cwd: sb.work, env: { ...sb.env, ...direct } });
  expect(p.exitCode).toBe(0);
  expect(JSON.parse(p.stdout.toString())).toEqual([{ n: 3 }]);
});
