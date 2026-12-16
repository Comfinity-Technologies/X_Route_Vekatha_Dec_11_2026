// npm run preload-signals: look up and save the real traffic signals of the main routes
// before a demo or launch, so no driver waits on the public map servers. Safe to run again:
// saved routes are skipped and only missing stretches are retried. Can take a while
// (long highways need many lookups). Run it while the server is stopped: a running
// server keeps its own copy of the cache file and would write over these results.
// (The server also preloads these routes by itself each time it starts.)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { useLookupStore } from '../shared/lookupCache.js';
import { openDatabase } from './db.js';
import { createFileStore } from './fileStore.js';
import { MAIN_ROUTES, preloadMainRoutes } from './mainRoutes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.resolve(__dirname, '../.env'));
} catch {
  // no .env: use the cache file
}
const db = process.env.DATABASE_URL ? await openDatabase(process.env.DATABASE_URL) : null;
const cacheFile = process.env.LOOKUP_CACHE_FILE || path.resolve(__dirname, 'data/lookup-cache.json');
const store = db ? await db.openLookupStore() : createFileStore(cacheFile);
useLookupStore(store);

console.log(`Preloading real traffic signals for ${MAIN_ROUTES.length} main routes into ${db ? 'Postgres' : cacheFile}`);
const results = await preloadMainRoutes({
  log: (r) =>
    console.log(
      r.signals == null
        ? `  ${r.route}: not available right now${r.error ? ` (${r.error})` : ''} — run again later`
        : `  ${r.route}: ${r.signals} signals${r.missingStretches ? `, ${r.missingStretches} stretch(es) still missing — run again later` : ''} (${r.seconds}s)`
    ),
});
await store.flush();
await db?.close();
const complete = results.filter((r) => r.signals != null && !r.missingStretches).length;
console.log(`Done: ${complete}/${results.length} routes complete.`);
