import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (fs.existsSync('.env')) process.loadEnvFile('.env');

const { default: express } = await import('express');
const { api, oauth } = await import('./src/routes.js');
const { startWorker } = await import('./src/worker.js');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4747);
const HOST = process.env.HOST || '127.0.0.1';
const PASSWORD = process.env.PASSWORD || '';

if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !PASSWORD) {
  console.error('\nRefusing to start: HOST is open to the network but no PASSWORD is set.\nSet PASSWORD in .env so nobody else can use your inboxes.\n');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: false }));

// Optional password, for running on a server.
if (PASSWORD) {
  const token = crypto.createHmac('sha256', PASSWORD).update('coldmail').digest('hex');
  const authed = (req) => (req.headers.cookie || '').split(/;\s*/).includes(`cm=${token}`);
  app.post('/login', (req, res) => {
    const ok = req.body.password && crypto.timingSafeEqual(
      crypto.createHash('sha256').update(String(req.body.password)).digest(),
      crypto.createHash('sha256').update(PASSWORD).digest());
    if (!ok) return res.redirect('/login?wrong=1');
    const secure = (process.env.BASE_URL || '').startsWith('https') ? '; Secure' : '';
    res.setHeader('Set-Cookie', `cm=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${secure}`);
    res.redirect('/');
  });
  app.get('/login', (req, res) => res.sendFile(path.join(ROOT, 'public', 'login.html')));
  app.use((req, res, next) => {
    if (authed(req) || req.path.startsWith('/fonts/') || req.path === '/app.css') return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Please log in again.' });
    res.redirect('/login');
  });
}

app.use('/api', api);
app.use('/oauth', oauth);
app.use('/fonts', express.static(path.join(ROOT, 'node_modules/@fontsource-variable/bricolage-grotesque/files'), { maxAge: '30d' }));
app.use(express.static(path.join(ROOT, 'public')));

app.listen(PORT, HOST, () => {
  const url = process.env.BASE_URL || `http://localhost:${PORT}`;
  console.log(`\n  Coldmail is running at ${url}\n  Leave this window open while you send. Close it to stop.\n`);
  startWorker();
  if (process.env.OPEN_BROWSER !== '0' && HOST === '127.0.0.1') {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => {});
  }
});
