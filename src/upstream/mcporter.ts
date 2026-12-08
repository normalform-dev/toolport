// The only file in tp that imports MCPorter. It uses three public exports
// (loadServerDefinitions, createRuntime, createGeneratedKeepAliveRuntime) and
// MCPorter's documented JSON config format, so an MCPorter upgrade can only
// break tp here. tests/contract.test.ts checks these assumptions.
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createGeneratedKeepAliveRuntime, createRuntime, loadServerDefinitions, type Runtime } from 'mcporter';

/** A server entry in MCPorter's documented config format (mcporter.schema.json). */
export interface RawServerEntry {
  description?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  baseUrl?: string;
  lifecycle?: 'ephemeral' | { mode: 'keep-alive'; idleTimeoutMs?: number };
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface Session {
  listTools(): Promise<ToolInfo[]>;
  callTool(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  close(): Promise<void>;
}

/**
 * Writes the MCPorter config for one server once (the path is content
 * addressed, so an existing file is already correct) and returns its path.
 */
export function writeServerConfig(path: string, name: string, entry: RawServerEntry): string {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ mcpServers: { [name]: entry }, imports: [] }, null, 2));
    // rename is atomic, so concurrent tp processes never read a half-written file
    renameSync(tmp, path);
  }
  return path;
}

/**
 * Opens a session on the named server. Keep-alive servers are routed through
 * MCPorter's per-user daemon, which keeps the Toolbox process (and its
 * database connections) running between tp invocations.
 */
export async function openSession(configPath: string, name: string): Promise<Session> {
  const definitions = await loadServerDefinitions({ configPath });
  const definition = definitions.find((d) => d.name === name);
  if (!definition) throw new Error(`MCPorter did not load server ${name} from ${configPath}`);
  const base: Runtime = await createRuntime({ servers: [definition] });
  const { runtime, close } = await createGeneratedKeepAliveRuntime(base, definition);
  return {
    async listTools() {
      const tools = await runtime.listTools(name, { includeSchema: true, disableOAuth: true });
      return tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
    },
    callTool(tool, args, timeoutMs) {
      return runtime.callTool(name, tool, { args, timeoutMs, disableOAuth: true });
    },
    close: () => close(),
  };
}

/** MCPorter's version, as it reports itself in its MCP client identity. */
export async function mcporterVersion(): Promise<string> {
  const runtime = await createRuntime({ servers: [] });
  const version = runtime.getClientInfo?.().version ?? 'unknown';
  await runtime.close();
  return version;
}

export { handleDaemonCli } from 'mcporter';
