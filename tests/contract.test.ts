// Contract tests: each test states one assumption tp makes about MCPorter or
// MCP Toolbox. Run them after upgrading either project (scripts/upgrade.sh
// does). A failure names the assumption that broke and the one tp file that
// has to change.
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './helpers';

const dir = mkdtempSync('/tmp/tpc-');
process.env.MCPORTER_DAEMON_DIR = join(dir, 'd');
process.env.TP_HOME = join(dir, 'state');
const mcporter = await import('mcporter');
const adapter = await import('../src/upstream/mcporter');
const toolbox = await import('../src/upstream/toolbox');
const http = await import('../src/upstream/toolbox-http');

const config = join(root, 'examples', 'sqlite', 'tools.yaml');
const bin = toolbox.resolveToolbox();
const entry = (slot: number) => ({
  command: bin.path,
  args: toolbox.stdioArgs({ files: [config], prebuilt: [] }),
  cwd: join(root, 'examples', 'sqlite'),
  env: { TOOLPORT_SLOT: String(slot) },
  lifecycle: { mode: 'keep-alive' as const, idleTimeoutMs: 60_000 },
});
const serverFile = (slot: number) =>
  adapter.writeServerConfig(join(dir, `s${slot}.json`), `contract-s${slot}`, entry(slot));
const toolboxProcesses = () =>
  execFileSync('ps', ['-eo', 'command'], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(config) && l.includes('--stdio')).length;

afterAll(async () => {
  await mcporter.handleDaemonCli(['stop'], { configPath: join(dir, 'none.json') }).catch(() => {});
  rmSync(dir, { recursive: true, force: true });
});

describe('MCPorter (src/upstream/mcporter.ts)', () => {
  test('exports the public functions tp uses', () => {
    for (const name of ['loadServerDefinitions', 'createRuntime', 'createGeneratedKeepAliveRuntime', 'handleDaemonCli']) {
      expect(typeof (mcporter as Record<string, unknown>)[name]).toBe('function');
    }
  });

  test('loads a server from the documented JSON config with an object lifecycle', async () => {
    const [def] = await mcporter.loadServerDefinitions({ configPath: serverFile(0) });
    expect(def?.name).toBe('contract-s0');
    expect(def?.lifecycle).toMatchObject({ mode: 'keep-alive' });
  });

  test('keep-alive calls reuse one process across sessions (the warm path)', async () => {
    for (let i = 0; i < 3; i++) {
      const s = await adapter.openSession(serverFile(0), 'contract-s0');
      await s.callTool('order-count', {}, 30_000);
      await s.close();
    }
    expect(toolboxProcesses()).toBe(1);
  });

  test('a different TOOLPORT_SLOT value gets its own process (the parallel pool)', async () => {
    const s = await adapter.openSession(serverFile(1), 'contract-s1');
    await s.callTool('order-count', {}, 30_000);
    await s.close();
    expect(toolboxProcesses()).toBe(2);
  });
});

describe('MCP Toolbox (src/upstream/toolbox.ts)', () => {
  test('accepts the command-line flags tp passes', () => {
    const help = execFileSync(bin.path, ['--help'], { encoding: 'utf8' });
    for (const flag of ['--stdio', '--disable-reload', '--log-level', '--config', '--configs', '--config-folder', '--prebuilt']) {
      expect(help).toContain(flag);
    }
  });

  test('tools/list gives JSON Schema with properties, required and defaults', async () => {
    const s = await adapter.openSession(serverFile(0), 'contract-s0');
    const tools = await s.listTools();
    await s.close();
    const search = tools.find((t) => t.name === 'search-orders');
    expect(search?.inputSchema).toMatchObject({
      type: 'object',
      properties: { customer_id: { type: 'integer' }, limit: { type: 'integer', default: 20 } },
      required: ['customer_id'],
    });
  });

  test('SQL results can be recovered as rows by normalizeResult', async () => {
    const s = await adapter.openSession(serverFile(0), 'contract-s0');
    const raw = await s.callTool('search-orders', { customer_id: 42 }, 30_000);
    await s.close();
    const result = toolbox.normalizeResult(raw);
    expect(result.isError).toBe(false);
    expect(result.items).toEqual([
      { id: 2, customer_id: 42, total: 7.25, created_at: '2026-12-05' },
      { id: 1, customer_id: 42, total: 19.5, created_at: '2026-12-01' },
    ]);
  });

  test('a SQL error is a tool error (isError), which tp maps to exit code 1', async () => {
    const path = adapter.writeServerConfig(join(dir, 'prebuilt.json'), 'contract-prebuilt', {
      command: bin.path,
      args: toolbox.stdioArgs({ files: [], prebuilt: ['sqlite'] }),
      env: { SQLITE_DATABASE: join(root, 'examples', 'sqlite', 'shop.db') },
      lifecycle: 'ephemeral',
    });
    const s = await adapter.openSession(path, 'contract-prebuilt');
    const raw = await s.callTool('execute_sql', { sql: 'SELECT * FROM missing_table' }, 30_000);
    await s.close();
    const result = toolbox.normalizeResult(raw);
    expect(result.isError).toBe(true);
    expect(String(result.items[0])).toContain('no such table');
  });
});

describe('MCP Toolbox HTTP server, used by the direct engine (src/upstream/toolbox.ts, src/upstream/toolbox-http.ts)', () => {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const url = new URL(`http://127.0.0.1:${port}/mcp`);
  let server: ReturnType<typeof Bun.spawn> | undefined;
  afterAll(() => server?.kill());

  test('accepts the command-line flags tp passes', () => {
    const help = execFileSync(bin.path, ['--help'], { encoding: 'utf8' });
    for (const flag of ['--address', '--port', '--allowed-hosts', '--allowed-origins']) expect(help).toContain(flag);
  });

  test(`answers stateless JSON-RPC POSTs at MCP protocol ${http.MCP_PROTOCOL_VERSION}`, async () => {
    server = Bun.spawn([bin.path, ...toolbox.httpArgs({ files: [config], prebuilt: [] }, port)], {
      cwd: join(root, 'examples', 'sqlite'),
      stdout: 'ignore',
      stderr: 'ignore',
    });
    let tools: Awaited<ReturnType<typeof http.listTools>> = [];
    for (let i = 0; i < 200 && !tools.length; i++) {
      tools = await http.listTools(url, 2000).catch(() => Bun.sleep(25).then(() => []));
    }
    expect(tools.map((t) => t.name)).toContain('search-orders');
    const raw = await http.rpc(url, 'tools/call', { name: 'search-orders', arguments: { customer_id: 42 } }, 10_000);
    expect(toolbox.normalizeResult(raw).items).toHaveLength(2);
  });

  test('rejects requests whose Host header is not the loopback address (--allowed-hosts)', async () => {
    const post = (host: string) =>
      fetch(url, {
        method: 'POST',
        headers: { Host: host, 'Content-Type': 'application/json', Accept: 'application/json', 'MCP-Protocol-Version': http.MCP_PROTOCOL_VERSION },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
    expect((await post(url.host)).status).toBe(200);
    const rejected = await post('evil.example');
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(await rejected.text()).toContain('Invalid Host header');
  });
});
