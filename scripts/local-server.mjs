// Runs the Worker on plain Node with a local SQLite file standing in for D1. No packages needed (Node 22+).
// Useful where wrangler is not installed. Real deploys still use wrangler.
//   node scripts/build.mjs && node scripts/local-server.mjs [--fresh] [--port 8787] [--db .local/halaqah.sqlite]
// --fresh deletes the local database, applies migrations/*.sql and seed/synthetic.sql.
// Dev-only extra: POST /__dev/run-daily runs the daily cron job once (only on this server, never on Cloudflare).
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg('--port', process.env.PORT || 8787));
const DB_PATH = arg('--db', '.local/halaqah.sqlite');

if (process.argv.includes('--fresh')) rmSync(DB_PATH, { force: true });
mkdirSync(dirname(DB_PATH), { recursive: true });
const fresh = !existsSync(DB_PATH);
const sqlite = new DatabaseSync(DB_PATH);
sqlite.exec('PRAGMA foreign_keys = ON');
if (fresh) {
  for (const f of readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort()) sqlite.exec(readFileSync(join('migrations', f), 'utf8'));
  sqlite.exec(readFileSync('seed/synthetic.sql', 'utf8'));
  console.log(`New local database ${DB_PATH} with migrations and synthetic seed.`);
}

// --- A small D1 look-alike: prepare/bind/first/all/run/batch ---
const clean = (v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v);
const returnsRows = (sql) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
class Stmt {
  constructor(sql, params = []) { this.sql = sql; this.params = params; }
  bind(...p) { return new Stmt(this.sql, p.map(clean)); }
  exec() {
    const st = sqlite.prepare(this.sql);
    if (returnsRows(this.sql)) return { results: st.all(...this.params), success: true, meta: { changes: 0 } };
    const r = st.run(...this.params);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async first(col) { const row = this.exec().results[0] ?? null; return col && row ? row[col] : row; }
  async all() { return this.exec(); }
  async run() { return this.exec(); }
}
const DB = {
  prepare: (sql) => new Stmt(sql),
  async batch(stmts) {
    sqlite.exec('BEGIN');
    try { const out = stmts.map((s) => s.exec()); sqlite.exec('COMMIT'); return out; } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  },
};

// --- Static files from public/ with single-page fallback, like Workers assets ---
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain' };
const ASSETS = {
  async fetch(req) {
    const path = normalize(decodeURIComponent(new URL(req.url).pathname)).replace(/^(\.\.[/\\])+/, '');
    let file = join('public', path);
    if (path.endsWith('/') || !existsSync(file)) file = join('public', 'index.html');
    return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream' } });
  },
};

const env = { DB, ASSETS, APP_ENV: 'local', PUBLIC_URL: `http://127.0.0.1:${PORT}`, EMAIL_MODE: 'log' };
const worker = (await import('../src/worker.js')).default;

createServer(async (req, res) => {
  try {
    const chunks = []; for await (const c of req) chunks.push(c);
    const url = `http://${req.headers.host || '127.0.0.1:' + PORT}${req.url}`;
    let response;
    if (req.method === 'POST' && req.url === '/__dev/run-daily') {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || '{}') : {};
      const jobs = [];
      await worker.scheduled({ scheduledTime: body.now ? Date.parse(body.now) : Date.now() }, env, { waitUntil: (p) => jobs.push(p) });
      await Promise.all(jobs);
      response = new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
    } else {
      const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const request = new Request(url, { method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) });
      response = await worker.fetch(request, env, { waitUntil() {} });
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (e) {
    console.error(e);
    res.writeHead(500); res.end('error');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Halaqah local server on http://127.0.0.1:${PORT}`));
