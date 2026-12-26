// npm run preview:local
// Runs the whole app on this computer: local database, sign-in, storage and server
// functions with the real rules, and made-up patients. Needs Java 21 or newer.
import { spawn, spawnSync } from 'child_process';
import { existsSync, symlinkSync } from 'fs';
import { fileURLToPath } from 'url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const inside = process.argv[2] === 'inside';
const opts = { cwd: root, stdio: 'inherit' };

if (!inside) {
  const link = `${root}scripts/preview/functions/node_modules`;
  if (!existsSync(link)) symlinkSync('../../../functions/node_modules', link);
  const child = spawn('npx', ['firebase', 'emulators:exec', '--config', 'firebase.preview.json',
    '--project', 'demo-motus', '--only', 'auth,firestore,storage,functions',
    'node scripts/preview/run.mjs inside'], opts);
  child.on('exit', code => process.exit(code ?? 1));
} else {
  if (spawnSync('node', ['scripts/preview/seed.mjs'], opts).status !== 0) process.exit(1);
  console.log('\n  Open http://localhost:5173/preview\n  Press Control and C here to stop.\n');
  const vite = spawn('node', ['node_modules/vite/bin/vite.js', '--config', 'scripts/preview/vite.config.mjs', '--mode', 'audit'],
    { ...opts, env: { ...process.env, VITE_FIREBASE_STORAGE_BUCKET: 'demo-motus.appspot.com' } });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => vite.kill());
  vite.on('exit', code => process.exit(code ?? 1));
}
