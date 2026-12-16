// npm run import-to-db: copies the JSON files in server/data/ (drivers, sessions, lookup
// cache) into the Postgres database named by DATABASE_URL. Safe to run again: existing
// rows are updated, nothing is deleted.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { licenceKey } from '../shared/auth.js';
import { openDatabase } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.resolve(__dirname, '../.env'));
} catch {
  // DATABASE_URL may come from the environment instead
}
if (!process.env.DATABASE_URL) {
  console.error('Set DATABASE_URL (in .env) first.');
  process.exit(1);
}

function readJson(name) {
  const file = path.resolve(__dirname, 'data', name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

const db = await openDatabase(process.env.DATABASE_URL);

const drivers = readJson('drivers.json') || [];
await Promise.all(drivers.map((account) => db.saveDriver(licenceKey(account.licenceNo), account)));

const sessions = readJson('sessions.json') || {};
await Promise.all(Object.entries(sessions).map(([carId, session]) => db.saveSession(carId, session)));

const cache = readJson('lookup-cache.json') || {};
const store = await db.openLookupStore();
for (const [key, value] of Object.entries(cache)) store.setItem(key, value);
await store.flush();

await db.close();
console.log(`Imported ${drivers.length} drivers, ${Object.keys(sessions).length} sessions and ${Object.keys(cache).length} lookup entries.`);
