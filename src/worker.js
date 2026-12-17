// Halaqah pilot API — Cloudflare Worker + D1.
// Every query is scoped by the signed-in user's institution, roles, class assignments and guardian links.
// The role a browser claims is never trusted: it always comes from the session.

const BOOKS = ['Iqra’ 1', 'Iqra’ 2', 'Iqra’ 3', 'Iqra’ 4', 'Iqra’ 5', 'Iqra’ 6', 'Al-Quran'];
const SURAH = ['Al-Fatihah', 'Al-Baqarah', 'Ali Imran', 'An-Nisa’', 'Al-Ma’idah', 'Al-Ikhlas', 'Al-Falaq', 'An-Nas'];
const FOCUS = ['Makhraj', 'Panjang pendek', 'Kelancaran'];
const NEXT = ['Sambung', 'Ulang'];
const MASTERY = ['Kenal hukum', 'Boleh aplikasikan', 'Perlu bimbingan'];
const ATTENDANCE = ['Hadir', 'Tidak hadir', 'Berizin'];
const ROLES = ['admin', 'teacher', 'guardian'];
const PBKDF2_ITERATIONS = 100000; // Workers' maximum; needs Workers Paid CPU time in production.
const SESSION_DAYS = 30;
const INVITE_DAYS = 7;
const MAX_FAILED_LOGINS = 10;
const LOCK_MINUTES = 15;
const COOKIE = 'hq_session';

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const sha256 = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const nowIso = () => new Date().toISOString();
const addDays = (d) => new Date(Date.now() + d * 864e5).toISOString();
const todayKL = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64url(salt)}$${b64url(hash)}`;
}
async function verifyPassword(password, stored) {
  if (!stored) return false;
  const [scheme, iter, salt, hash] = stored.split('$');
  if (scheme !== 'pbkdf2-sha256') return false;
  const got = await pbkdf2(password, fromB64url(salt), Number(iter));
  return timingSafeEqual(got, fromB64url(hash));
}

function normalizeLogin(raw) {
  let d = String(raw ?? '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '6' + d;
  return d;
}

const str = (v, max, name, { required = true } = {}) => {
  const s = String(v ?? '').trim();
  if (required && !s) fail(400, `${name} diperlukan.`);
  if (s.length > max) fail(400, `${name} terlalu panjang.`);
  return s;
};
const oneOf = (v, list, name) => { if (!list.includes(v)) fail(400, `${name} tidak sah.`); return v; };

function cookieValue(req, name) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}
function sessionCookie(token, maxAge) {
  return `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

async function readJson(req) {
  if (!(req.headers.get('content-type') || '').includes('application/json')) fail(415, 'Jenis kandungan tidak disokong.');
  try { return await req.json(); } catch { fail(400, 'Data tidak sah.'); }
}

// ---- Session & access -------------------------------------------------------

async function loadSession(req, env) {
  const token = cookieValue(req, COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.name, u.institution_id, i.name AS institution_name
       FROM sessions s JOIN users u ON u.id = s.user_id JOIN institutions i ON i.id = u.institution_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`
  ).bind(await sha256(token), nowIso()).first();
  if (!row) return null;
  const roles = (await env.DB.prepare('SELECT role FROM user_roles WHERE user_id = ? AND institution_id = ?')
    .bind(row.id, row.institution_id).all()).results.map((r) => r.role);
  return { user: row, roles, tokenHash: await sha256(token) };
}

const requireAuth = (ctx) => { if (!ctx.session) fail(401, 'Sila log masuk.'); return ctx.session; };
function requireRole(ctx, role) {
  const s = requireAuth(ctx);
  if (!s.roles.includes(role)) fail(403, 'Tiada akses.');
  return s;
}

async function assignedClassIds(env, s) {
  return (await env.DB.prepare(
    'SELECT ct.class_id FROM class_teachers ct JOIN classes c ON c.id = ct.class_id WHERE ct.user_id = ? AND c.institution_id = ?'
  ).bind(s.user.id, s.user.institution_id).all()).results.map((r) => r.class_id);
}

async function getStudent(env, s, studentId) {
  return env.DB.prepare('SELECT * FROM students WHERE id = ? AND institution_id = ?').bind(String(studentId), s.user.institution_id).first();
}

// Returns the student if the user may read it, else 404 (no hint that it exists).
async function studentForRead(env, s, studentId) {
  const st = await getStudent(env, s, studentId);
  if (!st) fail(404, 'Pelajar tidak ditemui.');
  if (s.roles.includes('admin')) return st;
  if (s.roles.includes('teacher') && (await assignedClassIds(env, s)).includes(st.class_id)) return st;
  if (s.roles.includes('guardian')) {
    const link = await env.DB.prepare('SELECT 1 FROM guardian_links WHERE guardian_user_id = ? AND student_id = ?').bind(s.user.id, st.id).first();
    if (link) return st;
  }
  fail(404, 'Pelajar tidak ditemui.');
}

// Only a teacher assigned to the student's class may write records or attendance.
async function studentForTeacherWrite(env, s, studentId) {
  if (!s.roles.includes('teacher')) fail(403, 'Tiada akses.');
  const st = await getStudent(env, s, studentId);
  if (!st || !(await assignedClassIds(env, s)).includes(st.class_id)) fail(404, 'Pelajar tidak ditemui.');
  return st;
}

async function latestTemplate(env, institutionId) {
  const row = await env.DB.prepare('SELECT version, config FROM templates WHERE institution_id = ? ORDER BY version DESC LIMIT 1').bind(institutionId).first();
  if (!row) fail(500, 'Template belum disediakan.');
  return { version: row.version, ...JSON.parse(row.config) };
}

const audit = (env, s, action, entity, entityId) => env.DB.prepare(
  'INSERT INTO audit_log (institution_id, actor_id, action, entity, entity_id) VALUES (?, ?, ?, ?, ?)'
).bind(s.user.institution_id, s.user.id, action, entity, entityId ?? null);

async function createSession(env, userId) {
  const token = randomToken();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), userId, addDays(SESSION_DAYS)).run();
  return sessionCookie(token, SESSION_DAYS * 86400);
}

async function issueInvite(env, s, userId, origin) {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL").bind(nowIso(), userId),
    env.DB.prepare('INSERT INTO invites (id, user_id, token_hash, expires_at, created_by) VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), userId, await sha256(token), addDays(INVITE_DAYS), s.user.id),
    audit(env, s, 'invite', 'user', userId),
  ]);
  return { invite_url: `${origin}/#/jemputan/${token}`, expires_in_days: INVITE_DAYS };
}

function buildSummary(name, r) {
  const where = r.book === 'Al-Quran' ? `, surah ${r.surah}, ayat` : ', muka surat';
  return `${name} membaca ${r.book}${where} ${r.page}. ${r.assessment}.`
    + (r.focus.length ? ` Fokus latihan: ${r.focus.join(', ')}.` : '')
    + ` ${r.next === 'Ulang' ? 'Ulang bacaan ini' : 'Sambung bacaan'} pada sesi seterusnya.`
    + (r.tajwid_on ? ` Tajwid ${r.topic}: ${r.mastery}.` : '')
    + (r.note ? ` ${r.note}` : '');
}

const recordOut = (r) => ({ ...r, focus: JSON.parse(r.focus || '[]') });

// ---- Routes -----------------------------------------------------------------

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler });

route('POST', '/api/login', async (ctx) => {
  const { env } = ctx;
  const body = await readJson(ctx.req);
  const login = normalizeLogin(body.login_id);
  const password = String(body.password ?? '');
  if (!login || !password) fail(400, 'Masukkan nombor telefon dan kata laluan.');
  const attempt = await env.DB.prepare('SELECT window_start, count FROM login_attempts WHERE login_id = ?').bind(login).first();
  const windowFresh = attempt && Date.parse(attempt.window_start) > Date.now() - LOCK_MINUTES * 60e3;
  if (windowFresh && attempt.count >= MAX_FAILED_LOGINS) fail(429, 'Terlalu banyak cubaan. Cuba lagi selepas 15 minit.');
  const user = await env.DB.prepare("SELECT id, password_hash FROM users WHERE login_id = ? AND status = 'active'").bind(login).first();
  const okPw = await verifyPassword(password, user?.password_hash);
  if (!user || !okPw) {
    await env.DB.prepare(
      `INSERT INTO login_attempts (login_id, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(login_id) DO UPDATE SET count = CASE WHEN window_start > ? THEN count + 1 ELSE 1 END,
                                          window_start = CASE WHEN window_start > ? THEN window_start ELSE excluded.window_start END`
    ).bind(login, nowIso(), new Date(Date.now() - LOCK_MINUTES * 60e3).toISOString(), new Date(Date.now() - LOCK_MINUTES * 60e3).toISOString()).run();
    fail(401, 'Nombor telefon atau kata laluan salah.');
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE login_id = ?').bind(login).run();
  return json({ ok: true }, 200, { 'set-cookie': await createSession(env, user.id) });
});

route('POST', '/api/logout', async (ctx) => {
  if (ctx.session) await ctx.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(ctx.session.tokenHash).run();
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
});

route('GET', '/api/me', async (ctx) => {
  const s = requireAuth(ctx);
  return json({ user: { id: s.user.id, name: s.user.name }, roles: s.roles, institution: { name: s.user.institution_name } });
});

route('POST', '/api/invites/accept', async (ctx) => {
  const { env } = ctx;
  const body = await readJson(ctx.req);
  const password = String(body.password ?? '');
  if (password.length < 8) fail(400, 'Kata laluan mesti sekurang-kurangnya 8 aksara.');
  if (password.length > 200) fail(400, 'Kata laluan terlalu panjang.');
  const invite = await env.DB.prepare(
    `SELECT inv.id, inv.user_id FROM invites inv JOIN users u ON u.id = inv.user_id
      WHERE inv.token_hash = ? AND inv.used_at IS NULL AND inv.expires_at > ? AND u.status = 'active'`
  ).bind(await sha256(String(body.token ?? '')), nowIso()).first();
  if (!invite) fail(400, 'Pautan jemputan tidak sah atau telah tamat tempoh.');
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), invite.user_id),
    env.DB.prepare('UPDATE invites SET used_at = ? WHERE user_id = ? AND used_at IS NULL').bind(nowIso(), invite.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(invite.user_id),
  ]);
  return json({ ok: true }, 200, { 'set-cookie': await createSession(env, invite.user_id) });
});

route('GET', '/api/template', async (ctx) => {
  const s = requireAuth(ctx);
  return json(await latestTemplate(ctx.env, s.user.institution_id));
});

route('GET', '/api/classes', async (ctx) => {
  const s = requireAuth(ctx);
  const { env } = ctx;
  let rows;
  if (s.roles.includes('admin')) {
    rows = (await env.DB.prepare('SELECT id, name, schedule FROM classes WHERE institution_id = ? ORDER BY name').bind(s.user.institution_id).all()).results;
  } else if (s.roles.includes('teacher')) {
    rows = (await env.DB.prepare(
      `SELECT c.id, c.name, c.schedule FROM classes c JOIN class_teachers ct ON ct.class_id = c.id
        WHERE ct.user_id = ? AND c.institution_id = ? ORDER BY c.name`
    ).bind(s.user.id, s.user.institution_id).all()).results;
  } else rows = [];
  return json(rows);
});

route('GET', '/api/classes/:id/students', async (ctx) => {
  const s = requireAuth(ctx);
  const { env, params } = ctx;
  const cls = await env.DB.prepare('SELECT id FROM classes WHERE id = ? AND institution_id = ?').bind(params.id, s.user.institution_id).first();
  const allowed = cls && (s.roles.includes('admin') || (s.roles.includes('teacher') && (await assignedClassIds(env, s)).includes(cls.id)));
  if (!allowed) fail(404, 'Kelas tidak ditemui.');
  const today = todayKL();
  const rows = (await env.DB.prepare(
    `SELECT st.id, st.name, st.current_book, st.current_page, st.current_surah,
            (SELECT a.status FROM attendance a WHERE a.student_id = st.id AND a.session_date = ?) AS attendance_today,
            (SELECT COUNT(*) FROM records r WHERE r.student_id = st.id AND r.session_date = ?) AS records_today
       FROM students st WHERE st.class_id = ? AND st.institution_id = ? AND st.status = 'active' ORDER BY st.name`
  ).bind(today, today, cls.id, s.user.institution_id).all()).results;
  return json({ today, students: rows });
});

route('GET', '/api/students/:id/records', async (ctx) => {
  const s = requireAuth(ctx);
  const st = await studentForRead(ctx.env, s, ctx.params.id);
  const rows = (await ctx.env.DB.prepare(
    `SELECT r.id, r.session_date, r.book, r.page, r.surah, r.assessment, r.focus, r.next_action, r.tajwid_topic, r.tajwid_mastery,
            r.note, r.summary, r.created_at, u.name AS teacher_name
       FROM records r JOIN users u ON u.id = r.teacher_id
      WHERE r.student_id = ? AND r.institution_id = ? ORDER BY r.created_at DESC LIMIT 30`
  ).bind(st.id, s.user.institution_id).all()).results;
  return json({ student: { id: st.id, name: st.name, current_book: st.current_book, current_page: st.current_page, current_surah: st.current_surah }, records: rows.map(recordOut) });
});

route('POST', '/api/records', async (ctx) => {
  const s = requireAuth(ctx);
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const clientId = str(b.client_id, 64, 'client_id');
  const existing = await env.DB.prepare('SELECT * FROM records WHERE institution_id = ? AND client_id = ?').bind(s.user.institution_id, clientId).first();
  if (existing) {
    if (existing.teacher_id !== s.user.id) fail(409, 'Rekod bertindih.');
    return json({ record: recordOut(existing), duplicate: true });
  }
  const st = await studentForTeacherWrite(env, s, b.student_id);
  const t = await latestTemplate(env, s.user.institution_id);
  const r = {
    book: oneOf(b.book, BOOKS, 'Bahan bacaan'),
    page: Number(b.page),
    assessment: oneOf(b.assessment, t.statuses, 'Tahap bacaan'),
    next: oneOf(b.next, NEXT, 'Sesi seterusnya'),
    focus: t.focus ? [...new Set(Array.isArray(b.focus) ? b.focus : [])] : [],
    tajwid_on: Boolean(t.tajwid && b.tajwid_on),
    note: t.note ? str(b.note, 500, 'Catatan', { required: false }) : '',
  };
  if (!Number.isInteger(r.page) || r.page < 1 || r.page > 604) fail(400, 'Muka surat / ayat tidak sah.');
  r.focus.forEach((f) => oneOf(f, FOCUS, 'Fokus'));
  r.surah = r.book === 'Al-Quran' ? oneOf(b.surah, SURAH, 'Surah') : null;
  if (r.tajwid_on) { r.topic = oneOf(b.topic, t.topics, 'Topik tajwid'); r.mastery = oneOf(b.mastery, MASTERY, 'Tahap penguasaan'); }
  const id = crypto.randomUUID();
  const summary = buildSummary(st.name, r);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO records (id, institution_id, student_id, class_id, teacher_id, session_date, book, page, surah, assessment, focus,
                            next_action, tajwid_topic, tajwid_mastery, note, summary, template_version, client_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, s.user.institution_id, st.id, st.class_id, s.user.id, todayKL(), r.book, r.page, r.surah, r.assessment, JSON.stringify(r.focus),
      r.next, r.tajwid_on ? r.topic : null, r.tajwid_on ? r.mastery : null, r.note, summary, t.version, clientId),
    // Carry the reading position forward, never the assessment.
    env.DB.prepare('UPDATE students SET current_book = ?, current_page = ?, current_surah = ? WHERE id = ?').bind(r.book, r.page, r.surah, st.id),
    audit(env, s, 'create', 'record', id),
  ]);
  const saved = await env.DB.prepare('SELECT * FROM records WHERE id = ?').bind(id).first();
  return json({ record: recordOut(saved) }, 201);
});

route('POST', '/api/attendance', async (ctx) => {
  const s = requireAuth(ctx);
  const b = await readJson(ctx.req);
  const st = await studentForTeacherWrite(ctx.env, s, b.student_id);
  const status = oneOf(b.status, ATTENDANCE, 'Kehadiran');
  await ctx.env.DB.prepare(
    `INSERT INTO attendance (student_id, session_date, institution_id, status, marked_by) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(student_id, session_date) DO UPDATE SET status = excluded.status, marked_by = excluded.marked_by, updated_at = datetime('now')`
  ).bind(st.id, todayKL(), s.user.institution_id, status, s.user.id).run();
  return json({ ok: true });
});

route('GET', '/api/guardian/children', async (ctx) => {
  const s = requireRole(ctx, 'guardian');
  const rows = (await ctx.env.DB.prepare(
    `SELECT st.id, st.name, st.current_book, st.current_page, st.current_surah, c.name AS class_name, c.schedule,
            (SELECT GROUP_CONCAT(u.name, ', ') FROM class_teachers ct JOIN users u ON u.id = ct.user_id WHERE ct.class_id = c.id) AS teachers
       FROM guardian_links gl JOIN students st ON st.id = gl.student_id JOIN classes c ON c.id = st.class_id
      WHERE gl.guardian_user_id = ? AND st.institution_id = ? ORDER BY st.name`
  ).bind(s.user.id, s.user.institution_id).all()).results;
  return json(rows);
});

// ---- Admin ------------------------------------------------------------------

route('GET', '/api/admin/state', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const inst = s.user.institution_id;
  const [classes, students, users, roles, teachers, links, invites] = await env.DB.batch([
    env.DB.prepare('SELECT id, name, schedule FROM classes WHERE institution_id = ? ORDER BY name').bind(inst),
    env.DB.prepare("SELECT id, name, class_id, current_book, current_page FROM students WHERE institution_id = ? AND status = 'active' ORDER BY name").bind(inst),
    env.DB.prepare('SELECT id, name, login_id, status, password_hash IS NOT NULL AS has_password FROM users WHERE institution_id = ? ORDER BY name').bind(inst),
    env.DB.prepare('SELECT user_id, role FROM user_roles WHERE institution_id = ?').bind(inst),
    env.DB.prepare('SELECT ct.class_id, ct.user_id FROM class_teachers ct JOIN classes c ON c.id = ct.class_id WHERE c.institution_id = ?').bind(inst),
    env.DB.prepare('SELECT gl.guardian_user_id, gl.student_id, gl.relationship FROM guardian_links gl JOIN students st ON st.id = gl.student_id WHERE st.institution_id = ?').bind(inst),
    env.DB.prepare('SELECT inv.user_id, MAX(inv.expires_at) AS expires_at FROM invites inv JOIN users u ON u.id = inv.user_id WHERE u.institution_id = ? AND inv.used_at IS NULL AND inv.expires_at > ? GROUP BY inv.user_id').bind(inst, nowIso()),
  ]);
  const pending = new Set(invites.results.map((i) => i.user_id));
  return json({
    classes: classes.results,
    students: students.results,
    users: users.results.map((u) => ({ ...u, has_password: Boolean(u.has_password), invite_pending: pending.has(u.id), roles: roles.results.filter((r) => r.user_id === u.id).map((r) => r.role) })),
    class_teachers: teachers.results,
    guardian_links: links.results,
    template: await latestTemplate(env, inst),
  });
});

route('POST', '/api/admin/classes', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const b = await readJson(ctx.req);
  const id = crypto.randomUUID();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('INSERT INTO classes (id, institution_id, name, schedule) VALUES (?, ?, ?, ?)')
      .bind(id, s.user.institution_id, str(b.name, 80, 'Nama kelas'), str(b.schedule, 120, 'Jadual', { required: false })),
    audit(ctx.env, s, 'create', 'class', id),
  ]);
  return json({ id }, 201);
});

async function classInInstitution(env, s, classId) {
  const c = await env.DB.prepare('SELECT id FROM classes WHERE id = ? AND institution_id = ?').bind(String(classId), s.user.institution_id).first();
  if (!c) fail(400, 'Kelas tidak sah.');
  return c;
}
async function userWithRole(env, s, userId, role) {
  const u = await env.DB.prepare(
    'SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id WHERE u.id = ? AND u.institution_id = ? AND r.role = ?'
  ).bind(String(userId), s.user.institution_id, role).first();
  if (!u) fail(400, 'Pengguna tidak sah.');
  return u;
}

route('POST', '/api/admin/users', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const name = str(b.name, 80, 'Nama');
  const login = normalizeLogin(b.login_id);
  if (login.length < 10 || login.length > 15) fail(400, 'Nombor telefon tidak sah.');
  const role = oneOf(b.role, ROLES, 'Peranan');
  if (await env.DB.prepare('SELECT 1 FROM users WHERE login_id = ?').bind(login).first()) fail(409, 'Nombor telefon ini sudah didaftarkan.');
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, institution_id, name, login_id) VALUES (?, ?, ?, ?)').bind(id, s.user.institution_id, name, login),
    env.DB.prepare('INSERT INTO user_roles (user_id, institution_id, role) VALUES (?, ?, ?)').bind(id, s.user.institution_id, role),
    audit(env, s, 'create', 'user', id),
  ]);
  return json({ id, ...(await issueInvite(env, s, id, ctx.origin)) }, 201);
});

route('POST', '/api/admin/users/:id/roles', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env, params } = ctx;
  const b = await readJson(ctx.req);
  const role = oneOf(b.role, ROLES, 'Peranan');
  const u = await env.DB.prepare('SELECT id FROM users WHERE id = ? AND institution_id = ?').bind(params.id, s.user.institution_id).first();
  if (!u) fail(404, 'Pengguna tidak ditemui.');
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO user_roles (user_id, institution_id, role) VALUES (?, ?, ?)').bind(u.id, s.user.institution_id, role),
    audit(env, s, `add-role:${role}`, 'user', u.id),
  ]);
  return json({ ok: true });
});

route('POST', '/api/admin/users/:id/invite', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const u = await ctx.env.DB.prepare("SELECT id FROM users WHERE id = ? AND institution_id = ? AND status = 'active'").bind(ctx.params.id, s.user.institution_id).first();
  if (!u) fail(404, 'Pengguna tidak ditemui.');
  return json(await issueInvite(ctx.env, s, u.id, ctx.origin));
});

route('POST', '/api/admin/users/:id/status', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env, params } = ctx;
  const b = await readJson(ctx.req);
  const status = oneOf(b.status, ['active', 'disabled'], 'Status');
  if (params.id === s.user.id) fail(400, 'Anda tidak boleh menukar status akaun sendiri.');
  const u = await env.DB.prepare('SELECT id FROM users WHERE id = ? AND institution_id = ?').bind(params.id, s.user.institution_id).first();
  if (!u) fail(404, 'Pengguna tidak ditemui.');
  const stmts = [env.DB.prepare('UPDATE users SET status = ? WHERE id = ?').bind(status, u.id), audit(env, s, `status:${status}`, 'user', u.id)];
  if (status === 'disabled') stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
  await env.DB.batch(stmts);
  return json({ ok: true });
});

route('POST', '/api/admin/class-teachers', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const cls = await classInInstitution(env, s, b.class_id);
  const u = await userWithRole(env, s, b.user_id, 'teacher');
  const remove = b.remove === true;
  await env.DB.batch([
    remove
      ? env.DB.prepare('DELETE FROM class_teachers WHERE class_id = ? AND user_id = ?').bind(cls.id, u.id)
      : env.DB.prepare('INSERT OR IGNORE INTO class_teachers (class_id, user_id) VALUES (?, ?)').bind(cls.id, u.id),
    audit(env, s, remove ? 'unassign' : 'assign', 'class', cls.id),
  ]);
  return json({ ok: true });
});

route('POST', '/api/admin/guardian-links', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const st = await getStudent(env, s, b.student_id);
  if (!st) fail(400, 'Pelajar tidak sah.');
  const u = await userWithRole(env, s, b.user_id, 'guardian');
  const remove = b.remove === true;
  await env.DB.batch([
    remove
      ? env.DB.prepare('DELETE FROM guardian_links WHERE guardian_user_id = ? AND student_id = ?').bind(u.id, st.id)
      : env.DB.prepare('INSERT OR IGNORE INTO guardian_links (guardian_user_id, student_id, relationship) VALUES (?, ?, ?)')
        .bind(u.id, st.id, str(b.relationship, 40, 'Hubungan', { required: false })),
    audit(env, s, remove ? 'unlink' : 'link', 'student', st.id),
  ]);
  return json({ ok: true });
});

route('PUT', '/api/admin/template', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const list = (v, name, max) => {
    const items = [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean))];
    if (!items.length) fail(400, `Sediakan sekurang-kurangnya satu ${name}.`);
    if (items.length > max || items.some((x) => x.length > 60)) fail(400, `Senarai ${name} terlalu panjang.`);
    return items;
  };
  const config = { focus: Boolean(b.focus), tajwid: Boolean(b.tajwid), note: Boolean(b.note), statuses: list(b.statuses, 'tahap', 12), topics: list(b.topics, 'topik', 40) };
  const current = await latestTemplate(env, s.user.institution_id);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO templates (institution_id, version, config, created_by) VALUES (?, ?, ?, ?)')
      .bind(s.user.institution_id, current.version + 1, JSON.stringify(config), s.user.id),
    audit(env, s, 'update', 'template', String(current.version + 1)),
  ]);
  return json({ version: current.version + 1, ...config });
});

// ---- Parent sign-up, enrolments, fees ------------------------------------------
// Money is in sen everywhere (RM 30.00 = 3000). Months are 'YYYY-MM', dates 'YYYY-MM-DD', both in Asia/Kuala_Lumpur.

const LEVELS = ['Belum mula', ...BOOKS];
const FEE_TYPES = ['standard', 'special', 'exempt'];
const MAX_OPEN_ENROLMENTS = 10;
const MAX_SIGNUPS_PER_HOUR = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const monthKL = () => todayKL().slice(0, 7);
const addMonths = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const daysInMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const dueDateFor = (ym, day) => `${ym}-${String(Math.min(day, daysInMonth(ym))).padStart(2, '0')}`;

function validDate(v, name, { past = true } = {}) {
  const s = String(v ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + 'T00:00:00Z')) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s) fail(400, `${name} tidak sah.`);
  if (past && s > todayKL()) fail(400, `${name} tidak boleh pada masa hadapan.`);
  if (s < '1930-01-01') fail(400, `${name} tidak sah.`);
  return s;
}
function validMonth(v, name) {
  const s = String(v ?? '');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s) || s < '2024-01' || s > addMonths(monthKL(), 24)) fail(400, `${name} tidak sah.`);
  return s;
}
function toSen(v, name, { min = 1, max = 100000 } = {}) {
  const s = String(v ?? '').replace(/^RM\s*/i, '').replace(/,/g, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) fail(400, `${name} tidak sah.`);
  const sen = Math.round(Number(s) * 100);
  if (sen < min || sen > max) fail(400, `${name} tidak sah.`);
  return sen;
}
const intIn = (v, lo, hi, name) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) fail(400, `${name} tidak sah.`); return n; };
const idList = (v, max = 24) => {
  const ids = [...new Set((Array.isArray(v) ? v : []).map(String))];
  if (!ids.length) fail(400, 'Pilih sekurang-kurangnya satu bil.');
  if (ids.length > max) fail(400, 'Terlalu banyak bil dipilih.');
  return ids;
};
const marks = (n) => Array(n).fill('?').join(',');

async function feeSettings(env, institutionId) {
  let row = await env.DB.prepare('SELECT * FROM fee_settings WHERE institution_id = ?').bind(institutionId).first();
  if (!row) {
    await env.DB.prepare('INSERT OR IGNORE INTO fee_settings (institution_id) VALUES (?)').bind(institutionId).run();
    row = await env.DB.prepare('SELECT * FROM fee_settings WHERE institution_id = ?').bind(institutionId).first();
  }
  return row;
}
const publicSettings = (s) => ({ fee_sen: s.fee_sen, bill_day: s.bill_day, due_day: s.due_day, bank_name: s.bank_name, account_no: s.account_no, account_holder: s.account_holder, admin_whatsapp: s.admin_whatsapp });

async function guardianChildIds(env, s) {
  return (await env.DB.prepare(
    'SELECT gl.student_id FROM guardian_links gl JOIN students st ON st.id = gl.student_id WHERE gl.guardian_user_id = ? AND st.institution_id = ?'
  ).bind(s.user.id, s.user.institution_id).all()).results.map((r) => r.student_id);
}

async function signupInstitution(env) {
  const row = env.INSTITUTION_ID
    ? await env.DB.prepare('SELECT id, name FROM institutions WHERE id = ?').bind(env.INSTITUTION_ID).first()
    : await env.DB.prepare('SELECT id, name FROM institutions ORDER BY created_at, id LIMIT 1').first();
  if (!row) fail(503, 'Pendaftaran belum dibuka.');
  return row;
}

async function checkTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return true; // not configured (local and staging): honeypot + rate limit only
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', String(token ?? ''));
  if (ip) form.append('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    return Boolean((await r.json()).success);
  } catch { return false; }
}

async function signupRateLimit(env, req) {
  const ip = req.headers.get('cf-connecting-ip') || 'local';
  const key = await sha256('signup:' + ip);
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const row = await env.DB.prepare('SELECT window_start, count FROM signup_attempts WHERE ip_hash = ?').bind(key).first();
  if (row && row.window_start > hourAgo && row.count >= MAX_SIGNUPS_PER_HOUR) fail(429, 'Terlalu banyak pendaftaran dari rangkaian ini. Cuba lagi selepas sejam.');
  await env.DB.prepare(
    `INSERT INTO signup_attempts (ip_hash, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT(ip_hash) DO UPDATE SET count = CASE WHEN window_start > ? THEN count + 1 ELSE 1 END,
                                       window_start = CASE WHEN window_start > ? THEN window_start ELSE excluded.window_start END`
  ).bind(key, nowIso(), hourAgo, hourAgo).run();
  return ip;
}

// Bills for every billable month up to now. Safe to run any number of times: one bill per student per month.
async function ensureBills(env, institutionId, today = todayKL(), studentId = null) {
  const set = await feeSettings(env, institutionId);
  const cur = today.slice(0, 7);
  const last = Number(today.slice(8, 10)) >= set.bill_day ? cur : addMonths(cur, -1);
  const earliest = addMonths(cur, -12);
  const students = (await env.DB.prepare(
    `SELECT id, fee_type, fee_amount_sen, first_bill_month FROM students
      WHERE institution_id = ? AND status = 'active' AND fee_type != 'exempt' AND first_bill_month IS NOT NULL ${studentId ? 'AND id = ?' : ''}`
  ).bind(...(studentId ? [institutionId, studentId] : [institutionId])).all()).results;
  const stmts = [];
  for (const st of students) {
    const amount = st.fee_type === 'special' ? st.fee_amount_sen : set.fee_sen;
    if (!amount) continue;
    for (let m = st.first_bill_month > earliest ? st.first_bill_month : earliest; m <= last; m = addMonths(m, 1)) {
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO bills (id, institution_id, student_id, month, amount_sen, due_date) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), institutionId, st.id, m, amount, dueDateFor(m, set.due_day)));
    }
  }
  let created = 0;
  for (let i = 0; i < stmts.length; i += 50) {
    for (const r of await env.DB.batch(stmts.slice(i, i + 50))) created += r.meta?.changes || 0;
  }
  return created;
}

const rm = (sen) => 'RM ' + (sen / 100).toFixed(2);
const MONTHS = ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'];
const monthLabel = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const htmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Email goes out only when an email provider is set up and EMAIL_MODE is 'send'. Until then every reminder is
// recorded as skipped, so admin still sees who would have been reminded. The provider is an open decision.
async function sendEmail(env, msg) {
  if (env.EMAIL_MODE !== 'send' || !env.EMAIL || !env.EMAIL_FROM) return 'skipped: email belum dihidupkan';
  try {
    await env.EMAIL.send({ to: msg.to, from: env.EMAIL_FROM, subject: msg.subject, text: msg.text, html: msg.html });
    return 'sent';
  } catch (e) {
    return 'error: ' + String(e?.message || e).slice(0, 120);
  }
}

function reminderEmail(inst, guardian, bills, set, portal) {
  const total = bills.reduce((a, b) => a + b.amount_sen, 0);
  const lines = bills.map((b) => `${b.student_name} · ${monthLabel(b.month)}: ${rm(b.amount_sen)}`);
  const bank = set.account_no ? `${set.bank_name} ${set.account_no} (${set.account_holder})` : 'akaun surau';
  const subject = `Peringatan yuran · ${rm(total)} belum dibayar`;
  const text = `Assalamualaikum ${guardian.name},\n\nIni peringatan mesra bahawa yuran berikut belum dijelaskan:\n${lines.join('\n')}\nJumlah: ${rm(total)}\n\nSila pindahkan ke ${bank} dan isi nombor rujukan di portal: ${portal}\n\nAbaikan email ini jika anda sudah membayar dan menghantar nombor rujukan.${set.admin_whatsapp ? ` Pertanyaan: WhatsApp admin +${set.admin_whatsapp}.` : ''}\n\n${inst.name}`;
  const html = `<p>Assalamualaikum ${htmlEsc(guardian.name)},</p><p>Ini peringatan mesra bahawa yuran berikut belum dijelaskan:</p><table>${bills.map((b) => `<tr><td>${htmlEsc(b.student_name)} · ${monthLabel(b.month)}</td><td style="text-align:right">${rm(b.amount_sen)}</td></tr>`).join('')}<tr><td><b>Jumlah</b></td><td style="text-align:right"><b>${rm(total)}</b></td></tr></table><p>Sila pindahkan ke <b>${htmlEsc(bank)}</b> dan isi nombor rujukan di portal.</p><p><a href="${htmlEsc(portal)}">Buka portal Halaqah</a></p><p><small>Abaikan email ini jika anda sudah membayar dan menghantar nombor rujukan.</small></p>`;
  return { subject, text, html };
}

// One reminder per parent every reminder_days days while any of their children's bills is unpaid.
async function sendReminders(env, inst, now = new Date()) {
  const set = await feeSettings(env, inst.id);
  const since = new Date(now.getTime() - set.reminder_days * 864e5 + 3600e3).toISOString(); // 1h slack for job timing
  const rows = (await env.DB.prepare(
    `SELECT u.id AS guardian_id, u.name AS guardian_name, gp.email, b.id AS bill_id, b.month, b.amount_sen, st.name AS student_name
       FROM bills b JOIN students st ON st.id = b.student_id
       JOIN guardian_links gl ON gl.student_id = st.id JOIN users u ON u.id = gl.guardian_user_id
       JOIN guardian_profiles gp ON gp.user_id = u.id
      WHERE b.institution_id = ? AND b.status = 'unpaid' AND u.status = 'active'
        AND gp.email IS NOT NULL AND gp.email != '' AND gp.email_reminders = 1
        AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.guardian_user_id = u.id AND r.channel = 'email' AND r.sent_at > ?)
      ORDER BY u.id, b.month, st.name`
  ).bind(inst.id, since).all()).results;
  const byGuardian = new Map();
  for (const r of rows) {
    if (!byGuardian.has(r.guardian_id)) byGuardian.set(r.guardian_id, { id: r.guardian_id, name: r.guardian_name, email: r.email, bills: [] });
    byGuardian.get(r.guardian_id).bills.push({ id: r.bill_id, month: r.month, amount_sen: r.amount_sen, student_name: r.student_name });
  }
  const portal = env.PUBLIC_URL || '';
  let sent = 0;
  for (const g of byGuardian.values()) {
    const msg = reminderEmail(inst, g, g.bills, set, portal ? `${portal}/#/` : 'portal Halaqah');
    const result = await sendEmail(env, { to: g.email, ...msg });
    if (result === 'sent') sent++;
    await env.DB.prepare('INSERT INTO reminders (id, institution_id, guardian_user_id, channel, bill_ids, result, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), inst.id, g.id, 'email', JSON.stringify(g.bills.map((b) => b.id)), result, now.toISOString()).run();
  }
  return { parents: byGuardian.size, sent };
}

// Daily job (cron): make the month's bills on the bill day, then send due reminders.
async function runDaily(env, now = new Date()) {
  const today = new Date(now.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
  const out = [];
  for (const inst of (await env.DB.prepare('SELECT id, name FROM institutions').all()).results) {
    const created = await ensureBills(env, inst.id, today);
    const rem = await sendReminders(env, inst, now);
    out.push({ institution: inst.id, bills_created: created, ...rem });
  }
  return out;
}

// Bills with the reference of the payment that covers them (latest non-rejected one).
const BILL_COLS = `b.id, b.student_id, b.month, b.amount_sen, b.due_date, b.status, b.paid_at, b.note, st.name AS student_name,
  (SELECT p.reference FROM payment_bills pb JOIN payments p ON p.id = pb.payment_id
    WHERE pb.bill_id = b.id AND p.status != 'rejected' ORDER BY p.created_at DESC LIMIT 1) AS reference,
  (SELECT p.method FROM payment_bills pb JOIN payments p ON p.id = pb.payment_id
    WHERE pb.bill_id = b.id AND p.status != 'rejected' ORDER BY p.created_at DESC LIMIT 1) AS method`;

route('GET', '/api/config', async (ctx) => {
  const inst = await signupInstitution(ctx.env);
  const set = await feeSettings(ctx.env, inst.id);
  return json({ institution: inst.name, turnstile_site_key: ctx.env.TURNSTILE_SITE_KEY || null, admin_whatsapp: set.admin_whatsapp || null });
});

route('POST', '/api/signup', async (ctx) => {
  const { env, req } = ctx;
  const b = await readJson(req);
  if (b.website) fail(400, 'Permintaan ditolak.'); // honeypot field, hidden from people
  const name = str(b.name, 80, 'Nama');
  const login = normalizeLogin(b.phone);
  if (login.length < 10 || login.length > 15) fail(400, 'Nombor telefon tidak sah.');
  const email = String(b.email ?? '').trim().toLowerCase();
  if (email && (email.length > 120 || !EMAIL_RE.test(email))) fail(400, 'Email tidak sah.');
  const address = str(b.address, 300, 'Alamat');
  const password = String(b.password ?? '');
  if (password.length < 8) fail(400, 'Kata laluan mesti sekurang-kurangnya 8 aksara.');
  if (password.length > 200) fail(400, 'Kata laluan terlalu panjang.');
  if (b.consent !== true) fail(400, 'Sila tandakan persetujuan untuk meneruskan.');
  const ip = await signupRateLimit(env, req);
  if (!(await checkTurnstile(env, b.turnstile_token, ip))) fail(400, 'Semakan keselamatan gagal. Muat semula halaman dan cuba lagi.');
  const taken = 'Nombor telefon ini sudah berdaftar. Sila log masuk, atau minta admin hantar pautan untuk tetapkan kata laluan.';
  if (await env.DB.prepare('SELECT 1 FROM users WHERE login_id = ?').bind(login).first()) fail(409, taken);
  const inst = await signupInstitution(env);
  const id = crypto.randomUUID();
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users (id, institution_id, name, login_id, password_hash) VALUES (?, ?, ?, ?, ?)').bind(id, inst.id, name, login, await hashPassword(password)),
      env.DB.prepare("INSERT INTO user_roles (user_id, institution_id, role) VALUES (?, ?, 'guardian')").bind(id, inst.id),
      env.DB.prepare('INSERT INTO guardian_profiles (user_id, institution_id, email, address, consent_at) VALUES (?, ?, ?, ?, ?)').bind(id, inst.id, email || null, address, nowIso()),
      env.DB.prepare("INSERT INTO audit_log (institution_id, actor_id, action, entity, entity_id) VALUES (?, ?, 'signup', 'user', ?)").bind(inst.id, id, id),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) fail(409, taken);
    throw e;
  }
  return json({ ok: true }, 201, { 'set-cookie': await createSession(env, id) });
});

// ---- Parent ----

route('GET', '/api/guardian/profile', async (ctx) => {
  const s = requireRole(ctx, 'guardian');
  const p = await ctx.env.DB.prepare('SELECT email, address, email_reminders FROM guardian_profiles WHERE user_id = ?').bind(s.user.id).first();
  return json({ email: p?.email || '', address: p?.address || '', email_reminders: p ? Boolean(p.email_reminders) : true });
});

route('PUT', '/api/guardian/profile', async (ctx) => {
  const s = requireRole(ctx, 'guardian');
  const b = await readJson(ctx.req);
  const email = String(b.email ?? '').trim().toLowerCase();
  if (email && (email.length > 120 || !EMAIL_RE.test(email))) fail(400, 'Email tidak sah.');
  const address = str(b.address, 300, 'Alamat', { required: false });
  await ctx.env.DB.prepare(
    `INSERT INTO guardian_profiles (user_id, institution_id, email, address, email_reminders) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, address = CASE WHEN excluded.address = '' THEN address ELSE excluded.address END, email_reminders = excluded.email_reminders`
  ).bind(s.user.id, s.user.institution_id, email || null, address, b.email_reminders === false ? 0 : 1).run();
  return json({ ok: true });
});

route('GET', '/api/guardian/enrolments', async (ctx) => {
  const s = requireRole(ctx, 'guardian');
  const rows = (await ctx.env.DB.prepare(
    `SELECT e.id, e.child_name, e.date_of_birth, e.level, e.note, e.status, e.reason, e.created_at, e.decided_at, c.name AS class_name
       FROM enrolments e LEFT JOIN students st ON st.id = e.student_id LEFT JOIN classes c ON c.id = st.class_id
      WHERE e.guardian_user_id = ? AND e.institution_id = ? ORDER BY e.created_at DESC`
  ).bind(s.user.id, s.user.institution_id).all()).results;
  return json(rows);
});

route('POST', '/api/guardian/enrolments', async (ctx) => {
  const s = requireRole(ctx, 'guardian');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const childName = str(b.child_name, 80, 'Nama anak');
  const dob = validDate(b.date_of_birth, 'Tarikh lahir');
  if (dob > `${Number(todayKL().slice(0, 4)) - 3}${todayKL().slice(4)}`) fail(400, 'Anak mesti berumur sekurang-kurangnya 3 tahun.');
  const level = oneOf(b.level, LEVELS, 'Bacaan semasa');
  const note = str(b.note, 300, 'Catatan', { required: false });
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM enrolments WHERE guardian_user_id = ? AND status IN ('new','waitlist')").bind(s.user.id).first();
  if (open.n >= MAX_OPEN_ENROLMENTS) fail(429, 'Terlalu banyak pendaftaran sedang diproses.');
  const dup = await env.DB.prepare("SELECT 1 FROM enrolments WHERE guardian_user_id = ? AND lower(child_name) = lower(?) AND status IN ('new','waitlist')").bind(s.user.id, childName).first();
  if (dup) fail(409, 'Pendaftaran untuk anak ini sedang diproses.');
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO enrolments (id, institution_id, guardian_user_id, child_name, date_of_birth, level, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, s.user.institution_id, s.user.id, childName, dob, level, note),
    audit(env, s, 'create', 'enrolment', id),
  ]);
  return json({ id }, 201);
});

route('GET', '/api/guardian/fees', async (ctx) => {
  const s = requireRole(ctx, 'guardian');
  const { env } = ctx;
  const ids = await guardianChildIds(env, s);
  const set = await feeSettings(env, s.user.institution_id);
  const bills = ids.length ? (await env.DB.prepare(
    `SELECT ${BILL_COLS} FROM bills b JOIN students st ON st.id = b.student_id
      WHERE b.student_id IN (${marks(ids.length)}) AND b.institution_id = ? AND b.status != 'cancelled'
      ORDER BY b.month DESC, st.name LIMIT 120`
  ).bind(...ids, s.user.institution_id).all()).results : [];
  const payments = (await env.DB.prepare(
    `SELECT id, method, reference, paid_on, amount_sen, status, reason, created_at, decided_at FROM payments
      WHERE guardian_user_id = ? AND institution_id = ? ORDER BY created_at DESC LIMIT 30`
  ).bind(s.user.id, s.user.institution_id).all()).results;
  const p = await env.DB.prepare('SELECT email, email_reminders FROM guardian_profiles WHERE user_id = ?').bind(s.user.id).first();
  return json({ bills, payments, settings: publicSettings(set), has_children: ids.length > 0, email: p?.email || '', email_reminders: p ? Boolean(p.email_reminders) : true });
});

route('POST', '/api/guardian/payments', async (ctx) => {
  const s = requireRole(ctx, 'guardian');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const clientId = str(b.client_id, 64, 'client_id');
  const existing = await env.DB.prepare('SELECT id, created_by FROM payments WHERE institution_id = ? AND client_id = ?').bind(s.user.institution_id, clientId).first();
  if (existing) {
    if (existing.created_by !== s.user.id) fail(409, 'Bayaran bertindih.');
    return json({ id: existing.id, duplicate: true });
  }
  const billIds = idList(b.bill_ids);
  const reference = str(b.reference, 40, 'Nombor rujukan');
  const paidOn = validDate(b.paid_on, 'Tarikh bayar');
  const amount = toSen(b.amount, 'Jumlah');
  const children = await guardianChildIds(env, s);
  const bills = children.length ? (await env.DB.prepare(
    `SELECT id FROM bills WHERE id IN (${marks(billIds.length)}) AND institution_id = ? AND status = 'unpaid' AND student_id IN (${marks(children.length)})`
  ).bind(...billIds, s.user.institution_id, ...children).all()).results : [];
  if (bills.length !== billIds.length) fail(400, 'Ada bil yang tidak sah atau sudah dihantar. Muat semula halaman.');
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO payments (id, institution_id, guardian_user_id, method, reference, paid_on, amount_sen, status, created_by, client_id)
                    VALUES (?, ?, ?, 'bank', ?, ?, ?, 'submitted', ?, ?)`).bind(id, s.user.institution_id, s.user.id, reference, paidOn, amount, s.user.id, clientId),
    ...billIds.map((bid) => env.DB.prepare('INSERT INTO payment_bills (payment_id, bill_id) VALUES (?, ?)').bind(id, bid)),
    env.DB.prepare(`UPDATE bills SET status = 'pending' WHERE id IN (${marks(billIds.length)}) AND status = 'unpaid'`).bind(...billIds),
    audit(env, s, 'submit', 'payment', id),
  ]);
  return json({ id }, 201);
});

// ---- Admin: dashboard ----

route('GET', '/api/admin/counts', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const [e, p] = await ctx.env.DB.batch([
    ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM enrolments WHERE institution_id = ? AND status = 'new'").bind(s.user.institution_id),
    ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM payments WHERE institution_id = ? AND status = 'submitted'").bind(s.user.institution_id),
  ]);
  return json({ enrolments: e.results[0].n, payments: p.results[0].n });
});

route('GET', '/api/admin/dashboard', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const inst = s.user.institution_id;
  const month = monthKL();
  const today = todayKL();
  const weekAgo = new Date(Date.parse(today + 'T00:00:00Z') - 6 * 864e5).toISOString().slice(0, 10);
  const twoWeeksAgo = new Date(Date.parse(today + 'T00:00:00Z') - 13 * 864e5).toISOString().slice(0, 10);
  const [students, enrol, pay, owed, monthRows, classes, recordsWeek, quiet] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n FROM students WHERE institution_id = ? AND status = 'active'").bind(inst),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM enrolments WHERE institution_id = ? AND status IN ('new','waitlist') GROUP BY status").bind(inst),
    env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount_sen),0) AS sen FROM payments WHERE institution_id = ? AND status = 'submitted'").bind(inst),
    env.DB.prepare(`SELECT COALESCE(SUM(b.amount_sen),0) AS sen, COUNT(DISTINCT b.student_id) AS students,
                           COUNT(DISTINCT gl.guardian_user_id) AS families
                      FROM bills b LEFT JOIN guardian_links gl ON gl.student_id = b.student_id
                     WHERE b.institution_id = ? AND b.status = 'unpaid'`).bind(inst),
    env.DB.prepare("SELECT status, COUNT(*) AS n, COALESCE(SUM(amount_sen),0) AS sen FROM bills WHERE institution_id = ? AND month = ? GROUP BY status").bind(inst, month),
    env.DB.prepare(`SELECT c.id, c.name,
                           (SELECT COUNT(*) FROM students st WHERE st.class_id = c.id AND st.status = 'active') AS students,
                           (SELECT COUNT(*) FROM attendance a JOIN students st ON st.id = a.student_id WHERE st.class_id = c.id AND a.session_date >= ? AND a.status = 'Hadir') AS present,
                           (SELECT COUNT(*) FROM attendance a JOIN students st ON st.id = a.student_id WHERE st.class_id = c.id AND a.session_date >= ?) AS marked,
                           (SELECT COALESCE(SUM(b.amount_sen),0) FROM bills b JOIN students st ON st.id = b.student_id WHERE st.class_id = c.id AND b.status = 'unpaid') AS owed_sen
                      FROM classes c WHERE c.institution_id = ? ORDER BY c.name`).bind(weekAgo, weekAgo, inst),
    env.DB.prepare('SELECT COUNT(*) AS n FROM records WHERE institution_id = ? AND session_date >= ?').bind(inst, weekAgo),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM students st WHERE st.institution_id = ? AND st.status = 'active'
                      AND NOT EXISTS (SELECT 1 FROM records r WHERE r.student_id = st.id AND r.session_date >= ?)`).bind(inst, twoWeeksAgo),
  ]);
  const byStatus = Object.fromEntries(monthRows.results.map((r) => [r.status, r]));
  const sum = (k) => byStatus[k]?.sen || 0, cnt = (k) => byStatus[k]?.n || 0;
  const set = await feeSettings(env, inst);
  return json({
    month,
    fees_ready: set.fee_sen > 0,
    students: students.results[0].n,
    enrolments_new: enrol.results.find((r) => r.status === 'new')?.n || 0,
    enrolments_waitlist: enrol.results.find((r) => r.status === 'waitlist')?.n || 0,
    payments_to_check: pay.results[0].n,
    payments_to_check_sen: pay.results[0].sen,
    owed_sen: owed.results[0].sen,
    owed_students: owed.results[0].students,
    owed_families: owed.results[0].families,
    this_month: {
      billed_sen: sum('unpaid') + sum('pending') + sum('paid'),
      paid_sen: sum('paid'),
      paid: cnt('paid'), pending: cnt('pending'), unpaid: cnt('unpaid'), waived: cnt('waived'),
    },
    classes: classes.results,
    records_week: recordsWeek.results[0].n,
    students_without_record_2w: quiet.results[0].n,
  });
});

// ---- Admin: enrolments ----

route('GET', '/api/admin/enrolments', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const rows = (await ctx.env.DB.prepare(
    `SELECT e.id, e.child_name, e.date_of_birth, e.level, e.note, e.status, e.reason, e.created_at, e.decided_at,
            u.id AS guardian_id, u.name AS guardian_name, u.login_id AS guardian_phone, gp.email AS guardian_email, gp.address AS guardian_address,
            c.name AS class_name
       FROM enrolments e JOIN users u ON u.id = e.guardian_user_id LEFT JOIN guardian_profiles gp ON gp.user_id = u.id
       LEFT JOIN students st ON st.id = e.student_id LEFT JOIN classes c ON c.id = st.class_id
      WHERE e.institution_id = ? ORDER BY CASE e.status WHEN 'new' THEN 0 WHEN 'waitlist' THEN 1 ELSE 2 END, e.created_at DESC LIMIT 300`
  ).bind(s.user.institution_id).all()).results;
  return json(rows);
});

function feeFields(b) {
  const feeType = oneOf(b.fee_type || 'standard', FEE_TYPES, 'Jenis yuran');
  return {
    feeType,
    feeAmount: feeType === 'special' ? toSen(b.fee_amount, 'Yuran khas') : null,
    firstMonth: feeType === 'exempt' && !b.first_bill_month ? null : validMonth(b.first_bill_month, 'Bulan bil pertama'),
  };
}

route('POST', '/api/admin/enrolments/:id/decide', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env, params } = ctx;
  const b = await readJson(ctx.req);
  const e = await env.DB.prepare('SELECT * FROM enrolments WHERE id = ? AND institution_id = ?').bind(params.id, s.user.institution_id).first();
  if (!e) fail(404, 'Pendaftaran tidak ditemui.');
  if (!['new', 'waitlist'].includes(e.status)) fail(409, 'Pendaftaran ini sudah diputuskan.');
  const action = oneOf(b.action, ['approve', 'waitlist', 'reject'], 'Tindakan');
  if (action !== 'approve') {
    const reason = str(b.reason, 300, 'Sebab', { required: action === 'reject' });
    await env.DB.batch([
      env.DB.prepare("UPDATE enrolments SET status = ?, reason = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status IN ('new','waitlist')")
        .bind(action === 'reject' ? 'rejected' : 'waitlist', reason, s.user.id, nowIso(), e.id),
      audit(env, s, action, 'enrolment', e.id),
    ]);
    return json({ ok: true });
  }
  const cls = await classInInstitution(env, s, b.class_id);
  const book = oneOf(b.current_book || (e.level === 'Belum mula' ? 'Iqra’ 1' : e.level), BOOKS, 'Bahan bacaan');
  const page = b.current_page ? Number(b.current_page) : 1;
  if (!Number.isInteger(page) || page < 1 || page > 604) fail(400, 'Muka surat tidak sah.');
  const fee = feeFields(b);
  const sid = crypto.randomUUID();
  // One transaction, in order: the student is made only while the enrolment is still open, then the enrolment
  // points at it, then the parent link. A second approve finds the enrolment decided and changes nothing.
  const res = await env.DB.batch([
    env.DB.prepare(`INSERT INTO students (id, institution_id, class_id, name, current_book, current_page, date_of_birth, fee_type, fee_amount_sen, first_bill_month)
                    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM enrolments WHERE id = ? AND status IN ('new','waitlist'))`)
      .bind(sid, s.user.institution_id, cls.id, e.child_name, book, page, e.date_of_birth, fee.feeType, fee.feeAmount, fee.firstMonth, e.id),
    env.DB.prepare("UPDATE enrolments SET status = 'approved', reason = '', decided_by = ?, decided_at = ?, student_id = ? WHERE id = ? AND status IN ('new','waitlist') AND EXISTS (SELECT 1 FROM students WHERE id = ?)")
      .bind(s.user.id, nowIso(), sid, e.id, sid),
    env.DB.prepare('INSERT OR IGNORE INTO guardian_links (guardian_user_id, student_id, relationship) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM enrolments WHERE id = ? AND student_id = ?)')
      .bind(e.guardian_user_id, sid, '', e.id, sid),
    audit(env, s, 'approve', 'enrolment', e.id),
  ]);
  if (!res[1].meta?.changes) fail(409, 'Pendaftaran ini sudah diputuskan.');
  const bills = await ensureBills(env, s.user.institution_id, todayKL(), sid);
  return json({ student_id: sid, bills_created: bills });
});

// ---- Admin: students with parents and fees ----

route('POST', '/api/admin/students', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const cls = await classInInstitution(env, s, b.class_id);
  const name = str(b.name, 80, 'Nama pelajar');
  const book = b.current_book ? oneOf(b.current_book, BOOKS, 'Bahan bacaan') : 'Iqra’ 1';
  const page = b.current_page ? Number(b.current_page) : 1;
  if (!Number.isInteger(page) || page < 1 || page > 604) fail(400, 'Muka surat tidak sah.');
  const dob = b.date_of_birth ? validDate(b.date_of_birth, 'Tarikh lahir') : null;
  // Fee fields are optional here so the older form and scripts keep working: no fee month = no bills yet.
  const fee = b.fee_type || b.first_bill_month ? feeFields(b) : { feeType: 'standard', feeAmount: null, firstMonth: null };
  const id = crypto.randomUUID();
  const stmts = [
    env.DB.prepare('INSERT INTO students (id, institution_id, class_id, name, current_book, current_page, date_of_birth, fee_type, fee_amount_sen, first_bill_month) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, s.user.institution_id, cls.id, name, book, page, dob, fee.feeType, fee.feeAmount, fee.firstMonth),
    audit(env, s, 'create', 'student', id),
  ];
  // Walk-in family: link to the parent by phone, making a parent account with an invite link if none exists.
  let guardian = null, invite = null;
  if (b.guardian_phone) {
    const login = normalizeLogin(b.guardian_phone);
    if (login.length < 10 || login.length > 15) fail(400, 'Nombor telefon ibu bapa tidak sah.');
    const u = await env.DB.prepare('SELECT id, name, institution_id FROM users WHERE login_id = ?').bind(login).first();
    if (u && u.institution_id !== s.user.institution_id) fail(409, 'Nombor telefon ini milik akaun lain.');
    if (u) {
      guardian = { id: u.id, name: u.name, created: false };
      stmts.push(env.DB.prepare("INSERT OR IGNORE INTO user_roles (user_id, institution_id, role) VALUES (?, ?, 'guardian')").bind(u.id, s.user.institution_id));
    } else {
      const gname = str(b.guardian_name, 80, 'Nama ibu bapa');
      guardian = { id: crypto.randomUUID(), name: gname, created: true };
      stmts.push(
        env.DB.prepare('INSERT INTO users (id, institution_id, name, login_id) VALUES (?, ?, ?, ?)').bind(guardian.id, s.user.institution_id, gname, login),
        env.DB.prepare("INSERT INTO user_roles (user_id, institution_id, role) VALUES (?, ?, 'guardian')").bind(guardian.id, s.user.institution_id),
        env.DB.prepare('INSERT INTO guardian_profiles (user_id, institution_id) VALUES (?, ?)').bind(guardian.id, s.user.institution_id),
        audit(env, s, 'create', 'user', guardian.id),
      );
    }
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO guardian_links (guardian_user_id, student_id, relationship) VALUES (?, ?, ?)').bind(guardian.id, id, ''));
  }
  await env.DB.batch(stmts);
  if (guardian?.created) invite = await issueInvite(env, s, guardian.id, ctx.origin);
  const bills = await ensureBills(env, s.user.institution_id, todayKL(), id);
  return json({ id, guardian, invite, bills_created: bills }, 201);
});

route('GET', '/api/admin/pupils', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const inst = s.user.institution_id;
  const [students, guardians] = await env.DB.batch([
    env.DB.prepare(`SELECT st.id, st.name, st.class_id, c.name AS class_name, st.current_book, st.current_page, st.date_of_birth,
                           st.fee_type, st.fee_amount_sen, st.first_bill_month,
                           (SELECT COALESCE(SUM(amount_sen),0) FROM bills b WHERE b.student_id = st.id AND b.status = 'unpaid') AS owed_sen,
                           (SELECT COUNT(*) FROM bills b WHERE b.student_id = st.id AND b.status = 'unpaid') AS unpaid,
                           (SELECT COUNT(*) FROM bills b WHERE b.student_id = st.id AND b.status = 'pending') AS pending,
                           (SELECT MIN(month) FROM bills b WHERE b.student_id = st.id AND b.status = 'unpaid') AS oldest_unpaid,
                           (SELECT MAX(month) FROM bills b WHERE b.student_id = st.id AND b.status = 'paid') AS last_paid
                      FROM students st JOIN classes c ON c.id = st.class_id
                     WHERE st.institution_id = ? AND st.status = 'active' ORDER BY st.name`).bind(inst),
    env.DB.prepare(`SELECT gl.student_id, u.id, u.name, u.login_id AS phone, gp.email,
                           (SELECT MAX(sent_at) FROM reminders r WHERE r.guardian_user_id = u.id) AS last_reminder,
                           (SELECT result FROM reminders r WHERE r.guardian_user_id = u.id ORDER BY sent_at DESC LIMIT 1) AS last_reminder_result
                      FROM guardian_links gl JOIN users u ON u.id = gl.guardian_user_id LEFT JOIN guardian_profiles gp ON gp.user_id = u.id
                     WHERE u.institution_id = ?`).bind(inst),
  ]);
  const set = await feeSettings(env, inst);
  return json({
    month: monthKL(),
    settings: publicSettings(set),
    students: students.results.map((st) => ({ ...st, guardians: guardians.results.filter((g) => g.student_id === st.id).map(({ student_id, ...g }) => g) })),
  });
});

async function adminStudent(env, s, id) {
  const st = await env.DB.prepare('SELECT st.*, c.name AS class_name FROM students st JOIN classes c ON c.id = st.class_id WHERE st.id = ? AND st.institution_id = ?').bind(String(id), s.user.institution_id).first();
  if (!st) fail(404, 'Pelajar tidak ditemui.');
  return st;
}

route('GET', '/api/admin/students/:id/fees', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const st = await adminStudent(env, s, ctx.params.id);
  const [bills, guardians] = await env.DB.batch([
    env.DB.prepare(`SELECT ${BILL_COLS} FROM bills b JOIN students st ON st.id = b.student_id WHERE b.student_id = ? ORDER BY b.month DESC LIMIT 60`).bind(st.id),
    env.DB.prepare(`SELECT u.id, u.name, u.login_id AS phone, gp.email FROM guardian_links gl JOIN users u ON u.id = gl.guardian_user_id
                    LEFT JOIN guardian_profiles gp ON gp.user_id = u.id WHERE gl.student_id = ?`).bind(st.id),
  ]);
  return json({ student: st, bills: bills.results, guardians: guardians.results, settings: publicSettings(await feeSettings(env, s.user.institution_id)) });
});

route('PUT', '/api/admin/students/:id/fee', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const st = await adminStudent(env, s, ctx.params.id);
  const fee = feeFields(await readJson(ctx.req));
  await env.DB.batch([
    env.DB.prepare('UPDATE students SET fee_type = ?, fee_amount_sen = ?, first_bill_month = ? WHERE id = ?').bind(fee.feeType, fee.feeAmount, fee.firstMonth, st.id),
    audit(env, s, 'update-fee', 'student', st.id),
  ]);
  // Existing bills keep their amounts; new months follow the new setting.
  return json({ ok: true, bills_created: await ensureBills(env, s.user.institution_id, todayKL(), st.id) });
});

route('POST', '/api/admin/bills/:id/waive', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const note = str(b.note, 200, 'Catatan', { required: false });
  const res = await env.DB.batch([
    env.DB.prepare("UPDATE bills SET status = 'waived', note = ? WHERE id = ? AND institution_id = ? AND status = 'unpaid'").bind(note, ctx.params.id, s.user.institution_id),
    audit(env, s, 'waive', 'bill', ctx.params.id),
  ]);
  if (!res[0].meta?.changes) fail(409, 'Hanya bil yang belum dibayar boleh dikecualikan.');
  return json({ ok: true });
});

route('POST', '/api/admin/payments/cash', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const clientId = str(b.client_id, 64, 'client_id');
  const existing = await env.DB.prepare('SELECT id FROM payments WHERE institution_id = ? AND client_id = ?').bind(s.user.institution_id, clientId).first();
  if (existing) return json({ id: existing.id, duplicate: true });
  const st = await adminStudent(env, s, b.student_id);
  const billIds = idList(b.bill_ids);
  const paidOn = validDate(b.paid_on || todayKL(), 'Tarikh bayar');
  const bills = (await env.DB.prepare(`SELECT id, amount_sen FROM bills WHERE id IN (${marks(billIds.length)}) AND student_id = ? AND status IN ('unpaid','pending')`)
    .bind(...billIds, st.id).all()).results;
  if (bills.length !== billIds.length) fail(400, 'Ada bil yang tidak sah atau sudah dibayar.');
  const amount = b.amount ? toSen(b.amount, 'Jumlah') : bills.reduce((a, x) => a + x.amount_sen, 0);
  const g = await env.DB.prepare('SELECT guardian_user_id FROM guardian_links WHERE student_id = ? LIMIT 1').bind(st.id).first();
  const id = crypto.randomUUID(), now = nowIso();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO payments (id, institution_id, guardian_user_id, method, reference, paid_on, amount_sen, status, created_by, decided_by, decided_at, client_id)
                    VALUES (?, ?, ?, 'cash', ?, ?, ?, 'confirmed', ?, ?, ?, ?)`)
      .bind(id, s.user.institution_id, g?.guardian_user_id ?? null, str(b.reference, 40, 'Rujukan', { required: false }) || 'Tunai', paidOn, amount, s.user.id, s.user.id, now, clientId),
    ...billIds.map((bid) => env.DB.prepare('INSERT INTO payment_bills (payment_id, bill_id) VALUES (?, ?)').bind(id, bid)),
    env.DB.prepare(`UPDATE bills SET status = 'paid', paid_at = ? WHERE id IN (${marks(billIds.length)}) AND status IN ('unpaid','pending')`).bind(now, ...billIds),
    audit(env, s, 'cash', 'payment', id),
  ]);
  return json({ id }, 201);
});

// ---- Admin: payment checks ----

route('GET', '/api/admin/payments', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const status = ctx.url.searchParams.get('status') || 'submitted';
  oneOf(status, ['submitted', 'confirmed', 'rejected'], 'Status');
  const [pays, lines] = await env.DB.batch([
    env.DB.prepare(`SELECT p.id, p.method, p.reference, p.paid_on, p.amount_sen, p.status, p.reason, p.created_at, p.decided_at,
                           u.name AS guardian_name, u.login_id AS guardian_phone, d.name AS decided_by_name
                      FROM payments p LEFT JOIN users u ON u.id = p.guardian_user_id LEFT JOIN users d ON d.id = p.decided_by
                     WHERE p.institution_id = ? AND p.status = ? ORDER BY p.created_at ${status === 'submitted' ? 'ASC' : 'DESC'} LIMIT 100`).bind(s.user.institution_id, status),
    env.DB.prepare(`SELECT pb.payment_id, b.id, b.month, b.amount_sen, b.status, st.name AS student_name
                      FROM payment_bills pb JOIN payments p ON p.id = pb.payment_id JOIN bills b ON b.id = pb.bill_id JOIN students st ON st.id = b.student_id
                     WHERE p.institution_id = ? AND p.status = ?`).bind(s.user.institution_id, status),
  ]);
  return json(pays.results.map((p) => {
    const bills = lines.results.filter((l) => l.payment_id === p.id).map(({ payment_id, ...l }) => l);
    return { ...p, bills, bills_total_sen: bills.reduce((a, x) => a + x.amount_sen, 0) };
  }));
});

route('POST', '/api/admin/payments/:id/decide', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const action = oneOf(b.action, ['confirm', 'reject'], 'Tindakan');
  const p = await env.DB.prepare('SELECT id, status FROM payments WHERE id = ? AND institution_id = ?').bind(ctx.params.id, s.user.institution_id).first();
  if (!p) fail(404, 'Bayaran tidak ditemui.');
  if (p.status !== 'submitted') fail(409, 'Bayaran ini sudah disemak.');
  const reason = action === 'reject' ? str(b.reason, 300, 'Sebab') : '';
  const now = nowIso();
  const res = await env.DB.batch([
    env.DB.prepare("UPDATE payments SET status = ?, reason = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'submitted'")
      .bind(action === 'confirm' ? 'confirmed' : 'rejected', reason, s.user.id, now, p.id),
    action === 'confirm'
      ? env.DB.prepare("UPDATE bills SET status = 'paid', paid_at = ? WHERE status = 'pending' AND id IN (SELECT bill_id FROM payment_bills WHERE payment_id = ?)").bind(now, p.id)
      : env.DB.prepare("UPDATE bills SET status = 'unpaid' WHERE status = 'pending' AND id IN (SELECT bill_id FROM payment_bills WHERE payment_id = ?)").bind(p.id),
    audit(env, s, action, 'payment', p.id),
  ]);
  if (!res[0].meta?.changes) fail(409, 'Bayaran ini sudah disemak.');
  return json({ ok: true });
});

// ---- Admin: settings and manual run ----

route('GET', '/api/admin/fee-settings', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const set = await feeSettings(ctx.env, s.user.institution_id);
  return json({ ...publicSettings(set), reminder_days: set.reminder_days, email_on: ctx.env.EMAIL_MODE === 'send' && Boolean(ctx.env.EMAIL && ctx.env.EMAIL_FROM) });
});

route('PUT', '/api/admin/fee-settings', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const accountNo = String(b.account_no ?? '').replace(/[^\d ]/g, '').trim();
  if (accountNo.length > 30) fail(400, 'Nombor akaun tidak sah.');
  const wa = b.admin_whatsapp ? normalizeLogin(b.admin_whatsapp) : '';
  if (wa && (wa.length < 10 || wa.length > 15)) fail(400, 'Nombor WhatsApp admin tidak sah.');
  const v = {
    fee: toSen(b.fee, 'Yuran bulanan', { min: 0 }),
    bill: intIn(b.bill_day, 1, 28, 'Hari bil'),
    due: intIn(b.due_day, 1, 28, 'Hari akhir bayar'),
    rem: intIn(b.reminder_days, 3, 31, 'Selang peringatan'),
  };
  if (v.due < v.bill) fail(400, 'Hari akhir bayar mesti sama atau selepas hari bil.');
  await feeSettings(env, s.user.institution_id);
  await env.DB.batch([
    env.DB.prepare(`UPDATE fee_settings SET fee_sen = ?, bill_day = ?, due_day = ?, reminder_days = ?, bank_name = ?, account_no = ?, account_holder = ?,
                    admin_whatsapp = ?, updated_by = ?, updated_at = ? WHERE institution_id = ?`)
      .bind(v.fee, v.bill, v.due, v.rem, str(b.bank_name, 60, 'Nama bank', { required: false }), accountNo,
        str(b.account_holder, 80, 'Nama pemegang akaun', { required: false }), wa, s.user.id, nowIso(), s.user.institution_id),
    audit(env, s, 'update', 'fee_settings', s.user.institution_id),
  ]);
  return json({ ok: true });
});

route('POST', '/api/admin/bills/run', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const created = await ensureBills(ctx.env, s.user.institution_id);
  await audit(ctx.env, s, 'run', 'bills', String(created)).run();
  return json({ bills_created: created });
});

// ---- Entry ------------------------------------------------------------------

async function handleApi(req, env, url) {
  // Mutating requests must come from this site: same-origin check plus a custom header that a cross-site form can't send.
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.get('origin');
    if ((origin && origin !== url.origin) || req.headers.get('x-halaqah') !== '1') fail(403, 'Permintaan ditolak.');
  }
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    const ctx = { req, env, url, params: m.groups || {}, origin: url.origin, session: await loadSession(req, env) };
    return r.handler(ctx);
  }
  fail(404, 'Tidak ditemui.');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(req, env, url);
      } catch (e) {
        if (e instanceof HttpError) return json({ error: e.message }, e.status);
        console.error(e);
        return json({ error: 'Ralat pelayan. Cuba lagi.' }, 500);
      }
    }
    return env.ASSETS.fetch(req);
  },
  // Daily cron (see wrangler.toml): monthly bills on the bill day and fee reminders.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDaily(env, new Date(event.scheduledTime)).then((r) => console.log(JSON.stringify(r))));
  },
};
