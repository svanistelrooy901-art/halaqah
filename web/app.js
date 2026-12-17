'use strict';
// Halaqah pilot app. Talks to the Worker API; every access rule is enforced on the server.
// No demo role switcher here: the views offered are only the roles on the signed-in account.

const $ = (s) => document.querySelector(s), app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => (window.feather && feather.icons[name] ? feather.icons[name].toSvg({ width: 18, height: 18, 'stroke-width': 1.6 }) : '');
const initials = (n) => String(n).split(' ').slice(0, 2).map((s) => s[0] || '').join('');
const BOOKS = ['Iqra’ 1', 'Iqra’ 2', 'Iqra’ 3', 'Iqra’ 4', 'Iqra’ 5', 'Iqra’ 6', 'Al-Quran'];
const SURAH = ['Al-Fatihah', 'Al-Baqarah', 'Ali Imran', 'An-Nisa’', 'Al-Ma’idah', 'Al-Ikhlas', 'Al-Falaq', 'An-Nas'];
const ROLE_LABEL = { teacher: 'Cikgu', guardian: 'Ibu bapa', admin: 'Admin' };
const fmtDate = (iso) => new Date(iso + 'T00:00:00+08:00').toLocaleDateString('ms-MY', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' });
const todayLabel = () => new Date().toLocaleDateString('ms-MY', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' });

let me = null, role = null, view = null, toastTimer;
const state = { classId: null, students: [], today: null, selected: null, template: null, child: null, admin: null, lastInvite: null };

function notify(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 4000); }

async function api(path, { method = 'GET', body } = {}) {
  const opts = { method, credentials: 'same-origin', headers: { 'x-halaqah': '1' } };
  if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(path, opts); } catch { const e = new Error('Tiada sambungan internet. Cuba lagi.'); e.offline = true; throw e; }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login' && path !== '/api/me') { me = null; route('#/masuk'); }
  if (!res.ok) { const e = new Error(data.error || 'Ralat. Cuba lagi.'); e.status = res.status; throw e; }
  return data;
}

// ---- Drafts: kept on this device per user + student, with a client_id so a retried save never duplicates.
const draftKey = (sid) => `halaqah-draft:${me.user.id}:${sid}`;
const getDraft = (sid) => { try { return JSON.parse(localStorage.getItem(draftKey(sid))) || null; } catch { return null; } };
const putDraft = (sid, d) => { try { localStorage.setItem(draftKey(sid), JSON.stringify(d)); return true; } catch { return false; } };
const dropDraft = (sid) => { try { localStorage.removeItem(draftKey(sid)); } catch {} };
function clearAllDrafts() { try { Object.keys(localStorage).filter((k) => k.startsWith('halaqah-draft:')).forEach((k) => localStorage.removeItem(k)); } catch {} }
const newClientId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

// ---- Shell ------------------------------------------------------------------

const MENUS = {
  teacher: [['class', 'book-open', 'Kelas hari ini'], ['attendance', 'check-square', 'Kehadiran'], ['reports', 'bar-chart-2', 'Rekod pembelajaran']],
  guardian: [['progress', 'activity', 'Perkembangan anak'], ['children', 'user-plus', 'Anak saya'], ['fees', 'credit-card', 'Yuran']],
  admin: [['dashboard', 'grid', 'Ringkasan'], ['enrol', 'inbox', 'Pendaftaran'], ['pupils', 'users', 'Pelajar'], ['feesAdmin', 'credit-card', 'Yuran'], ['more', 'more-horizontal', 'Lagi']],
};

function shell() {
  document.body.classList.toggle('signed-out', !me);
  $('#footer-note').textContent = me ? me.institution.name : '';
  if (!me) { $('#navigation').innerHTML = ''; $('#header-tabs').innerHTML = ''; $('#header-right').innerHTML = ''; return; }
  const menu = MENUS[role];
  const parentOf = { pupil: 'pupils', pay: 'fees', ...Object.fromEntries(MORE_VIEWS.map((v) => [v, 'more'])) };
  const on = (id) => view === id || parentOf[view] === id;
  $('#navigation').innerHTML = menu.map(([id, ic, label]) => `<button class="nav-item ${on(id) ? 'active' : ''}" data-view="${id}" title="${label}" aria-label="${label}" ${on(id) ? 'aria-current="page"' : ''}>${icon(ic)}<span class="nav-text">${label}</span></button>`).join('');
  $('#header-tabs').innerHTML = menu.map(([id, , label]) => `<button class="header-tab ${on(id) ? 'active' : ''}" data-view="${id}">${label}</button>`).join('');
  const roleSelect = me.roles.length > 1 ? `<label class="sr-only" for="role">Paparan</label><select id="role">${me.roles.map((r) => `<option value="${r}" ${r === role ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select>` : '';
  $('#header-right').innerHTML = `${roleSelect}<div class="header-person"><span class="avatar">${esc(initials(me.user.name))}</span><div>${esc(me.user.name)}<small>${ROLE_LABEL[role]}</small></div></div><button class="logout" id="logout">${icon('log-out')} Keluar</button>`;
  $('#rail-heading').innerHTML = icon(role === 'teacher' ? 'book-open' : role === 'guardian' ? 'heart' : 'layers');
  document.querySelectorAll('[data-view]').forEach((b) => (b.onclick = () => go(b.dataset.view)));
  if ($('#role')) $('#role').onchange = (e) => { role = e.target.value; go(MENUS[role][0][0]); };
  $('#logout').onclick = async () => { try { await api('/api/logout', { method: 'POST', body: {} }); } catch {} clearAllDrafts(); me = null; route('#/masuk'); };
}

function heading(title, sub) { return `<div class="page-title"><div><p class="subtitle">${sub}</p><h1>${esc(title)}</h1></div><div class="date">${icon('calendar')} ${todayLabel()}</div></div>`; }

async function go(v) {
  view = v; closeSheet(); shell(); window.scrollTo(0, 0);
  if (role === 'admin') refreshBadges();
  const views = { class: teacherClass, attendance: teacherAttendance, reports: teacherReports, progress: guardianProgress, children: guardianChildren, fees: guardianFees, pay: guardianPay,
    dashboard: adminDashboard, enrol: adminEnrolments, pupils: adminPupils, pupil: adminPupil, feesAdmin: adminFees, more: adminMore, classes: adminStudents, people: adminPeople, template: adminTemplate, feeSettings: adminFeeSettings };
  try { await views[v](); } catch (e) { if (e.status !== 401) app.innerHTML = `<div class="notice">${esc(e.message)}</div>`; }
  app.classList.remove('view-enter'); void app.offsetWidth; app.classList.add('view-enter');
}

// ---- Sign in & invite -----------------------------------------------------

function loginView() {
  shell();
  app.innerHTML = `<section class="card auth-card"><p class="subtitle">Halaqah Al-Quran As-Sa’adah</p><h1>Log masuk</h1><form id="login-form"><div class="field"><label for="login_id">Nombor telefon</label><input id="login_id" name="login_id" type="tel" autocomplete="username" inputmode="tel" placeholder="012-345 6789" required></div><div class="field"><label for="password">Kata laluan</label><input id="password" name="password" type="password" autocomplete="current-password" required></div><button class="primary" type="submit">Masuk</button></form><p class="subtitle center">Ibu bapa baharu? <a href="#/daftar">Daftar akaun</a></p><p class="subtitle center" id="forgot">Lupa kata laluan? Minta admin hantar pautan baharu.</p></section>`;
  loadConfig().then((c) => { if (c.admin_whatsapp && $('#forgot')) $('#forgot').innerHTML = `Lupa kata laluan? <a target="_blank" rel="noopener" href="${esc(waLink(c.admin_whatsapp, 'Assalamualaikum admin. Saya lupa kata laluan Halaqah. Boleh hantar pautan baharu?'))}">WhatsApp admin</a>`; });
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    try { await api('/api/login', { method: 'POST', body: { login_id: f.get('login_id'), password: f.get('password') } }); await start(); } catch (err) { notify(err.message); }
  };
}

function inviteView(token) {
  shell();
  app.innerHTML = `<section class="card auth-card"><p class="subtitle">Jemputan ke Halaqah</p><h1>Tetapkan kata laluan</h1><form id="invite-form"><div class="field"><label for="pw1">Kata laluan baharu <span class="muted">· sekurang-kurangnya 8 aksara</span></label><input id="pw1" name="pw1" type="password" autocomplete="new-password" minlength="8" required></div><div class="field"><label for="pw2">Ulang kata laluan</label><input id="pw2" name="pw2" type="password" autocomplete="new-password" minlength="8" required></div><button class="primary" type="submit">Simpan & masuk</button></form></section>`;
  $('#invite-form').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    if (f.get('pw1') !== f.get('pw2')) { notify('Kata laluan tidak sama.'); return; }
    try { await api('/api/invites/accept', { method: 'POST', body: { token, password: f.get('pw1') } }); history.replaceState(null, '', '#/'); await start(); } catch (err) { notify(err.message); }
  };
}

// ---- Teacher ------------------------------------------------------------------

async function loadClass() {
  const classes = await api('/api/classes');
  if (!classes.length) return classes;
  if (!classes.some((c) => c.id === state.classId)) state.classId = classes[0].id;
  const [data, template] = await Promise.all([api(`/api/classes/${encodeURIComponent(state.classId)}/students`), api('/api/template')]);
  state.students = data.students; state.today = data.today; state.template = template;
  if (!state.students.some((s) => s.id === state.selected)) state.selected = state.students[0]?.id ?? null;
  return classes;
}

function classPicker(classes) {
  const c = classes.find((x) => x.id === state.classId);
  return classes.length > 1 ? `<select id="class-pick" aria-label="Pilih kelas">${classes.map((x) => `<option value="${esc(x.id)}" ${x.id === state.classId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : `<span class="tiny">${esc(c?.schedule || '')}</span>`;
}

async function teacherClass() {
  const classes = await loadClass();
  if (!classes.length) { app.innerHTML = heading('Kelas hari ini', 'Mengaji & tajwid') + '<div class="notice">Anda belum ditugaskan ke mana-mana kelas. Hubungi pentadbir.</div>'; return; }
  const c = classes.find((x) => x.id === state.classId);
  const done = state.students.filter((s) => s.records_today > 0).length;
  app.innerHTML = heading('Kelas hari ini', `${esc(c.name)} · Mengaji & tajwid`) + `<div class="section-head"><h2>${esc(c.name)}</h2>${classPicker(classes)}</div><div class="workspace"><section class="card"><div class="card-top"><div><h3>${esc(c.name)}</h3><div class="class-meta">${done}/${state.students.length} rekod disimpan hari ini</div></div><span class="tag">${state.students.length} pelajar</span></div><input class="search" id="search" placeholder="Cari nama pelajar…" aria-label="Cari pelajar"><div class="student-list" id="student-list"></div></section><section class="card" id="record-panel"></section></div>`;
  if ($('#class-pick')) $('#class-pick').onchange = (e) => { state.classId = e.target.value; state.selected = null; go('class'); };
  studentList(); $('#search').oninput = studentList; await editor();
}

function studentList() {
  const q = ($('#search')?.value || '').toLowerCase();
  $('#student-list').innerHTML = state.students.filter((s) => s.name.toLowerCase().includes(q)).map((s) => `<button class="student ${s.id === state.selected ? 'selected' : ''}" data-student="${esc(s.id)}"><span class="avatar">${esc(initials(s.name))}</span><span><span class="student-name">${esc(s.name)}</span><small>${esc(s.current_book)} · ${s.current_book === 'Al-Quran' ? 'Ayat' : 'Muka surat'} ${s.current_page}</small><small><span class="dot"></span>${s.records_today ? 'Rekod sesi disimpan' : esc(s.attendance_today || 'Belum direkod')}</small></span><span class="arrow">›</span></button>`).join('') || '<p class="empty">Tiada pelajar ditemui.</p>';
  $('#student-list').querySelectorAll('[data-student]').forEach((b) => (b.onclick = () => { state.selected = b.dataset.student; studentList(); editor(); }));
}

function chips(name, options, value, multiple = false) {
  return `<div class="chips">${options.map((o) => `<label class="chip"><input type="${multiple ? 'checkbox' : 'radio'}" name="${name}" value="${esc(o)}" ${multiple ? ((value || []).includes(o) ? 'checked' : '') : value === o ? 'checked' : ''}>${esc(o)}</label>`).join('')}</div>`;
}

async function editor() {
  const panel = $('#record-panel'); const s = state.students.find((x) => x.id === state.selected);
  if (!s) { panel.innerHTML = '<p class="empty">Pilih pelajar.</p>'; return; }
  const sid = s.id; let last = null;
  try { last = (await api(`/api/students/${encodeURIComponent(sid)}/records`)).records[0] || null; } catch (e) { if (e.offline) notify(e.message); }
  if (state.selected !== sid) return;
  const d = getDraft(sid) || {}; const t = state.template; const book = d.book || s.current_book;
  panel.innerHTML = `<div class="student-head"><span class="avatar">${esc(initials(s.name))}</span><div><h2>${esc(s.name)}</h2><small>Rekod pembelajaran</small></div><span class="tag">${s.records_today ? 'Disimpan hari ini' : 'Belum direkod'}</span></div><div class="last-record"><b>Sambung dari rekod terakhir</b><br>${last ? `${esc(fmtDate(last.session_date))} · ${esc(last.book)}, ${last.book === 'Al-Quran' ? 'ayat' : 'muka surat'} ${last.page}<br>${esc(last.summary)}` : `${esc(s.current_book)} · ${s.current_book === 'Al-Quran' ? 'Ayat' : 'Muka surat'} ${s.current_page} · Belum ada rekod`}</div><form id="record-form"><div class="form-section"><div class="number-label">01 &nbsp; BACAAN HARI INI</div><div class="form-row"><div class="field"><label for="book">Bahan bacaan</label><select name="book" id="book">${BOOKS.map((b) => `<option ${book === b ? 'selected' : ''}>${b}</option>`).join('')}</select></div><div class="field"><label for="page" id="page-label">${book === 'Al-Quran' ? 'Ayat' : 'Muka surat'}</label><div class="stepper"><button type="button" id="minus" aria-label="Kurangkan satu">−</button><input id="page" name="page" type="number" min="1" max="604" required value="${Number(d.page) || s.current_page}"><button type="button" id="plus" aria-label="Tambah satu">＋</button></div></div></div><div class="field" id="surah-field" ${book !== 'Al-Quran' ? 'hidden' : ''}><label for="surah">Surah</label><select id="surah" name="surah">${SURAH.map((x) => `<option ${(d.surah || s.current_surah) === x ? 'selected' : ''}>${x}</option>`).join('')}</select><small>Senarai surah terhad untuk pilot.</small></div><div class="field"><span class="field-label">Tahap bacaan <span class="muted">· pilih satu</span></span>${chips('assessment', t.statuses, d.assessment)}</div>${t.focus ? `<div class="field"><span class="field-label">Fokus pembaikan <span class="muted">· jika perlu</span></span>${chips('focus', ['Makhraj', 'Panjang pendek', 'Kelancaran'], d.focus, true)}</div>` : ''}<div class="field"><span class="field-label">Sesi seterusnya</span>${chips('next', ['Sambung', 'Ulang'], d.next)}</div></div>${t.tajwid ? `<hr class="divider"><label class="toggle-row"><span><b>02 &nbsp; Penilaian tajwid</b><small>Aktifkan jika dinilai dalam sesi ini</small></span><input id="tajwid-on" name="tajwid_on" type="checkbox" ${d.tajwid_on ? 'checked' : ''}></label><div id="tajwid-fields" ${d.tajwid_on ? '' : 'hidden'}><div class="field"><label for="topic">Topik tajwid</label><select name="topic" id="topic"><option value="">Pilih topik</option>${t.topics.map((x) => `<option ${d.topic === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div><div class="field"><span class="field-label">Tahap penguasaan</span>${chips('mastery', ['Kenal hukum', 'Boleh aplikasikan', 'Perlu bimbingan'], d.mastery)}</div></div>` : ''}${t.note ? `<div class="field"><label for="note">Catatan tambahan <span class="muted">· pilihan</span></label><textarea rows="2" maxlength="500" name="note" id="note" placeholder="Tambah hanya jika perlu…">${esc(d.note || '')}</textarea></div>` : ''}<div class="notice">Laporan untuk ibu bapa disusun daripada pilihan cikgu selepas disimpan.</div><div class="actions"><span class="save-status" id="save-status">${getDraft(sid) ? '✓ Draf pada peranti ini' : 'Belum disimpan'}</span><button class="primary" type="submit" id="save-btn">Simpan & pelajar seterusnya &nbsp; →</button></div></form>`;
  const form = $('#record-form');
  const read = () => { const f = new FormData(form); return { client_id: (getDraft(sid) || {}).client_id || newClientId(), book: f.get('book'), page: Number(f.get('page')), surah: f.get('surah'), assessment: f.get('assessment'), focus: f.getAll('focus'), next: f.get('next'), tajwid_on: f.has('tajwid_on'), topic: f.get('topic'), mastery: f.get('mastery'), note: f.get('note') || '' }; };
  form.oninput = () => { $('#save-status').textContent = putDraft(sid, read()) ? '✓ Draf disimpan pada peranti' : 'Draf dalam sesi ini sahaja'; };
  $('#book').onchange = () => { $('#surah-field').hidden = $('#book').value !== 'Al-Quran'; $('#page-label').textContent = $('#book').value === 'Al-Quran' ? 'Ayat' : 'Muka surat'; };
  ['minus', 'plus'].forEach((id) => ($('#' + id).onclick = () => { const p = $('#page'); p.value = Math.max(1, Math.min(604, (+p.value || 1) + (id === 'plus' ? 1 : -1))); p.dispatchEvent(new Event('input', { bubbles: true })); }));
  if ($('#tajwid-on')) $('#tajwid-on').onchange = () => ($('#tajwid-fields').hidden = !$('#tajwid-on').checked);
  form.onsubmit = async (e) => {
    e.preventDefault(); const rec = read();
    if (!rec.assessment || !rec.next) { notify('Pilih tahap bacaan dan tindakan sesi seterusnya.'); return; }
    if (rec.tajwid_on && (!rec.topic || !rec.mastery)) { notify('Pilih topik dan tahap penguasaan tajwid.'); return; }
    putDraft(sid, rec); // keep the client_id so a retry after a dropped connection can't create a second record
    const btn = $('#save-btn'); btn.disabled = true; $('#save-status').textContent = 'Menyimpan…';
    try {
      await api('/api/records', { method: 'POST', body: { ...rec, student_id: sid } });
      dropDraft(sid);
      const i = state.students.findIndex((x) => x.id === sid);
      state.selected = state.students[(i + 1) % state.students.length].id;
      notify('Rekod disimpan. Ibu bapa boleh melihat laporan ini.');
      await teacherClass();
    } catch (err) {
      btn.disabled = false; $('#save-status').textContent = err.offline ? 'Draf disimpan. Cuba simpan semula.' : 'Belum disimpan';
      notify(err.message);
    }
  };
}

async function teacherAttendance() {
  const classes = await loadClass();
  if (!classes.length) { app.innerHTML = heading('Kehadiran kelas', 'Tandakan kehadiran untuk sesi hari ini.') + '<div class="notice">Anda belum ditugaskan ke mana-mana kelas.</div>'; return; }
  const c = classes.find((x) => x.id === state.classId);
  app.innerHTML = heading('Kehadiran kelas', 'Tandakan kehadiran untuk sesi hari ini.') + `<section class="card"><div class="card-top"><h2>${esc(c.name)}</h2>${classPicker(classes)}</div>${state.students.map((s) => `<div class="attendance-row"><div><b>${esc(s.name)}</b><small>${esc(s.attendance_today || 'Belum ditanda hari ini')}</small></div><div class="chips att-chips">${['Hadir', 'Tidak hadir', 'Berizin'].map((x) => `<button class="chip ${s.attendance_today === x ? 'selected' : ''}" data-id="${esc(s.id)}" data-att="${x}">${x}</button>`).join('')}</div></div>`).join('')}</section>`;
  if ($('#class-pick')) $('#class-pick').onchange = (e) => { state.classId = e.target.value; go('attendance'); };
  app.querySelectorAll('[data-att]').forEach((b) => (b.onclick = async () => { try { await api('/api/attendance', { method: 'POST', body: { student_id: b.dataset.id, status: b.dataset.att } }); await teacherAttendance(); } catch (e) { notify(e.message); } }));
}

function timeline(records, names) {
  return records.length ? `<div class="timeline">${records.map((r) => `<article><div class="tiny">${esc(fmtDate(r.session_date))}${names ? ' · ' + esc(names) : ''}${r.teacher_name ? ' · ' + esc(r.teacher_name) : ''}</div><p>${esc(r.summary)}</p><span class="tag">${esc(r.assessment)}</span></article>`).join('')}</div>` : '<div class="empty">Belum ada rekod sesi.</div>';
}

async function teacherReports() {
  const classes = await loadClass();
  if (!classes.length) { app.innerHTML = heading('Rekod pembelajaran', 'Setiap sesi yang disimpan.') + '<div class="notice">Anda belum ditugaskan ke mana-mana kelas.</div>'; return; }
  const sel = state.selected;
  const data = sel ? await api(`/api/students/${encodeURIComponent(sel)}/records`) : { records: [] };
  app.innerHTML = heading('Rekod pembelajaran', 'Setiap sesi yang disimpan, tersusun untuk rujukan.') + `<div class="section-head"><h2>Rekod pelajar</h2><select id="rep-student" aria-label="Pilih pelajar">${state.students.map((s) => `<option value="${esc(s.id)}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div><section class="card">${timeline(data.records)}</section>`;
  $('#rep-student').onchange = (e) => { state.selected = e.target.value; go('reports'); };
}

// ---- Guardian -----------------------------------------------------------------

async function guardianProgress() {
  const children = await api('/api/guardian/children');
  if (!children.length) { app.innerHTML = heading('Perkembangan anak', 'Ikuti perkembangan, raikan setiap kemajuan kecil.') + '<div class="notice">Belum ada anak di kelas. <a href="#" id="to-children">Daftarkan anak</a> dan admin akan menempatkannya ke kelas.</div>'; $('#to-children').onclick = (e) => { e.preventDefault(); go('children'); }; return; }
  if (!children.some((c) => c.id === state.child)) state.child = children[0].id;
  const c = children.find((x) => x.id === state.child);
  const { records } = await api(`/api/students/${encodeURIComponent(c.id)}/records`);
  const r = records[0];
  app.innerHTML = heading('Perjalanan ilmu anak anda', 'Ikuti perkembangan, raikan setiap kemajuan kecil.') + `<div class="section-head"><h2>Anak di bawah jagaan</h2>${children.length > 1 ? `<select id="child" aria-label="Pilih anak">${children.map((x) => `<option value="${esc(x.id)}" ${x.id === c.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}</div><div class="child-summary"><div><div class="eyebrow">${esc(c.name)}</div><h2>${esc(c.current_book)}<br>${c.current_book === 'Al-Quran' ? 'Ayat' : 'Muka surat'} ${c.current_page}</h2><p>${r ? esc(r.assessment) + ' · ' + esc(fmtDate(r.session_date)) : 'Belum ada rekod sesi'}</p></div><span class="welcome-badge">✧ &nbsp; Teruskan usaha</span></div><div class="grid2"><section class="card"><h2>Perkembangan terkini</h2>${timeline(records)}</section><section class="card"><h2>Latihan & makluman</h2><div class="last-record"><b>Latihan seterusnya</b><br>${r ? esc(`${r.next_action === 'Ulang' ? 'Ulang' : 'Sambung'} ${r.book}, ${r.book === 'Al-Quran' ? 'ayat' : 'muka surat'} ${r.page}. ${r.focus.join(', ')}`) : 'Latihan akan muncul selepas cikgu menyimpan rekod.'}</div><p class="subtitle">${esc(c.class_name)}${c.teachers ? ' · ' + esc(c.teachers) : ''}</p><p class="subtitle">${esc(c.schedule)}</p></section></div>`;
  if ($('#child')) $('#child').onchange = (e) => { state.child = e.target.value; go('progress'); };
}

// ---- Admin ------------------------------------------------------------------

async function loadAdmin() { state.admin = await api('/api/admin/state'); return state.admin; }
const opts = (list, label = (x) => x.name) => list.map((x) => `<option value="${esc(x.id)}">${esc(label(x))}</option>`).join('');

async function adminStudents() {
  const a = await loadAdmin();
  const teachersOf = (cid) => a.class_teachers.filter((x) => x.class_id === cid).map((x) => a.users.find((u) => u.id === x.user_id)?.name).filter(Boolean);
  app.innerHTML = `<button class="secondary back" id="back">${icon('arrow-left')} Lagi</button>` + heading('Kelas', 'Sediakan kelas dan lihat pelajar mengikut kelas.') + `<div class="notice">Gunakan data contoh sahaja sehingga pilot diluluskan untuk data sebenar.</div><section class="card"><h2>Tambah kelas</h2><form id="class-form" class="inline-form"><div class="field"><label for="cname">Nama kelas</label><input id="cname" name="name" type="text" maxlength="80" required></div><div class="field"><label for="csched">Jadual</label><input id="csched" name="schedule" type="text" maxlength="120" placeholder="Selasa & Khamis · 5.00 petang"></div><button class="primary">Tambah kelas</button></form></section>${a.classes.map((c) => `<section class="card"><div class="card-top"><div><h2>${esc(c.name)}</h2><p class="subtitle">${esc(c.schedule)} · Cikgu: ${esc(teachersOf(c.id).join(', ') || 'belum ditugaskan')}</p></div><span class="tag">${a.students.filter((s) => s.class_id === c.id).length} pelajar</span></div><div class="table-wrap"><table><thead><tr><th>PELAJAR</th><th>BACAAN SEMASA</th><th>PENJAGA</th></tr></thead><tbody>${a.students.filter((s) => s.class_id === c.id).map((s) => `<tr><td><b>${esc(s.name)}</b></td><td>${esc(s.current_book)} · ${s.current_page}</td><td>${esc(a.guardian_links.filter((l) => l.student_id === s.id).map((l) => a.users.find((u) => u.id === l.guardian_user_id)?.name).join(', ') || '—')}</td></tr>`).join('')}</tbody></table></div></section>`).join('')}`;
  $('#class-form').onsubmit = async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); try { await api('/api/admin/classes', { method: 'POST', body: f }); notify('Kelas ditambah.'); await adminStudents(); } catch (err) { notify(err.message); } };
  $('#back').onclick = () => go('more');
}

function inviteBox(inv) {
  if (!inv) return '';
  const msg = `Assalamualaikum ${inv.name}. Ini pautan untuk masuk ke Halaqah dan tetapkan kata laluan anda (sah ${inv.expires_in_days} hari, sekali guna): ${inv.invite_url}`;
  return `<div class="invite-box"><b>Pautan jemputan untuk ${esc(inv.name)}</b><br><small>Hantar kepada ${esc(inv.name)} sahaja. Sah ${inv.expires_in_days} hari dan sekali guna.</small><br><code>${esc(inv.invite_url)}</code><div class="actions"><button class="secondary" id="copy-invite">Salin pautan</button><a class="secondary" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">Kongsi di WhatsApp</a></div></div>`;
}

async function adminPeople() {
  const a = await loadAdmin();
  const byRole = (r) => a.users.filter((u) => u.roles.includes(r) && u.status === 'active');
  const statusOf = (u) => u.status === 'disabled' ? 'Dinyahaktifkan' : u.has_password ? 'Aktif' : u.invite_pending ? 'Jemputan belum digunakan' : 'Perlu jemputan baharu';
  app.innerHTML = `<button class="secondary back" id="back">${icon('arrow-left')} Lagi</button>` + heading('Pengguna & akses', 'Cikgu hanya nampak kelas yang ditugaskan. Ibu bapa hanya nampak anak yang dipautkan.') + `<section class="card"><h2>Tambah pengguna</h2><form id="user-form" class="inline-form"><div class="field"><label for="uname">Nama</label><input id="uname" name="name" type="text" maxlength="80" required></div><div class="field"><label for="ulogin">Nombor telefon</label><input id="ulogin" name="login_id" type="tel" inputmode="tel" required></div><div class="field"><label for="urole">Peranan</label><select id="urole" name="role"><option value="teacher">Cikgu</option><option value="guardian">Ibu bapa / penjaga</option><option value="admin">Admin</option></select></div><button class="primary">Tambah & jana jemputan</button></form>${inviteBox(state.lastInvite)}</section><div class="grid2"><section class="card"><h2>Tugaskan cikgu ke kelas</h2><form id="assign-form" class="inline-form"><div class="field"><label for="aclass">Kelas</label><select id="aclass" name="class_id">${opts(a.classes)}</select></div><div class="field"><label for="ateacher">Cikgu</label><select id="ateacher" name="user_id">${opts(byRole('teacher'))}</select></div><button class="primary">Tugaskan</button></form>${a.class_teachers.map((ct) => `<div class="person-row"><span>${esc(a.users.find((u) => u.id === ct.user_id)?.name)} <small>${esc(a.classes.find((c) => c.id === ct.class_id)?.name)}</small></span><button class="secondary" data-unassign="${esc(ct.class_id)}|${esc(ct.user_id)}">Buang</button></div>`).join('')}</section><section class="card"><h2>Pautkan penjaga ke anak</h2><form id="link-form" class="inline-form"><div class="field"><label for="lstudent">Pelajar</label><select id="lstudent" name="student_id">${opts(a.students)}</select></div><div class="field"><label for="lguardian">Penjaga</label><select id="lguardian" name="user_id">${opts(byRole('guardian'))}</select></div><button class="primary">Pautkan</button></form>${a.guardian_links.map((l) => `<div class="person-row"><span>${esc(a.users.find((u) => u.id === l.guardian_user_id)?.name)} <small>${esc(a.students.find((s) => s.id === l.student_id)?.name)}</small></span><button class="secondary" data-unlink="${esc(l.student_id)}|${esc(l.guardian_user_id)}">Buang</button></div>`).join('')}</section></div><section class="card"><h2>Semua pengguna</h2>${a.users.map((u) => `<div class="person-row"><span><b>${esc(u.name)}</b><small>${esc(u.login_id)} · ${u.roles.map((r) => ROLE_LABEL[r]).join(', ')} · ${statusOf(u)}</small></span><span class="pill-list">${u.status === 'active' && u.id !== me.user.id ? `<button class="secondary" data-reinvite="${esc(u.id)}">Jemputan baharu</button><button class="secondary" data-status="${esc(u.id)}|disabled">Nyahaktif</button>` : u.status === 'disabled' ? `<button class="secondary" data-status="${esc(u.id)}|active">Aktifkan</button>` : ''}</span></div>`).join('')}</section>`;
  $('#back').onclick = () => go('more');
  const nameOf = (id) => a.users.find((u) => u.id === id)?.name || '';
  const act = async (fn, msg) => { try { await fn(); if (msg) notify(msg); await adminPeople(); } catch (err) { notify(err.message); } };
  $('#user-form').onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); act(async () => { const r = await api('/api/admin/users', { method: 'POST', body: f }); state.lastInvite = { ...r, name: f.name }; }, 'Pengguna ditambah. Hantar pautan jemputan.'); };
  if ($('#copy-invite')) $('#copy-invite').onclick = async () => { try { await navigator.clipboard.writeText(state.lastInvite.invite_url); notify('Pautan disalin.'); } catch { notify('Salin pautan secara manual.'); } };
  $('#assign-form').onsubmit = (e) => { e.preventDefault(); act(() => api('/api/admin/class-teachers', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }), 'Cikgu ditugaskan.'); };
  $('#link-form').onsubmit = (e) => { e.preventDefault(); act(() => api('/api/admin/guardian-links', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }), 'Penjaga dipautkan.'); };
  app.querySelectorAll('[data-unassign]').forEach((b) => (b.onclick = () => { const [class_id, user_id] = b.dataset.unassign.split('|'); act(() => api('/api/admin/class-teachers', { method: 'POST', body: { class_id, user_id, remove: true } }), 'Tugasan dibuang.'); }));
  app.querySelectorAll('[data-unlink]').forEach((b) => (b.onclick = () => { const [student_id, user_id] = b.dataset.unlink.split('|'); act(() => api('/api/admin/guardian-links', { method: 'POST', body: { student_id, user_id, remove: true } }), 'Pautan dibuang.'); }));
  app.querySelectorAll('[data-reinvite]').forEach((b) => (b.onclick = () => act(async () => { const r = await api(`/api/admin/users/${encodeURIComponent(b.dataset.reinvite)}/invite`, { method: 'POST', body: {} }); state.lastInvite = { ...r, name: nameOf(b.dataset.reinvite) }; }, 'Jemputan baharu dijana. Pautan lama tidak lagi sah.')));
  app.querySelectorAll('[data-status]').forEach((b) => (b.onclick = () => { const [id, status] = b.dataset.status.split('|'); act(() => api(`/api/admin/users/${encodeURIComponent(id)}/status`, { method: 'POST', body: { status } }), status === 'disabled' ? 'Akaun dinyahaktifkan dan dilog keluar.' : 'Akaun diaktifkan.'); }));
}

async function adminTemplate() {
  const t = (await loadAdmin()).template;
  app.innerHTML = `<button class="secondary back" id="back">${icon('arrow-left')} Lagi</button>` + heading('Template pembelajaran', 'Pentadbiran tetapkan borang. Cikgu hanya pilih dan simpan.') + `<div class="grid2"><section class="card"><h2>Medan dalam borang cikgu</h2><p class="subtitle">Versi ${t.version}. Rekod lama mengekalkan pilihan yang telah disimpan.</p><form id="template-form">${[['focus', 'Fokus pembaikan'], ['tajwid', 'Penilaian tajwid'], ['note', 'Catatan tambahan (pilihan)']].map(([k, label]) => `<label class="template-row"><input type="checkbox" name="${k}" ${t[k] ? 'checked' : ''}>${label}</label>`).join('')}<div class="field"><label for="statuses">Pilihan tahap bacaan · satu setiap baris</label><textarea rows="4" id="statuses" name="statuses" maxlength="300">${esc(t.statuses.join('\n'))}</textarea></div><div class="field"><label for="topics">Topik tajwid · satu setiap baris</label><textarea rows="6" id="topics" name="topics" maxlength="600">${esc(t.topics.join('\n'))}</textarea></div><button class="primary">Simpan template</button></form></section><section class="card"><h2>Ringkas untuk cikgu</h2><div class="last-record"><b>01 · Bacaan hari ini</b><br>Bahan bacaan dan muka surat / ayat<br>Pilih tahap bacaan<br>Pilih sambung atau ulang</div><div class="last-record"><b>02 · Tajwid, jika dinilai</b><br>Pilih topik dan tahap penguasaan</div><div class="notice">Medan dalam template ini ialah contoh. Kandungan rasmi ditetapkan oleh pengurusan kelas.</div></section></div>`;
  $('#back').onclick = () => go('more');
  $('#template-form').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target); const lines = (k) => f.get(k).split('\n').map((x) => x.trim()).filter(Boolean);
    try { await api('/api/admin/template', { method: 'PUT', body: { focus: f.has('focus'), tajwid: f.has('tajwid'), note: f.has('note'), statuses: lines('statuses'), topics: lines('topics') } }); notify('Template dikemas kini.'); await adminTemplate(); } catch (err) { notify(err.message); }
  };
}

// ---- Start ------------------------------------------------------------------

async function start(landing) {
  try { me = await api('/api/me'); } catch { me = null; }
  if (!me) { loginView(); return; }
  if (!me.roles.length) { shell(); app.innerHTML = '<div class="notice">Akaun ini belum diberi peranan. Hubungi pentadbir.</div>'; return; }
  role = ['teacher', 'admin', 'guardian'].find((r) => me.roles.includes(r));
  if (!landing && role === 'guardian') { try { if (!(await api('/api/guardian/children')).length) landing = 'children'; } catch {} }
  await go(landing && MENUS[role].some((m) => m[0] === landing) ? landing : MENUS[role][0][0]);
}

function route(hash = location.hash) {
  const m = hash.match(/^#\/jemputan\/([A-Za-z0-9_-]+)$/);
  if (m) { me = null; inviteView(m[1]); return; }
  if (hash === '#/masuk') { history.replaceState(null, '', '#/'); loginView(); return; }
  if (hash === '#/daftar') { me = null; signupView(); return; }
  start();
}

$('#compact-nav').innerHTML = icon('sidebar');
$('#compact-nav').onclick = () => document.body.classList.toggle('nav-expanded');
window.addEventListener('hashchange', () => { if (location.hash.startsWith('#/jemputan/') || location.hash === '#/daftar' || location.hash === '#/masuk') route(); });
route();
