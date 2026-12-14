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

route('POST', '/api/admin/students', async (ctx) => {
  const s = requireRole(ctx, 'admin');
  const { env } = ctx;
  const b = await readJson(ctx.req);
  const cls = await classInInstitution(env, s, b.class_id);
  const book = b.current_book ? oneOf(b.current_book, BOOKS, 'Bahan bacaan') : 'Iqra’ 1';
  const page = b.current_page ? Number(b.current_page) : 1;
  if (!Number.isInteger(page) || page < 1 || page > 604) fail(400, 'Muka surat tidak sah.');
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO students (id, institution_id, class_id, name, current_book, current_page) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, s.user.institution_id, cls.id, str(b.name, 80, 'Nama pelajar'), book, page),
    audit(env, s, 'create', 'student', id),
  ]);
  return json({ id }, 201);
});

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
    const ctx = { req, env, params: m.groups || {}, origin: url.origin, session: await loadSession(req, env) };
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
};
