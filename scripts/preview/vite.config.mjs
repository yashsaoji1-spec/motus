// Vite config for the local preview (npm run preview:local). The app code is served
// as it is, plus: storage and functions go to the local emulators, and /preview is a
// start page. Nothing here is part of the production build.
import { readFileSync } from 'fs';
import { defineConfig, mergeConfig } from 'vite';
import base from '../../vite.config.mjs';

const startPage = new URL('./start.html', import.meta.url);

function pointAtEmulators(code) {
  const swaps = [
    ['firebase.storage())', "{ firebase.storage().useEmulator('127.0.0.1', 9199); return firebase.storage(); })"],
    ['firebase.functions())', "{ firebase.functions().useEmulator('127.0.0.1', 5001); return firebase.functions(); })"],
  ];
  for (const [from, to] of swaps) {
    // Fail loudly: a silent miss would leave the preview calling Google's servers.
    if (code.split(from).length !== 2) throw new Error(`Preview: expected one "${from}" in app.js`);
    code = code.replace(from, to);
  }
  return code;
}

const preview = {
  name: 'motus-preview',
  enforce: 'pre',
  transform(code, id) {
    return /\/code\/app\.js$/.test(id.split('?')[0]) ? pointAtEmulators(code) : null;
  },
  transformIndexHtml() {
    // ?as=<email> fills in the sign-in form for the made-up accounts.
    return [{ tag: 'script', injectTo: 'body', children: `
      const as = new URLSearchParams(location.search).get('as');
      if (as) { document.getElementById('loginEmail').value = as; document.getElementById('loginPassword').value = 'Demo1234!'; }` }];
  },
  configureServer(server) {
    server.middlewares.use('/preview', (req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(readFileSync(startPage));
    });
  },
};

export default defineConfig(mergeConfig(base, {
  plugins: [preview],
  // One server, two addresses: localhost and 127.0.0.1 keep separate sign-ins, so
  // the patient and the therapist can be open side by side in one browser.
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
}));
