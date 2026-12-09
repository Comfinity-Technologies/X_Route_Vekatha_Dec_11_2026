import fs from 'node:fs';
import path from 'node:path';

/**
 * A localStorage-style { getItem, setItem } kept in one JSON file, so road shapes,
 * real signals and place lookups survive server restarts. Writes are batched: lookups
 * often land several at once, and a long highway's road shape is a few hundred KB.
 */
export function createFileStore(file) {
  let entries = {};
  if (fs.existsSync(file)) {
    try {
      entries = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      console.warn(`Could not read ${file}; starting with an empty lookup cache.`, err.message);
    }
  }

  let saveTimer = null;
  function save() {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // Write then rename, so a crash mid-write never leaves a half-written cache
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(entries));
      fs.renameSync(`${file}.tmp`, file);
    } catch (err) {
      console.warn(`Could not save lookup cache to ${file}:`, err.message);
    }
  }

  return {
    getItem(key) {
      return Object.hasOwn(entries, key) ? entries[key] : null;
    },
    setItem(key, value) {
      entries[key] = String(value);
      if (!saveTimer) {
        saveTimer = setTimeout(save, 1000);
        saveTimer.unref?.();
      }
    },
    /** Writes now (a script about to exit can't wait for the batched save). */
    flush() {
      if (saveTimer) clearTimeout(saveTimer);
      save();
    },
  };
}
