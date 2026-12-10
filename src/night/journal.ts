import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { NightEvent } from '../decide/event.schema.js';

/** One line per state change, in processing order: an accepted event, or a gap given up below `giveUpTo`. */
export type Entry = { event: NightEvent } | { giveUpTo: number };

/**
 * Append-only input log per night, so a restarted process replays every open night to the same state.
 * Disabled when `dir` is unset (tests, local runs).
 */
export class Journal {
  constructor(private readonly dir: string | undefined) {
    if (dir) mkdirSync(dir, { recursive: true });
  }

  // Synchronous on purpose: the line is on disk before the answer goes out, and no await splits an event's processing.
  append(sessionId: string, entry: Entry): void {
    if (this.dir) appendFileSync(this.file(sessionId), JSON.stringify(entry) + '\n');
  }

  remove(sessionId: string): void {
    if (this.dir) rmSync(this.file(sessionId), { force: true });
  }

  *load(): Generator<[string, Entry[]]> {
    if (!this.dir) return;
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const lines = readFileSync(join(this.dir, name), 'utf8').split('\n');
      // A crash mid-write can leave a torn last line; everything before it is whole.
      const entries = lines.flatMap((line) => {
        try {
          return line ? [JSON.parse(line) as Entry] : [];
        } catch {
          return [];
        }
      });
      yield [decodeURIComponent(name.slice(0, -'.jsonl'.length)), entries];
    }
  }

  private file(sessionId: string): string {
    return join(this.dir!, encodeURIComponent(sessionId) + '.jsonl'); // session_id is client input: never a path
  }
}
