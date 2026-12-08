import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const root = resolve(import.meta.dir, '..');
export const cli = join(root, 'src', 'cli.ts');

/**
 * An isolated environment: its own tp state and its own MCPorter daemon
 * (MCPORTER_DAEMON_DIR), so tests never touch the user's warm processes.
 * The daemon socket path must stay short, hence /tmp.
 */
export function sandbox() {
  const dir = mkdtempSync('/tmp/tpt-');
  const work = join(dir, 'work');
  mkdirSync(work);
  cpSync(join(root, 'examples', 'sqlite', 'tools.yaml'), join(work, 'tools.yaml'));
  cpSync(join(root, 'examples', 'sqlite', 'shop.db'), join(work, 'shop.db'));
  const env: Record<string, string> = {
    PATH: process.env.PATH!,
    HOME: process.env.HOME!,
    TP_HOME: join(dir, 'state'),
    MCPORTER_DAEMON_DIR: join(dir, 'd'),
    // TP_ENGINE=direct bun test tests/cli.test.ts runs the CLI tests on the direct engine.
    ...(process.env.TP_ENGINE ? { TP_ENGINE: process.env.TP_ENGINE } : {}),
  };
  const run = (args: string[], opts: { cwd?: string; env?: Record<string, string>; stdin?: string } = {}) => {
    const p = Bun.spawnSync(['bun', cli, ...args], {
      cwd: opts.cwd ?? work,
      env: { ...env, ...opts.env },
      stdin: opts.stdin === undefined ? 'ignore' : new TextEncoder().encode(opts.stdin),
    });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  const cleanup = () => {
    run(['daemon', 'stop']);
    run(['stop', '--all']);
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, work, env, run, cleanup };
}
