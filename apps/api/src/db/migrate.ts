import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** A migration carried inside a bundled build, where the .sql files are not on disk. */
export interface MigrationFile { name: string; sql: string }

/** `target` is a connection string, or a node-postgres config (for databases that hand out short-lived passwords). */
export async function migrate(target: string | pg.ClientConfig, log: (m: string) => void = console.log, files?: MigrationFile[]) {
  const client = new pg.Client(typeof target === 'string' ? { connectionString: target } : target);
  const list: MigrationFile[] = files ?? readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => ({ name: f, sql: readFileSync(join(dir, f), 'utf8') }));
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const m of [...list].sort((a, b) => a.name.localeCompare(b.name))) {
      if (done.has(m.name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [m.name]);
        await client.query('COMMIT');
        log(`applied ${m.name}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL required');
  migrate(url).then(() => console.log('migrations up to date'), (e) => { console.error(e); process.exit(1); });
}
