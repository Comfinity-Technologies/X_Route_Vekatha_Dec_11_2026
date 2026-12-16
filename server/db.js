import pg from 'pg';

/**
 * Postgres storage (Supabase) for what must outlive a restart: driver accounts (sign-up),
 * who is signed in on which car (login), and the road/signal/place lookup cache.
 *
 * Everything is loaded into memory at startup so request handlers stay synchronous;
 * writes go back to Postgres in the background. Without DATABASE_URL the server keeps
 * using the JSON files in server/data/.
 */
export async function openDatabase(connectionString) {
  const pool = new pg.Pool({
    connectionString,
    // Supabase requires TLS; its pooler certificate isn't in Node's default CA list
    ssl: { rejectUnauthorized: false },
    max: 5,
  });
  pool.on('error', (err) => console.warn('Database connection error:', err.message));

  await pool.query(`
    CREATE TABLE IF NOT EXISTS drivers (
      licence_key text PRIMARY KEY,
      id          text NOT NULL,
      name        text NOT NULL,
      phone       text,
      email       text,
      account     jsonb NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      car_id      text PRIMARY KEY,
      licence_no  text NOT NULL,
      session     jsonb NOT NULL,
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS lookup_cache (
      key         text PRIMARY KEY,
      value       text NOT NULL,
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
  `);

  function report(what) {
    return (err) => console.warn(`Could not save ${what} to the database:`, err.message);
  }

  return {
    async loadDrivers() {
      const { rows } = await pool.query('SELECT account FROM drivers ORDER BY created_at');
      return rows.map((r) => r.account);
    },

    /** Inserts or updates one account (sign-up, photo change). */
    saveDriver(licenceKey, account) {
      return pool
        .query(
          `INSERT INTO drivers (licence_key, id, name, phone, email, account, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()))
           ON CONFLICT (licence_key) DO UPDATE SET
             id = EXCLUDED.id, name = EXCLUDED.name, phone = EXCLUDED.phone,
             email = EXCLUDED.email, account = EXCLUDED.account, updated_at = now()`,
          [licenceKey, account.id, account.name, account.phone || null, account.email || null, account, account.createdAt || null]
        )
        .catch(report(`driver ${account.licenceNo}`));
    },

    async loadSessions() {
      const { rows } = await pool.query('SELECT car_id, session FROM sessions');
      return Object.fromEntries(rows.map((r) => [r.car_id, r.session]));
    },

    /** Stores a car's signed-in driver, or forgets it when session is null (logout, reset). */
    saveSession(carId, session) {
      const query = session
        ? pool.query(
            `INSERT INTO sessions (car_id, licence_no, session) VALUES ($1, $2, $3)
             ON CONFLICT (car_id) DO UPDATE SET
               licence_no = EXCLUDED.licence_no, session = EXCLUDED.session, updated_at = now()`,
            [carId, session.licenceNo, session]
          )
        : pool.query('DELETE FROM sessions WHERE car_id = $1', [carId]);
      return query.catch(report(`the session for car ${carId}`));
    },

    /** A { getItem, setItem, flush } lookup store, like server/fileStore.js but in Postgres. */
    async openLookupStore() {
      const { rows } = await pool.query('SELECT key, value FROM lookup_cache');
      const entries = new Map(rows.map((r) => [r.key, r.value]));
      // Lookups often land several at once: batch them into one write a second later
      const dirty = new Set();
      let saveTimer = null;
      async function save() {
        saveTimer = null;
        const keys = [...dirty];
        dirty.clear();
        // A long highway's road shape is a few hundred KB: keep each write a sane size
        for (let i = 0; i < keys.length; i += 200) {
          const chunk = keys.slice(i, i + 200);
          await pool
            .query(
              `INSERT INTO lookup_cache (key, value)
               SELECT * FROM unnest($1::text[], $2::text[])
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
              [chunk, chunk.map((k) => entries.get(k))]
            )
            .catch(report('the lookup cache'));
        }
      }
      return {
        getItem(key) {
          return entries.has(key) ? entries.get(key) : null;
        },
        setItem(key, value) {
          entries.set(key, String(value));
          dirty.add(key);
          if (!saveTimer) {
            saveTimer = setTimeout(save, 1000);
            saveTimer.unref?.();
          }
        },
        /** Writes now (a script about to exit can't wait for the batched save). */
        flush() {
          if (saveTimer) clearTimeout(saveTimer);
          return save();
        },
      };
    },

    close() {
      return pool.end();
    },
  };
}
