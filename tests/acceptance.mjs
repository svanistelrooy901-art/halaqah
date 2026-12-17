// Acceptance tests AT1–AT12 for the Halaqah pilot, run against a local `wrangler dev` with seeded synthetic data.
//   npm run db:migrate && npm run db:seed   (once, on a fresh local D1)
//   npm run dev                              (in another terminal)
//   npm test
// Each run creates its own classes, students and users, so it can be repeated on the same local database.
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const BASE = process.env.HALAQAH_BASE || 'http://127.0.0.1:8787';
const RUN = randomBytes(3).toString('hex');
const results = [];
const check = (id, name, cond, detail = '') => { results.push({ id, name, ok: Boolean(cond), detail }); };

// HALAQAH_SQLITE=<file> points at the database of scripts/local-server.mjs instead of wrangler's local D1.
const sqliteDb = process.env.HALAQAH_SQLITE ? new (await import('node:sqlite')).DatabaseSync(process.env.HALAQAH_SQLITE) : null;
function sql(command) {
  if (sqliteDb) { sqliteDb.exec(command); return; }
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--command', command], { stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
}
function makeInviteSql(userId, { expired = false } = {}) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('hex');
  const exp = new Date(Date.now() + (expired ? -1 : 7) * 864e5).toISOString();
  return { token, sql: `INSERT INTO invites (id, user_id, token_hash, expires_at) VALUES ('${randomUUID()}', '${userId}', '${hash}', '${exp}');` };
}

// A "device": its own cookie jar.
class Device {
  constructor(name) { this.name = name; this.cookie = ''; }
  async req(method, path, body, headers = {}) {
    const h = { 'x-halaqah': '1', ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) { const v = set.match(/hq_session=([^;]*)/)?.[1]; this.cookie = v ? `hq_session=${v}` : ''; }
    let data = null; try { data = await res.json(); } catch {}
    return { status: res.status, data };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}, h) { return this.req('POST', p, b, h); }
  put(p, b = {}) { return this.req('PUT', p, b); }
  async acceptInvite(url, password) { const token = url.split('/jemputan/')[1]; return this.post('/api/invites/accept', { token, password }); }
  login(login_id, password) { return this.post('/api/login', { login_id, password }); }
}

const PW = 'kata-laluan-ujian-1';
const phone = (n) => `6019${RUN.replace(/\D/g, '').padEnd(3, '7').slice(0, 3)}${String(n).padStart(4, '0')}${Math.floor(Math.random() * 9)}`;

async function main() {
  // --- Setup: admin signs in through an invite, builds the pilot class. ---
  const adminInv = makeInviteSql('user-admin');
  sql(adminInv.sql);
  const admin = new Device('admin');
  check('setup', 'Admin accepts invite and signs in', (await admin.post('/api/invites/accept', { token: adminInv.token, password: PW })).status === 200);

  const cx = (await admin.post('/api/admin/classes', { name: `Kelas X ${RUN}`, schedule: 'Selasa' })).data.id;
  const cy = (await admin.post('/api/admin/classes', { name: `Kelas Y ${RUN}`, schedule: 'Rabu' })).data.id;
  const sA = (await admin.post('/api/admin/students', { name: `Pelajar A ${RUN}`, class_id: cx, current_book: 'Iqra’ 4', current_page: 13 })).data.id;
  const sB = (await admin.post('/api/admin/students', { name: `Pelajar B ${RUN}`, class_id: cx })).data.id;
  const sC = (await admin.post('/api/admin/students', { name: `Pelajar C ${RUN}`, class_id: cy })).data.id;
  const users = {};
  for (const [k, role, n] of [['t1', 'teacher', 1], ['t2', 'teacher', 2], ['g1', 'guardian', 3], ['g2', 'guardian', 4]]) {
    const login = phone(n);
    const r = await admin.post('/api/admin/users', { name: `${k} ${RUN}`, login_id: login, role });
    users[k] = { ...r.data, login };
  }
  check('setup', 'Admin creates teacher and guardian accounts with invite links', Object.values(users).every((u) => u.invite_url?.includes('/#/jemputan/')));
  await admin.post('/api/admin/class-teachers', { class_id: cx, user_id: users.t1.id });
  await admin.post('/api/admin/class-teachers', { class_id: cy, user_id: users.t2.id });
  await admin.post('/api/admin/guardian-links', { student_id: sA, user_id: users.g1.id, relationship: 'Ibu' });
  await admin.post('/api/admin/guardian-links', { student_id: sC, user_id: users.g2.id });

  const t1Phone = new Device('t1-phone'), t1Laptop = new Device('t1-laptop'), t2 = new Device('t2'), g1 = new Device('g1'), g2 = new Device('g2');
  await t1Phone.acceptInvite(users.t1.invite_url, PW);
  await t2.acceptInvite(users.t2.invite_url, PW);
  await g1.acceptInvite(users.g1.invite_url, PW);
  await g2.acceptInvite(users.g2.invite_url, PW);
  check('setup', 'Everyone signs in from their own invite', [t1Phone, t2, g1, g2].every((d) => d.cookie));

  // --- AT1: saved on the phone, survives refresh, visible across devices. ---
  const rec = { student_id: sA, client_id: randomUUID(), book: 'Iqra’ 4', page: 14, assessment: 'Lancar', focus: ['Makhraj'], next: 'Sambung', tajwid_on: true, topic: 'Izhar', mastery: 'Kenal hukum', note: '' };
  const saved = await t1Phone.post('/api/records', rec);
  check('AT1', 'Teacher saves a record from the phone', saved.status === 201, JSON.stringify(saved.data).slice(0, 120));
  const again = await t1Phone.get(`/api/students/${sA}/records`);
  check('AT1', 'Record is there after a refresh (new request, same device)', again.data?.records?.[0]?.id === saved.data.record.id);
  await t1Laptop.login(users.t1.login, PW);
  check('AT1', "Same teacher sees it on a second device", (await t1Laptop.get(`/api/students/${sA}/records`)).data?.records?.[0]?.id === saved.data.record.id);
  const gRecs = await g1.get(`/api/students/${sA}/records`);
  check('AT1', "Guardian sees the child's update on their own device", gRecs.data?.records?.[0]?.summary?.includes('Lancar'), gRecs.data?.records?.[0]?.summary);

  // --- AT2: double tap on Simpan makes one record. ---
  const dup = await t1Phone.post('/api/records', rec);
  const count = (await t1Phone.get(`/api/students/${sA}/records`)).data.records.length;
  check('AT2', 'Repeated save with the same client_id creates one record', dup.data?.duplicate === true && count === 1, `count=${count}`);

  // --- AT3: reading position carried forward (assessment is never stored on the student). ---
  const cls = await t1Phone.get(`/api/classes/${cx}/students`);
  const a = cls.data.students.find((s) => s.id === sA);
  check('AT3', 'Reading position moves to the saved page', a.current_book === 'Iqra’ 4' && a.current_page === 14, `${a.current_book} ${a.current_page}`);
  check('AT3', 'Student row carries no assessment forward', !('assessment' in a));

  // --- AT4: old records keep their labels after a template change. ---
  const tpl = (await admin.get('/api/template')).data;
  await admin.put('/api/admin/template', { ...tpl, statuses: ['Cemerlang', 'Perlu bimbingan'] });
  const old = (await g1.get(`/api/students/${sA}/records`)).data.records[0];
  check('AT4', 'Old record still shows "Lancar" after the label was removed', old.assessment === 'Lancar');
  const rejected = await t1Phone.post('/api/records', { ...rec, client_id: randomUUID(), student_id: sB });
  const accepted = await t1Phone.post('/api/records', { ...rec, client_id: randomUUID(), student_id: sB, assessment: 'Cemerlang' });
  check('AT4', 'New saves follow the new template', rejected.status === 400 && accepted.status === 201, `${rejected.status}/${accepted.status}`);
  await admin.put('/api/admin/template', { focus: tpl.focus, tajwid: tpl.tajwid, note: tpl.note, statuses: tpl.statuses, topics: tpl.topics });

  // --- AT5: teachers only reach their assigned classes. ---
  const t1Classes = (await t1Phone.get('/api/classes')).data.map((c) => c.id);
  check('AT5', 'Teacher class list holds only the assigned class', t1Classes.includes(cx) && !t1Classes.includes(cy));
  check('AT5', "Other class's roster is refused", (await t1Phone.get(`/api/classes/${cy}/students`)).status === 404);
  check('AT5', "Other class's student records are refused by direct ID", (await t1Phone.get(`/api/students/${sC}/records`)).status === 404);
  check('AT5', "Writing a record for another class's student is refused", (await t1Phone.post('/api/records', { ...rec, client_id: randomUUID(), student_id: sC })).status === 404);
  check('AT5', "Marking attendance in another class is refused", (await t1Phone.post('/api/attendance', { student_id: sC, status: 'Hadir' })).status === 404);
  check('AT5', 'Own class attendance works', (await t1Phone.post('/api/attendance', { student_id: sA, status: 'Hadir' })).status === 200);

  // --- AT6: guardians only see linked children. ---
  const kids = (await g1.get('/api/guardian/children')).data.map((c) => c.id);
  check('AT6', 'Guardian child list holds only the linked child', kids.length === 1 && kids[0] === sA);
  check('AT6', 'Classmate in the same class is refused', (await g1.get(`/api/students/${sB}/records`)).status === 404);
  check('AT6', "Another guardian's child is refused", (await g1.get(`/api/students/${sC}/records`)).status === 404);
  check('AT6', 'Class roster is refused for a guardian', (await g1.get(`/api/classes/${cx}/students`)).status === 404);
  check('AT6', 'Guardian cannot write records', (await g1.post('/api/records', { ...rec, client_id: randomUUID() })).status === 403);

  // --- AT7: only admin changes roster, assignments, links and templates. ---
  check('AT7', 'Teacher cannot create a class', (await t1Phone.post('/api/admin/classes', { name: 'X' })).status === 403);
  check('AT7', 'Teacher cannot assign themself to a class', (await t1Phone.post('/api/admin/class-teachers', { class_id: cy, user_id: users.t1.id })).status === 403);
  check('AT7', 'Guardian cannot link themself to a child', (await g1.post('/api/admin/guardian-links', { student_id: sC, user_id: users.g1.id })).status === 403);
  check('AT7', 'Teacher cannot change the template', (await t1Phone.put('/api/admin/template', tpl)).status === 403);
  check('AT7', 'Guardian cannot read the admin state', (await g1.get('/api/admin/state')).status === 403);
  check('AT7', 'Teacher cannot create users', (await t1Phone.post('/api/admin/users', { name: 'x', login_id: phone(9), role: 'admin' })).status === 403);

  // --- AT8: the browser can't claim a role. ---
  check('AT8', 'Role sent in headers/body is ignored', (await g1.req('GET', '/api/admin/state', undefined, { 'x-role': 'admin', cookie: `${g1.cookie}; role=admin` })).status === 403);
  check('AT8', 'Writes without the app header are refused', (await t1Phone.req('POST', '/api/attendance', { student_id: sA, status: 'Hadir' }, { 'x-halaqah': '0' })).status === 403);
  check('AT8', 'Writes from another site are refused', (await t1Phone.req('POST', '/api/attendance', { student_id: sA, status: 'Hadir' }, { origin: 'https://evil.example' })).status === 403);
  const realApp = readFileSync('public/app.js', 'utf8'), realHtml = readFileSync('public/index.html', 'utf8');
  check('AT8', 'Real app has no demo role switcher', !realHtml.includes('Tukar paparan') && !realHtml.includes('demo-pill') && !realApp.includes("'halaqah-demo-v1'"));

  // --- AT9: institutions are isolated. ---
  const inst2 = `inst-test-${RUN}`, cls2 = `class-${RUN}`, stu2 = `stu-${RUN}`, adm2 = `adm-${RUN}`;
  const inv2 = makeInviteSql(adm2);
  sql(`INSERT INTO institutions (id, name, slug) VALUES ('${inst2}', 'Surau Ujian ${RUN}', 'ujian-${RUN}');
       INSERT INTO templates (institution_id, version, config) VALUES ('${inst2}', 1, '{"focus":true,"tajwid":true,"note":true,"statuses":["Lancar"],"topics":["Izhar"]}');
       INSERT INTO classes (id, institution_id, name) VALUES ('${cls2}', '${inst2}', 'Kelas Lain');
       INSERT INTO students (id, institution_id, class_id, name) VALUES ('${stu2}', '${inst2}', '${cls2}', 'Pelajar Lain');
       INSERT INTO users (id, institution_id, name, login_id) VALUES ('${adm2}', '${inst2}', 'Admin Lain', '${phone(8)}');
       INSERT INTO user_roles (user_id, institution_id, role) VALUES ('${adm2}', '${inst2}', 'admin');
       ${inv2.sql}`);
  const other = new Device('other-admin');
  await other.post('/api/invites/accept', { token: inv2.token, password: PW });
  const otherState = (await other.get('/api/admin/state')).data;
  check('AT9', "Other institution's admin sees none of this surau's students", otherState.students.length === 1 && otherState.students[0].id === stu2);
  check('AT9', "Other institution's admin can't open this surau's student", (await other.get(`/api/students/${sA}/records`)).status === 404);
  check('AT9', "This surau's admin can't open the other student", (await admin.get(`/api/students/${stu2}/records`)).status === 404);
  check('AT9', "Admin can't assign a teacher to the other surau's class", (await admin.post('/api/admin/class-teachers', { class_id: cls2, user_id: users.t1.id })).status === 400);

  // --- AT10: sessions and invites end properly. ---
  check('AT10', 'Used invite link no longer works', (await new Device('x').acceptInvite(users.g1.invite_url, PW)).status === 400);
  const expired = makeInviteSql(users.g2.id, { expired: true }); sql(expired.sql);
  check('AT10', 'Expired invite link does not work', (await new Device('y').post('/api/invites/accept', { token: expired.token, password: PW })).status === 400);
  await t1Laptop.post('/api/logout');
  const laptopCookieAfter = t1Laptop.cookie;
  check('AT10', 'Sign-out ends the session', (await t1Laptop.get('/api/me')).status === 401 && !laptopCookieAfter);
  check('AT10', 'Other devices stay signed in after one signs out', (await t1Phone.get('/api/me')).status === 200);
  await admin.post(`/api/admin/users/${users.t2.id}/status`, { status: 'disabled' });
  check('AT10', 'Disabled account loses access at once', (await t2.get('/api/classes')).status === 401);
  check('AT10', 'Disabled account cannot sign in', (await new Device('z').login(users.t2.login, PW)).status === 401);
  const reissue = await admin.post(`/api/admin/users/${users.g2.id}/invite`);
  const oldInvite = await new Device('w').acceptInvite(users.g2.invite_url, PW);
  check('AT10', 'A new invite cancels the old one', reissue.status === 200 && oldInvite.status === 400);
  const victim = phone(7); await admin.post('/api/admin/users', { name: `lock ${RUN}`, login_id: victim, role: 'guardian' });
  const brute = new Device('brute'); let last;
  for (let i = 0; i < 11; i++) last = await brute.login(victim, 'salah-salah');
  check('AT10', 'Repeated wrong passwords are slowed down (locked 15 min)', last.status === 429);

  // --- AT11: demo and real stay apart. ---
  const demoApp = readFileSync('dist/app.js', 'utf8');
  check('AT11', 'Demo never calls the API', !demoApp.includes('/api/') && !demoApp.includes('fetch('));
  check('AT11', 'Real app does not ship the demo code', !realApp.includes('names=[') && !realApp.includes('seed()'));

  // --- AT12: synthetic data only. ---
  const seed = readFileSync('seed/synthetic.sql', 'utf8');
  check('AT12', 'Seed file is marked synthetic and uses the 6010 test number range', seed.includes('Synthetic data only') && [...seed.matchAll(/'(60\d+)'/g)].every((m) => m[1].startsWith('6010')));

  // --- Report ---
  let pass = 0;
  for (const r of results) { if (r.ok) pass++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(5)} ${r.name}${!r.ok && r.detail ? `  [${r.detail}]` : ''}`); }
  console.log(`\n${pass}/${results.length} passed`);
  process.exit(pass === results.length ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
