import { describe, expect, test } from 'bun:test';
import { UsageError } from '../src/errors';
import { parseToolArgs, toolHelp } from '../src/schema';
import { groupTools, normalizeResult, referencedEnv, stdioArgs } from '../src/upstream/toolbox';

const tool = {
  name: 'search-orders',
  description: 'Find orders.',
  inputSchema: {
    type: 'object',
    properties: {
      customer_id: { type: 'integer', description: 'Customer.' },
      limit: { type: 'integer', default: 20 },
      status: { type: 'string', enum: ['open', 'closed'] },
      ids: { type: 'array', items: { type: 'integer' } },
      active: { type: 'boolean' },
      price: { type: 'number' },
    },
    required: ['customer_id', 'limit'],
  },
};

describe('parseToolArgs', () => {
  test('maps kebab, snake and = spellings and coerces types', () => {
    expect(parseToolArgs(tool, ['--customer-id', '42', '--price=1.5', '--active'], {})).toEqual({
      customer_id: 42,
      price: 1.5,
      active: true,
    });
    expect(parseToolArgs(tool, ['--customer_id', '7', '--active', 'false'], {})).toEqual({ customer_id: 7, active: false });
  });

  test('repeated array flags append; a JSON array replaces', () => {
    expect(parseToolArgs(tool, ['--customer-id', '1', '--ids', '1', '--ids', '2'], {}).ids).toEqual([1, 2]);
    expect(parseToolArgs(tool, ['--customer-id', '1', '--ids', '[3,4]'], {}).ids).toEqual([3, 4]);
  });

  test('required parameters with a default may be omitted', () => {
    expect(() => parseToolArgs(tool, ['--customer-id', '1'], {})).not.toThrow();
  });

  test('base arguments (from --json or stdin) are merged under flags', () => {
    expect(parseToolArgs(tool, ['--limit', '5'], { customer_id: 9, limit: 1 })).toEqual({ customer_id: 9, limit: 5 });
  });

  test.each([
    [['--limit', '5'], /needs --customer-id/],
    [['--customer-id', 'abc'], /expects an integer/],
    [['--customer-id', '1', '--status', 'x'], /one of open, closed/],
    [['--customer-id', '1', '--nope', '1'], /Unknown flag --nope/],
    [['--customer-id'], /needs a value/],
    [['42'], /Unexpected argument/],
  ])('rejects %p', (argv, message) => {
    expect(() => parseToolArgs(tool, argv as string[], {})).toThrow(UsageError);
    expect(() => parseToolArgs(tool, argv as string[], {})).toThrow(message);
  });
});

test('toolHelp lists flags, requirements and defaults', () => {
  const help = toolHelp(tool, 'tp');
  expect(help).toContain('Usage: tp search-orders --customer-id <integer>');
  expect(help).toContain('--limit <integer>');
  expect(help).toContain('default: 20');
  expect(help).toContain('(required)');
});

describe('normalizeResult', () => {
  test('parses one text item per row', () => {
    const raw = { content: [{ type: 'text', text: '{"a":1}' }, { type: 'text', text: '{"a":2}' }] };
    expect(normalizeResult(raw).items).toEqual([{ a: 1 }, { a: 2 }]);
  });
  test('prefers structuredContent when present', () => {
    expect(normalizeResult({ content: [], structuredContent: { rows: 1 } }).items).toEqual([{ rows: 1 }]);
  });
  test('keeps non-JSON text and error text as strings', () => {
    expect(normalizeResult({ content: [{ type: 'text', text: 'hello' }] }).items).toEqual(['hello']);
    const err = normalizeResult({ isError: true, content: [{ type: 'text', text: '{"x":1}' }] });
    expect(err.isError).toBe(true);
    expect(err.items).toEqual(['{"x":1}']);
  });
  test('drops a null row', () => {
    expect(normalizeResult({ content: [{ type: 'text', text: 'null' }] }).items).toEqual([]);
  });
});

test('referencedEnv finds variables and defaults', () => {
  expect(referencedEnv('host: ${PGHOST:localhost}\npassword: ${PGPASSWORD}')).toEqual([
    { name: 'PGHOST', hasDefault: true },
    { name: 'PGPASSWORD', hasDefault: false },
  ]);
});

test('groupTools reads flat groups, flat toolsets and legacy toolsets maps', () => {
  const flat = 'kind: group\nname: g\ntools: [a, b]\n---\nkind: toolset\nname: t\ntools: [c]\n';
  expect(groupTools([flat], 'g')).toEqual(['a', 'b']);
  expect(groupTools([flat], 't')).toEqual(['c']);
  expect(groupTools(['toolsets:\n  legacy: [x]\n'], 'legacy')).toEqual(['x']);
  expect(groupTools([flat], 'missing')).toBeUndefined();
});

test('stdioArgs picks the right Toolbox config flag', () => {
  expect(stdioArgs({ files: ['/a.yaml'], prebuilt: [] }).slice(0, 2)).toEqual(['--config', '/a.yaml']);
  expect(stdioArgs({ files: ['/a.yaml', '/b.yaml'], prebuilt: [] }).slice(0, 2)).toEqual(['--configs', '/a.yaml,/b.yaml']);
  expect(stdioArgs({ files: [], folder: '/d', prebuilt: ['postgres'] }).slice(0, 4)).toEqual([
    '--config-folder',
    '/d',
    '--prebuilt',
    'postgres',
  ]);
});
