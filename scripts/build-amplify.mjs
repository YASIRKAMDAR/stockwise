// Bundles the API for AWS Amplify into amplify-dist/server.mjs. The Amplify Node.js adapter then packages that file
// (see "deploy" in amplify.jsonc) together with the built website in apps/web/dist.
import { build } from 'esbuild';
import { readdirSync, readFileSync, rmSync, mkdirSync } from 'node:fs';

const dir = 'apps/api/src/db/migrations';
const migrations = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((name) => ({ name, sql: readFileSync(`${dir}/${name}`, 'utf8') }));

rmSync('amplify-dist', { recursive: true, force: true });
mkdirSync('amplify-dist', { recursive: true });
await build({
  entryPoints: ['apps/api/src/amplify-server.ts'],
  bundle: true, platform: 'node', target: 'node22', format: 'esm', outfile: 'amplify-dist/server.mjs',
  external: ['@node-rs/argon2'],   // native addon: the adapter copies it from node_modules
  define: { __MIGRATIONS__: JSON.stringify(migrations) },   // the .sql files travel inside the bundle
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
console.log(`amplify-dist/server.mjs ready (${migrations.length} migrations inside)`);
