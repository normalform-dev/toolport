// Toolbox's stdio server handles one call at a time, so parallel agent calls
// to one warm Toolbox would queue. tp keeps up to TP_SLOTS warm
// processes per config (they differ only in TOOLPORT_SLOT) and gives each call
// a free one, using a lock file per slot. Slot 0 serves sequential use, so the
// extra processes only start when calls actually overlap, and MCPorter stops
// them after they sit idle.
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './target';

export const DEFAULT_SLOTS = Number(process.env.TP_SLOTS ?? 4);

export interface Lease {
  slot: number;
  release(): void;
  /**
   * Keeps the slot unavailable for `ms`. Used after a timeout: Toolbox's stdio
   * loop is still running the abandoned call, so the next caller should use
   * another process instead of queueing behind it.
   */
  cooldown(ms: number): void;
}

export async function acquireSlot(id: string, slots: number, timeoutMs: number): Promise<Lease> {
  const dir = join(stateDir, 'locks', id);
  mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (let slot = 0; slot < Math.max(1, slots); slot++) {
      const path = join(dir, String(slot));
      if (tryLock(path)) {
        let released = false;
        const release = () => {
          if (released) return;
          released = true;
          try {
            unlinkSync(path);
          } catch {}
        };
        process.once('exit', release);
        const cooldown = (ms: number) => {
          if (released) return;
          released = true;
          try {
            writeFileSync(path, `cooldown:${Date.now() + ms}`);
          } catch {}
        };
        return { slot, release, cooldown };
      }
    }
    if (Date.now() > deadline) throw new Error('timed out waiting for a free Toolbox process');
    await Bun.sleep(3);
  }
}

function tryLock(path: string): boolean {
  try {
    const fd = openSync(path, 'wx');
    writeSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  // A lock whose owner has exited (crash, kill -9), or whose cooldown has
  // passed, is stale.
  try {
    const content = readFileSync(path, 'utf8');
    if (content.startsWith('cooldown:')) {
      if (Date.now() < Number(content.slice(9))) return false;
      unlinkSync(path);
      return tryLock(path);
    }
    const pid = Number(content);
    if (pid && !alive(pid)) {
      unlinkSync(path);
      return tryLock(path);
    }
  } catch {}
  return false;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
