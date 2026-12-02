import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Log, LogLevel, Logger, Notify } from '@lengmoxxl/sdk/channel';
import { notifyLife } from '@lengmoxxl/sdk/bridge';

/** One run's log writing and notifications: every plugin's lines land in `logs/<id>.log` (a named stream in
 * `logs/<id>.<name>.log`), and a notification is a line there plus a card in the window. */
export function logsOf(storage: string, send: (topic: string, data: unknown) => void) {
  const directory = join(storage, 'logs');
  mkdirSync(directory, { recursive: true });
  const write = (id: string, name: string | undefined, level: LogLevel, message: string) => {
    if (name !== undefined && !/^[\w-]+$/.test(name)) throw new Error(`Invalid log name: ${name}`);
    appendFileSync(join(directory, name ? `${id}.${name}.log` : `${id}.log`), `${new Date().toISOString()} [${level}] ${message}\n`);
  };
  const logger = (id: string, name?: string): Logger => ({
    info: (message) => write(id, name, 'info', message),
    warn: (message) => write(id, name, 'warn', message),
    error: (message) => write(id, name, 'error', message),
  });
  // A repeat of the same news while its card is still up is dropped, so a retry loop, an autosave or a per-keystroke
  // request that keeps hitting one failure reports it once rather than once per attempt; after the card leaves, the
  // same failure may be reported again (a manual retry deserves its answer).
  const last = new Map<string, number>();
  const notify = (id: string, level: LogLevel, message: string) => {
    const key = `${id}|${level}|${message}`;
    const now = Date.now();
    if (now - (last.get(key) ?? 0) < notifyLife) return;
    if (last.size > 256) for (const [seen, at] of last) if (now - at >= notifyLife) last.delete(seen);
    last.set(key, now);
    write(id, undefined, level, message);
    send('core:notify', { plugin: id, level, message });
  };
  return {
    write,
    log: (id: string): Log => ({ ...logger(id), file: (name) => logger(id, name) }),
    notify,
    notifyFor: (id: string): Notify => ({
      info: (message) => notify(id, 'info', message),
      warn: (message) => notify(id, 'warn', message),
      error: (message) => notify(id, 'error', message),
    }),
  };
}
