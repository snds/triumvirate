// When the server first saw each item (see core drops.ts), in .data/drops.json. One queue for
// writes, so two syncs finishing together can't drop each other's changes.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { seedDrops, updateDrops, type DropLedger } from '@triumvirate/core';
import { createDigestStore } from './digests.ts';

export function createDropsStore(dataDir: string) {
  const file = join(dataDir, 'drops.json');
  let cache: DropLedger | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<DropLedger | undefined> => {
    if (cache) return cache;
    try { cache = JSON.parse(await readFile(file, 'utf8')) as DropLedger; } catch { /* not started yet */ }
    return cache;
  };
  const save = async (l: DropLedger) => {
    cache = l;
    await mkdir(dataDir, { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(l));
    await rename(`${file}.tmp`, file);
  };
  return {
    read,
    /**
     * Folds the ids from a sync in. The first call starts the ledger, backdating from the saved
     * daily digests when there are any, so it doesn't start empty or call the whole vault new.
     */
    record(ids: string[], now = new Date()): Promise<string[]> {
      const run = queue.then(async () => {
        const prev = await read();
        if (!prev) {
          const digests = createDigestStore(dataDir);
          const history = [];
          for (const d of await digests.dates()) {
            const g = await digests.get(d);
            if (g?.seen?.length) history.push({ at: g.builtAt, ids: g.seen });
          }
          await save(seedDrops(ids, now, history));
          return [];
        }
        const { ledger, added, changed } = updateDrops(prev, ids, now);
        if (changed) await save(ledger);
        return added;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
