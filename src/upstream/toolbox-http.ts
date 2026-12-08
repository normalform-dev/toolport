// The direct engine's client: plain MCP JSON-RPC over HTTP to Toolbox, one
// stateless POST per request. It uses only the MCP Streamable HTTP transport
// (a public, versioned spec), so a Toolbox upgrade can only break it by
// dropping MCP_PROTOCOL_VERSION; tests/contract.test.ts checks that.
//
// Plain-HTTP requests use a raw TCP socket rather than fetch: in a compiled
// Bun binary, fetch's first use costs tens of milliseconds, which is most of
// what the direct engine exists to save. HTTPS URLs (a remote --url) use fetch.
import type { ToolInfo } from './mcporter';

export const MCP_PROTOCOL_VERSION = '2025-06-18';

export class HttpConnectionError extends Error {}
/** Nothing accepted the connection, so the request was never sent and is safe to retry. */
export class HttpConnectRefused extends HttpConnectionError {}

interface JsonRpcResponse {
  result?: unknown;
  error?: { code: number; message: string };
}

let nextId = 1;

/** Sends one JSON-RPC request and returns its result, or throws its error. */
export async function rpc(url: URL, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
  const body = JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params });
  const text = url.protocol === 'https:' ? await viaFetch(url, body, timeoutMs) : await viaSocket(url, body, timeoutMs);
  let response: JsonRpcResponse;
  try {
    response = JSON.parse(text) as JsonRpcResponse;
  } catch {
    throw new Error(`Toolbox sent a response that is not JSON: ${text.slice(0, 200)}`);
  }
  if (response.error) throw new Error(`Toolbox error ${response.error.code}: ${response.error.message}`);
  return response.result;
}

export async function listTools(url: URL, timeoutMs: number): Promise<ToolInfo[]> {
  const tools: ToolInfo[] = [];
  let cursor: string | undefined;
  do {
    const page = (await rpc(url, 'tools/list', cursor ? { cursor } : {}, timeoutMs)) as {
      tools: ToolInfo[];
      nextCursor?: string;
    };
    for (const t of page.tools) tools.push({ name: t.name, description: t.description, inputSchema: t.inputSchema });
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function headers(url: URL, length: number) {
  return {
    Host: url.host,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    'Content-Length': String(length),
  };
}

async function viaFetch(url: URL, body: string, timeoutMs: number): Promise<string> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: headers(url, Buffer.byteLength(body)),
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (!res.ok && !text.startsWith('{')) throw new Error(`Toolbox answered HTTP ${res.status}: ${text.slice(0, 200)}`);
    return text;
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new Error('Operation timed out; outcome unknown.');
    throw e;
  }
}

/** A minimal HTTP/1.1 client: one request per connection, Content-Length or chunked responses. */
function viaSocket(url: URL, body: string, timeoutMs: number): Promise<string> {
  const head = Object.entries({ ...headers(url, Buffer.byteLength(body)), Connection: 'close' })
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('');
  const request = `POST ${url.pathname}${url.search} HTTP/1.1\r\n${head}\r\n${body}`;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error('Operation timed out; outcome unknown.')));
      socket.then((s) => s?.end());
    }, timeoutMs);
    const socket = Bun.connect({
      hostname: url.hostname,
      port: Number(url.port || 80),
      socket: {
        open(s) {
          s.write(request);
        },
        data(_s, d) {
          chunks.push(Buffer.from(d));
        },
        close() {
          finish(() => {
            try {
              resolve(parseResponse(Buffer.concat(chunks)));
            } catch (e) {
              reject(e);
            }
          });
        },
        error(_s, e) {
          finish(() => reject(new HttpConnectionError(e.message)));
        },
        connectError(_s, e) {
          finish(() => reject(new HttpConnectRefused(`Cannot connect to Toolbox at ${url.host}: ${e.message}`)));
        },
      },
    }).catch((e: Error) => {
      finish(() => reject(new HttpConnectRefused(`Cannot connect to Toolbox at ${url.host}: ${e.message}`)));
      return undefined;
    });
  });
}

function parseResponse(raw: Buffer): string {
  const split = raw.indexOf('\r\n\r\n');
  if (split === -1) throw new HttpConnectionError('Toolbox closed the connection without a response.');
  const head = raw.subarray(0, split).toString('latin1');
  let body = raw.subarray(split + 4);
  const status = Number(head.split(' ', 3)[1]);
  if (/\r\ntransfer-encoding:\s*chunked/i.test(head)) body = dechunk(body);
  const text = body.toString('utf8');
  // Toolbox reports JSON-RPC errors in a JSON body even on 4xx; anything else is an HTTP failure.
  if (status >= 400 && !text.trimStart().startsWith('{')) {
    throw new Error(`Toolbox answered HTTP ${status}: ${text.slice(0, 200).trim()}`);
  }
  return text;
}

function dechunk(body: Buffer): Buffer {
  const parts: Buffer[] = [];
  let i = 0;
  for (;;) {
    const lineEnd = body.indexOf('\r\n', i);
    const size = Number.parseInt(body.subarray(i, lineEnd).toString('latin1'), 16);
    if (!size) break;
    parts.push(body.subarray(lineEnd + 2, lineEnd + 2 + size));
    i = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}
