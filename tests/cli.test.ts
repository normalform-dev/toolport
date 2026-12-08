// End-to-end tests of the tp command against the SQLite example, each run in
// an isolated tp state directory and MCPorter daemon.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { appendFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { root, sandbox } from './helpers';

const sb = sandbox();
beforeAll(() => {
  // first call starts Toolbox and fills the schema cache
  expect(sb.run([]).code).toBe(0);
});
afterAll(() => sb.cleanup());

test('lists tools as JSON when stdout is not a terminal', () => {
  const r = sb.run([]);
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out).map((t: { name: string }) => t.name)).toContain('search-orders');
});

test('calls a tool and returns rows as one JSON array', () => {
  const r = sb.run(['search-orders', '--customer-id', '42']);
  expect(r.code).toBe(0);
  const rows = JSON.parse(r.out);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ customer_id: 42, total: 7.25 });
});

test('output formats', () => {
  expect(sb.run(['search-orders', '--customer-id', '42', '--output', 'ndjson']).out.trim().split('\n')).toHaveLength(2);
  expect(sb.run(['search-orders', '--customer-id', '42', '--table']).out).toContain('customer_id');
  expect(JSON.parse(sb.run(['order-count', '--raw']).out).content).toBeArray();
});

test('arguments from --json and stdin', () => {
  expect(JSON.parse(sb.run(['search-orders', '--json', '{"customer_id":7}']).out)).toHaveLength(1);
  expect(JSON.parse(sb.run(['search-orders', '-'], { stdin: '{"customer_id":7}' }).out)).toHaveLength(1);
});

test('--help prints parameters without calling the tool', () => {
  const r = sb.run(['search-orders', '--help']);
  expect(r.code).toBe(0);
  expect(r.out).toContain('--customer-id <integer>');
});

test('exit code 2 for usage errors', () => {
  expect(sb.run(['nope']).code).toBe(2);
  expect(sb.run(['search-orders']).code).toBe(2);
  expect(sb.run(['search-orders', '--customer-id', 'x']).code).toBe(2);
  expect(sb.run(['-f', 'missing.yaml']).code).toBe(2);
  const noConfig = sb.run([], { cwd: '/' });
  expect(noConfig.code).toBe(2);
  expect(noConfig.err).toContain('No tools.yaml found');
});

test('an edit to tools.yaml is visible on the next call, including tool errors (exit 1)', () => {
  appendFileSync(
    join(sb.work, 'tools.yaml'),
    '---\nkind: tool\nname: bad-sql\ntype: sqlite-sql\nsource: shop-db\ndescription: Broken.\nstatement: SELECT * FROM missing_table;\n',
  );
  const r = sb.run(['bad-sql']);
  expect(r.code).toBe(1);
  expect(r.err).toContain('no such table');
});

test('a referenced variable that is not set is a usage error', () => {
  appendFileSync(join(sb.work, 'tools.yaml'), '---\nkind: tool\nname: env-tool\ntype: sqlite-sql\nsource: shop-db\ndescription: ${TP_TEST_UNSET}\nstatement: SELECT 1;\n');
  const r = sb.run(['order-count']);
  expect(r.code).toBe(2);
  expect(r.err).toContain('${TP_TEST_UNSET}');
  expect(sb.run(['order-count'], { env: { TP_TEST_UNSET: 'x' } }).code).toBe(0);
});

test('groups limit the visible tools', () => {
  appendFileSync(join(sb.work, 'tools.yaml'), '---\nkind: group\nname: counts\ntools: [order-count]\n');
  const env = { TP_TEST_UNSET: 'x' };
  expect(JSON.parse(sb.run(['--group', 'counts'], { env }).out).map((t: { name: string }) => t.name)).toEqual(['order-count']);
  expect(sb.run(['--group', 'counts', 'search-orders', '--customer-id', '1'], { env }).code).toBe(2);
  expect(sb.run(['--group', 'missing'], { env }).code).toBe(2);
});

test('links make a target callable from any directory', () => {
  const env = { TP_TEST_UNSET: 'x' };
  expect(sb.run(['link', 'shop'], { env }).code).toBe(0);
  const r = sb.run(['@shop', 'order-count'], { cwd: '/', env });
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out)).toEqual([{ n: 3 }]);
  expect(sb.run(['unlink', 'shop']).code).toBe(0);
  expect(sb.run(['@shop', 'order-count'], { cwd: '/' }).code).toBe(2);
});

test('the state directory is private to the user', () => {
  expect(statSync(join(sb.dir, 'state')).mode & 0o777).toBe(0o700);
  expect(readdirSync(join(sb.dir, 'state', 'snapshots')).length).toBeGreaterThan(0);
});

test('large results piped to another program arrive whole and in order', () => {
  const sql = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 20000) SELECT x FROM c';
  const env = { SQLITE_DATABASE: join(sb.work, 'shop.db') };
  const r = sb.run(['--prebuilt', 'sqlite', 'execute_sql', '--sql', sql, '--output', 'ndjson'], { env });
  expect(r.code).toBe(0);
  const lines = r.out.trim().split('\n');
  expect(lines).toHaveLength(20000);
  expect(lines[19999]).toBe('{"x":20000}');
});

test('the compiled binary starts its own MCPorter daemon', () => {
  const bin = join(root, 'bin', 'tp');
  if (!existsSync(bin)) return; // built by `bun run build`
  const fresh = sandbox();
  try {
    const p = Bun.spawnSync([bin, 'order-count'], { cwd: fresh.work, env: fresh.env });
    expect(p.exitCode).toBe(0);
    expect(JSON.parse(p.stdout.toString())).toEqual([{ n: 3 }]);
  } finally {
    Bun.spawnSync([bin, 'daemon', 'stop'], { env: fresh.env });
    fresh.cleanup();
  }
});
