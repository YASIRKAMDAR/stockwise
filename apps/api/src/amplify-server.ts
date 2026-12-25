/**
 * AWS Amplify entry. Amplify's Node.js adapter loads this file and expects an HTTP server listening on HOST/PORT
 * straight away, so the socket opens first and requests wait for start-up (database sign-in, schema, Fastify).
 *
 * The database is Amplify's own PostgreSQL: there is no connection string. AWS hands out a short-lived password
 * for each new connection, which @aws-amplifygen3/db-js fetches with the app's AWS role.
 * With DATABASE_URL set instead (any other PostgreSQL), that is used and Amplify's database is ignored.
 */
import { createServer } from 'node:http';
import { createDatabaseConnector } from '@aws-amplifygen3/db-js';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { seedDemo } from './db/demo.ts';
import { createOrg, createUser } from './db/fixtures.ts';
import { migrate, type MigrationFile } from './db/migrate.ts';
import { createPool, createPoolFrom, type Db } from './db/pool.ts';

/** The .sql files, put into the bundle by scripts/build-amplify.mjs. */
declare const __MIGRATIONS__: MigrationFile[];

const env = process.env;
const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg, ...extra }));

async function init() {
  // Amplify's proxies add three hops after the client's address (adapter README), so trust exactly four.
  const cfg = loadConfig({ DATABASE_URL: env.DATABASE_URL || 'amplify', TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS || '4', SERVE_WEB_DIR: '', NODE_ENV: 'production' });
  let db: Db;
  if (env.DATABASE_URL) {
    if (env.MIGRATE_ON_START !== 'false') await migrate(env.DATABASE_URL, (m) => log(m), __MIGRATIONS__);
    db = createPool(env.DATABASE_URL, 3);
  } else {
    const pg = await createDatabaseConnector().pgConfig();
    if (env.MIGRATE_ON_START !== 'false') {
      const { max, idleTimeoutMillis, ...client } = pg;
      await migrate(client, (m) => log(m), __MIGRATIONS__);
    }
    // Each warm instance keeps its own few connections.
    db = createPoolFrom({ ...pg, max: 3 });
    // Amplify can publish tables over its data API once access is granted. Stockwise never grants any, and
    // row-level security with no policies keeps every table closed to that API even if a grant is added by mistake.
    // The app itself connects as the table owner, which row-level security does not restrict.
    await db.query(`DO $$ DECLARE t record; BEGIN
      FOR t IN SELECT c.oid::regclass AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity LOOP
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t.name);
      END LOOP; END $$`).catch((e) => log('could not enable row-level security', { error: String(e) }));
  }
  // First start of a real deployment: there is no command line on Amplify to run the bootstrap script, so the
  // organisation and its one owner are created from two settings when the database has no organisation yet.
  // Remove BOOTSTRAP_OWNER_PASSWORD afterwards; it is ignored once an organisation exists.
  if (env.BOOTSTRAP_OWNER_PASSWORD && env.BOOTSTRAP_ORG) {
    const c = await db.connect();
    try {
      await c.query('SELECT pg_advisory_lock(727002)');
      if ((await c.query('SELECT count(*)::int n FROM organizations')).rows[0].n === 0) {
        if (env.BOOTSTRAP_OWNER_PASSWORD.length < 12) throw new Error('BOOTSTRAP_OWNER_PASSWORD must be at least 12 characters');
        const orgId = await createOrg(db, env.BOOTSTRAP_ORG);
        await createUser(db, orgId, { code: 'OWNER', name: 'Owner', password: env.BOOTSTRAP_OWNER_PASSWORD, owner: true });
        log('created the organisation and its owner (code OWNER)');
      }
    } finally { await c.query('SELECT pg_advisory_unlock(727002)').catch(() => {}); c.release(); }
  }
  // Opt-in DEMO data for trying the deployment out: SEED_DEMO_ON_EMPTY=true and no organisation exists yet.
  if (env.SEED_DEMO_ON_EMPTY === 'true') {
    const c = await db.connect();
    try {
      await c.query('SELECT pg_advisory_lock(727002)');
      if ((await c.query('SELECT count(*)::int n FROM organizations')).rows[0].n === 0) { await seedDemo(db); log('DEMO data seeded (SEED_DEMO_ON_EMPTY=true)'); }
    } finally { await c.query('SELECT pg_advisory_unlock(727002)').catch(() => {}); c.release(); }
  }
  const app = await buildApp({ db, cfg });
  await app.ready();
  log('stockwise api ready on amplify', { voiceProvider: cfg.VOICE_PROVIDER, database: env.DATABASE_URL ? 'DATABASE_URL' : 'amplify' });
  return app;
}

let ready: ReturnType<typeof init> | null = null;
const start = () => (ready ??= init().catch((e) => { ready = null; throw e; }));

const server = createServer(async (req, res) => {
  try {
    (await start()).server.emit('request', req, res);
  } catch (e) {
    console.error('startup failed', e);
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { code: 'TEMPORARY_UNAVAILABLE', message: 'Service is starting or misconfigured' } }));
  }
});
server.listen(Number(env.PORT ?? 3000), env.HOST ?? '127.0.0.1');
start().catch(() => {});   // begin warming up before the first request arrives
process.on('SIGTERM', () => server.close());
