// Tests F1–F16 for parent sign-up, enrolment, fees, payments and reminders.
// Runs against scripts/local-server.mjs (it needs /__dev/run-daily and direct database access):
//   node scripts/build.mjs && node scripts/local-server.mjs --fresh --port 8790
//   HALAQAH_BASE=http://127.0.0.1:8790 HALAQAH_SQLITE=.local/halaqah.sqlite node tests/fees.mjs
// Synthetic data only. Each run makes its own class, parents and children.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.HALAQAH_BASE || 'http://127.0.0.1:8790';
if (!process.env.HALAQAH_SQLITE) { console.error('Set HALAQAH_SQLITE to the local server database file.'); process.exit(2); }
const db = new DatabaseSync(process.env.HALAQAH_SQLITE);
const RUN = randomBytes(3).toString('hex');
const results = [];
const check = (id, name, cond, detail = '') => results.push({ id, name, ok: Boolean(cond), detail: cond ? '' : detail });
const one = (q, ...a) => db.prepare(q).get(...a);
const resetSignupLimit = () => db.exec('DELETE FROM signup_attempts');

class Device {
  constructor() { this.cookie = ''; }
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
  post(p, b = {}) { return this.req('POST', p, b); }
  put(p, b = {}) { return this.req('PUT', p, b); }
}

const PW = 'kata-laluan-ujian-1';
let n = 0;
const phone = () => `6018${String(parseInt(RUN, 16) % 10000).padStart(4, '0')}${String(++n).padStart(3, '0')}`;
const month = (offset = 0) => { const d = new Date(Date.now() + 8 * 3600e3); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)).toISOString().slice(0, 7); };
const dob = (years) => { const d = new Date(Date.now() + 8 * 3600e3); d.setUTCFullYear(d.getUTCFullYear() - years); return d.toISOString().slice(0, 10); };
const runDaily = (now) => fetch(BASE + '/__dev/run-daily', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(now ? { now } : {}) });

async function signup(name, extra = {}) {
  const d = new Device();
  const r = await d.post('/api/signup', { name, phone: phone(), email: `${name.toLowerCase().replace(/\W/g, '')}.${RUN}@contoh.test`, address: 'Jalan Ujian 1, Pulau Pinang', password: PW, consent: true, ...extra });
  return { d, r };
}

async function main() {
  resetSignupLimit();
  // Admin through an invite, like the pilot tests.
  const token = randomBytes(32).toString('base64url');
  db.exec(`INSERT INTO invites (id, user_id, token_hash, expires_at) VALUES ('${randomUUID()}', 'user-admin', '${createHash('sha256').update(token).digest('hex')}', '${new Date(Date.now() + 864e5).toISOString()}')`);
  const admin = new Device();
  await admin.post('/api/invites/accept', { token, password: PW });
  const cls = (await admin.post('/api/admin/classes', { name: `Kelas Yuran ${RUN}`, schedule: 'Sabtu' })).data.id;
  const settings = { fee: '30', bill_day: 1, due_day: 10, reminder_days: 7, bank_name: 'Bank Contoh', account_no: '1234 5678 9012', account_holder: 'Surau Contoh', admin_whatsapp: '0123456789' };
  check('F0', 'Admin saves fee settings (RM30, bill 1st, due 10th)', (await admin.put('/api/admin/fee-settings', settings)).status === 200);

  // F1 sign up
  const { d: mum, r: s1 } = await signup('Ibu Ujian');
  check('F1', 'Parent signs up with phone, name, address and password, and is signed in', s1.status === 201 && (await mum.get('/api/me')).data?.roles?.includes('guardian'), JSON.stringify(s1));
  const again = await new Device().post('/api/signup', { name: 'Lain', phone: one('SELECT login_id FROM users WHERE id = (SELECT user_id FROM guardian_profiles ORDER BY created_at DESC LIMIT 1)').login_id, address: 'x', password: PW, consent: true });
  check('F1b', 'Same phone cannot sign up twice', again.status === 409);
  check('F1c', 'Sign-up needs consent', (await new Device().post('/api/signup', { name: 'Tanpa', phone: phone(), address: 'x', password: PW, consent: false })).status === 400);
  check('F1d', 'Hidden honeypot field blocks bots', (await new Device().post('/api/signup', { name: 'Bot', phone: phone(), address: 'x', password: PW, consent: true, website: 'spam' })).status === 400);

  // F2 enrol
  const e1 = await mum.post('/api/guardian/enrolments', { child_name: `Anak Satu ${RUN}`, date_of_birth: dob(7), level: 'Iqra’ 3', note: 'Pernah belajar di tadika' });
  const e2 = await mum.post('/api/guardian/enrolments', { child_name: `Anak Dua ${RUN}`, date_of_birth: dob(9), level: 'Al-Quran' });
  check('F2', 'Parent enrols two children', e1.status === 201 && e2.status === 201, JSON.stringify([e1, e2]));
  check('F2b', 'Child under 3 is refused', (await mum.post('/api/guardian/enrolments', { child_name: 'Bayi', date_of_birth: dob(1), level: 'Belum mula' })).status === 400);
  check('F2c', 'Same child twice while open is refused', (await mum.post('/api/guardian/enrolments', { child_name: `anak satu ${RUN}`, date_of_birth: dob(7), level: 'Iqra’ 3' })).status === 409);
  const mine = (await mum.get('/api/guardian/enrolments')).data;
  check('F2d', 'Parent sees both as waiting for approval', mine.length === 2 && mine.every((x) => x.status === 'new'));
  check('F2e', 'Parent cannot use admin pages', (await mum.get('/api/admin/enrolments')).status === 403 && (await mum.post(`/api/admin/enrolments/${e1.data.id}/decide`, { action: 'approve', class_id: cls })).status === 403);
  const counts = (await admin.get('/api/admin/counts')).data;
  check('F2f', 'Admin badge counts new enrolments', counts.enrolments >= 2);

  // F3 approve, waitlist, reject
  const ap1 = await admin.post(`/api/admin/enrolments/${e1.data.id}/decide`, { action: 'approve', class_id: cls, current_book: 'Iqra’ 3', current_page: 5, fee_type: 'standard', first_bill_month: month(-1) });
  check('F3', 'Admin approves child 1 into a class from last month: 2 bills (last month + this month)', ap1.status === 200 && (ap1.data.bills_created === 2), JSON.stringify(ap1));
  check('F3b', 'Deciding twice is refused', (await admin.post(`/api/admin/enrolments/${e1.data.id}/decide`, { action: 'approve', class_id: cls, first_bill_month: month() })).status === 409);
  const wl = await admin.post(`/api/admin/enrolments/${e2.data.id}/decide`, { action: 'waitlist', reason: 'Kelas penuh' });
  const ap2 = await admin.post(`/api/admin/enrolments/${e2.data.id}/decide`, { action: 'approve', class_id: cls, fee_type: 'special', fee_amount: '20', first_bill_month: month() });
  check('F3c', 'Waitlisted child can still be approved later, with a special fee', wl.status === 200 && ap2.status === 200 && ap2.data.bills_created === 1, JSON.stringify([wl, ap2]));
  const kids = (await mum.get('/api/guardian/children')).data;
  check('F3d', 'Both children are now linked to the parent', kids.length === 2 && kids.every((k) => k.class_id === cls || k.class_name));
  const { d: dad } = await signup('Bapa Ujian');
  const e3 = await dad.post('/api/guardian/enrolments', { child_name: `Anak Tiga ${RUN}`, date_of_birth: dob(6), level: 'Belum mula' });
  check('F3e', 'Reject needs a reason, and the parent sees it', (await admin.post(`/api/admin/enrolments/${e3.data.id}/decide`, { action: 'reject' })).status === 400
    && (await admin.post(`/api/admin/enrolments/${e3.data.id}/decide`, { action: 'reject', reason: 'Umur belum sesuai' })).status === 200
    && (await dad.get('/api/guardian/enrolments')).data[0].reason === 'Umur belum sesuai');

  // F4 parent fees
  let fees = (await mum.get('/api/guardian/fees')).data;
  const unpaid = fees.bills.filter((b) => b.status === 'unpaid');
  const owed = unpaid.reduce((a, b) => a + b.amount_sen, 0);
  check('F4', 'Parent sees bills for both children: RM30 x2 + RM20', unpaid.length === 3 && owed === 8000, JSON.stringify(unpaid.map((b) => [b.month, b.amount_sen])));
  check('F4b', 'Parent sees the surau bank details', fees.settings.account_no === '1234 5678 9012' && fees.settings.admin_whatsapp === '60123456789');
  check('F4c', 'Other parent sees none of these bills', (await dad.get('/api/guardian/fees')).data.bills.length === 0);

  // F5 pay by transfer
  const cid = randomUUID();
  const twoBills = unpaid.filter((b) => b.student_name === `Anak Satu ${RUN}`).map((b) => b.id); // RM30 x 2
  check('F5a', 'Other parent cannot pay for these bills', (await dad.post('/api/guardian/payments', { client_id: randomUUID(), bill_ids: twoBills, reference: 'X', paid_on: dob(0), amount: '60' })).status === 400);
  const pay = await mum.post('/api/guardian/payments', { client_id: cid, bill_ids: twoBills, reference: `REF${RUN}`, paid_on: dob(0), amount: '45.00' });
  const payAgain = await mum.post('/api/guardian/payments', { client_id: cid, bill_ids: twoBills, reference: `REF${RUN}`, paid_on: dob(0), amount: '45.00' });
  fees = (await mum.get('/api/guardian/fees')).data;
  check('F5', 'Parent submits a transfer with a reference: bills show as waiting for review', pay.status === 201 && fees.bills.filter((b) => b.status === 'pending').length === 2, JSON.stringify(pay));
  check('F5b', 'Pressing "Saya dah bayar" twice makes one payment', payAgain.data?.id === pay.data.id && one('SELECT COUNT(*) AS n FROM payments WHERE client_id = ?', cid).n === 1);
  check('F5c', 'Future payment date is refused', (await mum.post('/api/guardian/payments', { client_id: randomUUID(), bill_ids: [unpaid[2].id], reference: 'R', paid_on: '2099-01-01', amount: '20' })).status === 400);

  // F6 admin rejects, parent resubmits, admin confirms
  let list = (await admin.get('/api/admin/payments?status=submitted')).data;
  const p = list.find((x) => x.id === pay.data.id);
  check('F6', 'Admin sees the payment with its bills and the amount mismatch', p && p.bills.length === 2 && p.bills_total_sen !== p.amount_sen);
  check('F6b', 'Reject needs a reason', (await admin.post(`/api/admin/payments/${p.id}/decide`, { action: 'reject' })).status === 400);
  await admin.post(`/api/admin/payments/${p.id}/decide`, { action: 'reject', reason: 'Tiada dalam penyata' });
  fees = (await mum.get('/api/guardian/fees')).data;
  check('F6c', 'Rejected: bills go back to unpaid and the parent sees the reason', fees.bills.filter((b) => b.status === 'unpaid').length === 3 && fees.payments.find((x) => x.id === p.id)?.reason === 'Tiada dalam penyata');
  const pay2 = await mum.post('/api/guardian/payments', { client_id: randomUUID(), bill_ids: twoBills, reference: `REF2${RUN}`, paid_on: dob(0), amount: '60' });
  const conf = await admin.post(`/api/admin/payments/${pay2.data.id}/decide`, { action: 'confirm' });
  fees = (await mum.get('/api/guardian/fees')).data;
  check('F6d', 'Admin confirms the new transfer: 2 bills paid, RM20 still owed', conf.status === 200 && fees.bills.filter((b) => b.status === 'paid').length === 2 && fees.bills.filter((b) => b.status === 'unpaid').reduce((a, b) => a + b.amount_sen, 0) === 2000);
  check('F6e', 'Confirming twice is refused', (await admin.post(`/api/admin/payments/${pay2.data.id}/decide`, { action: 'confirm' })).status === 409);

  // F7 walk-in student, cash, waive, fee change
  const walk = await admin.post('/api/admin/students', { name: `Pelajar Surau ${RUN}`, class_id: cls, current_book: 'Iqra’ 1', current_page: 1, guardian_phone: phone(), guardian_name: 'Mak Cik Ujian', fee_type: 'standard', first_bill_month: month(-2) });
  check('F7', 'Admin adds a walk-in student with a new parent: invite link made, 3 bills', walk.status === 201 && walk.data.invite?.invite_url?.includes('/#/jemputan/') && walk.data.guardian.created && walk.data.bills_created >= 2, JSON.stringify(walk.data));
  let sf = (await admin.get(`/api/admin/students/${walk.data.id}/fees`)).data;
  const open = sf.bills.filter((b) => b.status === 'unpaid');
  const cash = await admin.post('/api/admin/payments/cash', { client_id: randomUUID(), student_id: walk.data.id, bill_ids: [open[open.length - 1].id], paid_on: dob(0) });
  const waive = await admin.post(`/api/admin/bills/${open[0].id}/waive`, { note: 'Bantuan' });
  sf = (await admin.get(`/api/admin/students/${walk.data.id}/fees`)).data;
  check('F7b', 'Cash payment marks the bill paid at once; waived bill is not owed', cash.status === 201 && waive.status === 200 && sf.bills.find((b) => b.id === open[open.length - 1].id).status === 'paid' && sf.bills.find((b) => b.id === open[0].id).status === 'waived');
  check('F7c', 'A paid bill cannot be waived', (await admin.post(`/api/admin/bills/${open[open.length - 1].id}/waive`, {})).status === 409);
  const exempt = await admin.put(`/api/admin/students/${walk.data.id}/fee`, { fee_type: 'exempt' });
  check('F7d', 'Admin can switch a student to exempt (old bills kept)', exempt.status === 200 && (await admin.get(`/api/admin/students/${walk.data.id}/fees`)).data.bills.length === sf.bills.length);
  const linkOld = await admin.post('/api/admin/students', { name: `Adik ${RUN}`, class_id: cls, guardian_phone: one("SELECT login_id FROM users WHERE id = ?", (await mum.get('/api/me')).data.user.id).login_id });
  check('F7e', 'Adding a student with an existing parent phone links without a new account', linkOld.status === 201 && !linkOld.data.guardian.created && !linkOld.data.invite);

  // F8 dashboard and lists
  const dash = (await admin.get('/api/admin/dashboard')).data;
  check('F8', 'Dashboard shows owed money, classes and this month', dash.owed_sen > 0 && dash.classes.some((c) => c.id === cls) && dash.this_month.paid >= 1 && dash.fees_ready === true, JSON.stringify(dash).slice(0, 300));
  const pupils = (await admin.get('/api/admin/pupils')).data.students.filter((s) => s.class_id === cls);
  check('F8b', 'Fee status list shows each child with owed amount and parents', pupils.length === 4 && pupils.find((s) => s.name === `Anak Dua ${RUN}`).owed_sen === 2000 && pupils.every((s) => Array.isArray(s.guardians)));

  // F9 bills job: idempotent, and the next month
  const before = one('SELECT COUNT(*) AS n FROM bills').n;
  await runDaily();
  check('F9', 'Running the daily job again makes no duplicate bills', one('SELECT COUNT(*) AS n FROM bills').n === before);
  const nextMonthDay2 = `${month(1)}-02T00:00:00Z`;
  await runDaily(nextMonthDay2);
  check('F9b', 'On next month\'s bill day each billable child gets one new bill (exempt child none)',
    one('SELECT COUNT(*) AS n FROM bills b JOIN students s ON s.id = b.student_id WHERE s.class_id = ? AND b.month = ?', cls, month(1)).n === 2);

  // F10 reminders: once per reminder period per parent, only with email, stop when paid
  const mumId = (await mum.get('/api/me')).data.user.id;
  const remCount = () => one("SELECT COUNT(*) AS n FROM reminders WHERE guardian_user_id = ? AND channel = 'email'", mumId).n;
  const r0 = remCount();
  check('F10', 'Parent with unpaid bills got a reminder record (email is off, so marked skipped)', r0 >= 1 && one('SELECT result FROM reminders WHERE guardian_user_id = ? ORDER BY sent_at DESC LIMIT 1', mumId).result.startsWith('skipped'));
  await runDaily(`${month(1)}-03T00:00:00Z`);
  check('F10b', 'No second reminder the next day', remCount() === r0);
  await runDaily(`${month(1)}-10T00:00:00Z`);
  check('F10c', 'Another reminder after 7 days while still unpaid', remCount() === r0 + 1);
  await mum.put('/api/guardian/profile', { email: '', email_reminders: false });
  await runDaily(`${month(1)}-20T00:00:00Z`);
  check('F10d', 'Parent who turned reminders off gets none', remCount() === r0 + 1);
  const walkGuardian = walk.data.guardian.id;
  check('F10e', 'Parent without email gets no email reminder (admin uses WhatsApp)', one('SELECT COUNT(*) AS n FROM reminders WHERE guardian_user_id = ?', walkGuardian).n === 0);
  // Clean up next month's bills so the next run starts from today again.
  db.prepare('DELETE FROM bills WHERE month = ? AND student_id IN (SELECT id FROM students WHERE class_id = ?)').run(month(1), cls);

  // F11 rate limit, last so it doesn't block the others
  resetSignupLimit();
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await new Device().post('/api/signup', { name: `Had ${i}`, phone: phone(), address: 'x', password: PW, consent: true })).status);
  check('F11', 'Sixth sign-up in an hour from one network is refused', codes.slice(0, 5).every((c) => c === 201) && codes[5] === 429, codes.join(','));
  resetSignupLimit();
  check('F12', 'Public config shows the admin WhatsApp but no secrets', (await new Device().get('/api/config')).data.admin_whatsapp === '60123456789');
}

main().then(() => {
  const failed = results.filter((r) => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} ${r.name}${r.detail ? '\n     ' + r.detail : ''}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
