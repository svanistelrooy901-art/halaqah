// Prints a one-time invite link for a user (default: the seeded admin).
// Local:   npm run admin:invite [-- --user user-admin --base http://localhost:8787]
// Staging: npm run admin:invite -- --env staging --base https://<staging address>
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Run wrangler through node directly: `npx` is npx.cmd on Windows and spawn fails without a shell.
const root = fileURLToPath(new URL('..', import.meta.url));
const wrangler = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : fallback; };
const userId = arg('user', 'user-admin');
const base = arg('base', 'http://localhost:8787');
const env = arg('env', '');
if (env && !/^[a-z]+$/.test(env)) throw new Error('bad env');
const target = env ? ['--remote', '--env', env] : ['--local'];
if (!/^[A-Za-z0-9-]+$/.test(userId)) throw new Error('bad user id');

const token = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('hex');
const expires = new Date(Date.now() + 7 * 864e5).toISOString();
const sql = `UPDATE invites SET used_at = datetime('now') WHERE user_id = '${userId}' AND used_at IS NULL;
INSERT INTO invites (id, user_id, token_hash, expires_at) VALUES ('${randomUUID()}', '${userId}', '${hash}', '${expires}');`;
execFileSync(process.execPath, [wrangler, 'd1', 'execute', 'DB', '--config', 'wrangler.toml', ...target, '--command', sql], { cwd: root, stdio: 'inherit' });
console.log(`\nInvite link (valid 7 days, one use):\n${base}/#/jemputan/${token}\n`);
