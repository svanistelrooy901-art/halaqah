'use strict';
// Admin: dashboard, enrolments, pupils with fees, payment checks and fee settings. Loaded after fees.js and before app.js.

const reading = (s) => `${s.current_book} · ${s.current_book === 'Al-Quran' ? 'ayat' : 'm/s'} ${s.current_page}`;
const MORE_VIEWS = ['classes', 'people', 'template', 'feeSettings'];
let badgeCounts = { enrolments: 0, payments: 0 };

async function refreshBadges() {
  try { badgeCounts = await api('/api/admin/counts'); } catch { return; }
  const put = (id, n) => document.querySelectorAll(`[data-view="${id}"]`).forEach((b) => {
    b.querySelector('.nav-badge')?.remove();
    if (n > 0) b.insertAdjacentHTML('beforeend', `<span class="nav-badge" aria-label="${n} menunggu">${n > 99 ? '99+' : n}</span>`);
  });
  put('enrol', badgeCounts.enrolments); put('feesAdmin', badgeCounts.payments);
}

const tile = (label, value, sub, alert = false, go = '') => `<button class="tile ${alert ? 'alert' : ''}" ${go ? `data-jump="${go}"` : 'disabled'}><span>${esc(label)}</span><strong>${value}</strong><small>${sub}</small></button>`;
const bindJumps = () => app.querySelectorAll('[data-jump]').forEach((b) => (b.onclick = () => { const [v, tab] = b.dataset.jump.split(':'); if (tab) state.feeTab = tab; go(v); }));

// ---- Ringkasan ---------------------------------------------------------------

async function adminDashboard() {
  const d = await api('/api/admin/dashboard');
  const m = d.this_month;
  const pct = m.billed_sen ? Math.round((m.paid_sen / m.billed_sen) * 100) : 0;
  app.innerHTML = heading('Ringkasan', 'Gambaran kelas, pendaftaran dan yuran.') +
    (d.fees_ready ? '' : `<div class="notice">Yuran bulanan belum ditetapkan, jadi tiada bil dijana. <a href="#" data-jump="feeSettings">Tetapkan yuran</a>.</div>`) +
    `<div class="tiles">${tile('Pelajar aktif', d.students, `${d.classes.length} kelas`)}${tile('Pendaftaran baharu', d.enrolments_new, d.enrolments_waitlist ? `${d.enrolments_waitlist} dalam senarai menunggu` : 'Perlu kelulusan', d.enrolments_new > 0, 'enrol')}${tile('Bayaran untuk disemak', d.payments_to_check, d.payments_to_check ? rm(d.payments_to_check_sen) : 'Tiada', d.payments_to_check > 0, 'feesAdmin:check')}${tile('Tertunggak', rm(d.owed_sen), d.owed_students ? `${d.owed_students} pelajar · ${d.owed_families} keluarga` : 'Tiada tunggakan', d.owed_sen > 0, 'feesAdmin:status')}</div>
    <section class="card"><h2>Yuran ${esc(monthLabel(d.month))}</h2>${m.billed_sen ? `<div class="bar" role="img" aria-label="${pct}% dikutip"><i style="width:${pct}%"></i></div><div class="kv"><span>Dikutip</span><b>${rm(m.paid_sen)} daripada ${rm(m.billed_sen)} · ${pct}%</b></div><div class="kv"><span>Dibayar</span><b>${m.paid} bil</b></div><div class="kv"><span>Menunggu semakan</span><b>${m.pending} bil</b></div><div class="kv"><span>Belum dibayar</span><b>${m.unpaid} bil</b></div>${m.waived ? `<div class="kv"><span>Dikecualikan</span><b>${m.waived} bil</b></div>` : ''}` : '<p class="subtitle">Tiada bil untuk bulan ini lagi.</p>'}</section>
    <section class="card"><h2>Kelas · 7 hari lepas</h2>${d.classes.length ? d.classes.map((c) => `<div class="row-line"><div class="who"><b>${esc(c.name)}</b><small>${c.students} pelajar · kehadiran ${c.marked ? Math.round((c.present / c.marked) * 100) + '%' : 'belum ditanda'}</small></div><div class="right">${c.owed_sen ? `<b>${rm(c.owed_sen)}</b><small>tertunggak</small>` : pill('ok', 'Tiada tunggakan')}</div></div>`).join('') : '<p class="subtitle">Belum ada kelas.</p>'}</section>
    <section class="card"><h2>Rekod pembelajaran</h2><div class="kv"><span>Rekod disimpan minggu ini</span><b>${d.records_week}</b></div><div class="kv"><span>Pelajar tanpa rekod 2 minggu</span><b>${d.students_without_record_2w}</b></div></section>`;
  bindJumps();
}

// ---- Pendaftaran -------------------------------------------------------------

async function adminEnrolments() {
  const [rows, a] = await Promise.all([api('/api/admin/enrolments'), loadAdmin()]);
  const set = await api('/api/admin/fee-settings');
  const filter = state.enrolFilter || 'new';
  const counts = (st) => rows.filter((r) => r.status === st).length;
  const shown = rows.filter((r) => r.status === filter);
  const card = (e) => `<article class="enrol-card"><div class="top"><div><h3>${esc(e.child_name)}</h3><small>Dihantar ${esc(shortDate(e.created_at))}</small></div>${pill(...ENROL_PILL[e.status])}</div>
    <div class="meta"><div><span>Umur</span>${esc(ageOf(e.date_of_birth))} · ${esc(shortDate(e.date_of_birth))}</div><div><span>Bacaan semasa</span>${esc(e.level)}</div><div><span>Ibu bapa</span>${esc(e.guardian_name)}</div><div><span>Telefon</span>${esc(phoneLabel(e.guardian_phone))}</div>${e.guardian_email ? `<div><span>Email</span>${esc(e.guardian_email)}</div>` : ''}${e.guardian_address ? `<div><span>Alamat</span>${esc(e.guardian_address)}</div>` : ''}${e.note ? `<div><span>Catatan</span>${esc(e.note)}</div>` : ''}${e.class_name ? `<div><span>Kelas</span>${esc(e.class_name)}</div>` : ''}${e.reason && e.status !== 'approved' ? `<div><span>Sebab</span>${esc(e.reason)}</div>` : ''}</div>
    ${['new', 'waitlist'].includes(e.status) ? `<div class="btn-row"><button class="primary" data-approve="${esc(e.id)}">Luluskan & tempatkan</button>${e.status === 'new' ? `<button class="secondary" data-waitlist="${esc(e.id)}">Senarai menunggu</button>` : ''}<button class="secondary danger" data-reject="${esc(e.id)}">Tolak</button></div>` : ''}
    <div class="btn-row"><a class="secondary wa" target="_blank" rel="noopener" href="${esc(waLink(e.guardian_phone, `Assalamualaikum ${e.guardian_name}. Ini admin Halaqah tentang pendaftaran ${e.child_name}.`))}">${icon('message-circle')} WhatsApp ibu bapa</a></div></article>`;
  app.innerHTML = heading('Pendaftaran', 'Semak permohonan ibu bapa, kemudian tempatkan anak ke kelas.') +
    `<div class="filter-chips" role="tablist">${[['new', 'Baharu'], ['waitlist', 'Menunggu'], ['approved', 'Diluluskan'], ['rejected', 'Ditolak']].map(([k, l]) => `<button class="chip ${k === filter ? 'selected' : ''}" role="tab" aria-selected="${k === filter}" data-filter="${k}">${l} · ${counts(k)}</button>`).join('')}</div>` +
    (shown.length ? shown.map(card).join('') : `<div class="notice">Tiada pendaftaran ${filter === 'new' ? 'baharu' : 'dalam senarai ini'}.</div>`);
  app.querySelectorAll('[data-filter]').forEach((b) => (b.onclick = () => { state.enrolFilter = b.dataset.filter; adminEnrolments(); }));
  const decide = async (id, body, msg) => { try { await api(`/api/admin/enrolments/${encodeURIComponent(id)}/decide`, { method: 'POST', body }); closeSheet(); notify(msg); await adminEnrolments(); refreshBadges(); } catch (err) { notify(err.message); } };
  app.querySelectorAll('[data-waitlist]').forEach((b) => (b.onclick = () => decide(b.dataset.waitlist, { action: 'waitlist', reason: '' }, 'Dimasukkan ke senarai menunggu.')));
  app.querySelectorAll('[data-reject]').forEach((b) => (b.onclick = () => {
    const e = rows.find((r) => r.id === b.dataset.reject);
    openSheet(`<h2>Tolak pendaftaran ${esc(e.child_name)}?</h2><p class="subtitle">Ibu bapa akan nampak sebab ini di halaman Anak saya.</p><form id="rej-form"><div class="field"><label for="rej-reason">Sebab</label><textarea id="rej-reason" name="reason" rows="3" maxlength="300" required placeholder="Contoh: kelas untuk umur ini sudah penuh"></textarea></div><div class="btn-row"><button class="secondary" type="button" data-close>Batal</button><button class="primary" type="submit">Tolak pendaftaran</button></div></form>`, (sh) => {
      sh.querySelector('form').onsubmit = (ev) => { ev.preventDefault(); const reason = sh.querySelector('#rej-reason').value.trim(); if (!reason) { notify('Isi sebab.'); return; } decide(e.id, { action: 'reject', reason }, 'Pendaftaran ditolak.'); };
    });
  }));
  app.querySelectorAll('[data-approve]').forEach((b) => (b.onclick = () => {
    const e = rows.find((r) => r.id === b.dataset.approve);
    if (!a.classes.length) { notify('Tambah kelas dahulu di Lagi › Kelas.'); return; }
    const book = BOOKS.includes(e.level) ? e.level : 'Iqra’ 1';
    openSheet(`<h2>Luluskan ${esc(e.child_name)}</h2><p class="subtitle">${esc(ageOf(e.date_of_birth))} · ${esc(e.level)} · ibu bapa ${esc(e.guardian_name)}</p><form id="ap-form">
      <div class="field"><label for="ap-class">Kelas</label><select id="ap-class" name="class_id">${a.classes.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} · ${a.students.filter((s) => s.class_id === c.id).length} pelajar</option>`).join('')}</select></div>
      <div class="grid-2f"><div class="field"><label for="ap-book">Mula dengan</label><select id="ap-book" name="current_book">${BOOKS.map((x) => `<option ${x === book ? 'selected' : ''}>${x}</option>`).join('')}</select></div><div class="field"><label for="ap-page">Muka surat / ayat</label><input id="ap-page" name="current_page" type="number" min="1" max="604" value="1"></div></div>
      ${feeFieldsHtml(set, 'ap')}
      <div class="btn-row"><button class="secondary" type="button" data-close>Batal</button><button class="primary" type="submit">Luluskan</button></div></form>`, (sh) => {
      bindFeeFields(sh, 'ap');
      sh.querySelector('form').onsubmit = (ev) => { ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target)); decide(e.id, { action: 'approve', ...f, current_page: Number(f.current_page) }, `${e.child_name} diluluskan dan dipautkan kepada ${e.guardian_name}.`); };
    });
  }));
}

// Fee type + first bill month, shared by approve, add student and edit fee.
function feeFieldsHtml(set, p, cur = {}) {
  const type = cur.fee_type || 'standard';
  const first = cur.first_bill_month || thisMonth();
  const months = [-2, -1, 0, 1, 2, 3].map((n) => addMonth(thisMonth(), n));
  if (!months.includes(first)) months.unshift(first);
  return `<div class="field"><span class="field-label">Yuran</span>
    <label class="radio-card ${type === 'standard' ? 'on' : ''}"><input type="radio" name="fee_type" value="standard" ${type === 'standard' ? 'checked' : ''}><span><b>Yuran biasa · ${rm(set.fee_sen)} sebulan</b><small>${set.fee_sen ? 'Ikut tetapan yuran.' : 'Yuran biasa belum ditetapkan, jadi tiada bil sehingga ditetapkan.'}</small></span></label>
    <label class="radio-card ${type === 'special' ? 'on' : ''}"><input type="radio" name="fee_type" value="special" ${type === 'special' ? 'checked' : ''}><span><b>Yuran khas</b><small>Contoh: diskaun adik-beradik.</small></span></label>
    <div class="field" id="${p}-amt-field" ${type === 'special' ? '' : 'hidden'}><label for="${p}-amt">Yuran khas sebulan (RM)</label><input id="${p}-amt" name="fee_amount" type="text" inputmode="decimal" value="${cur.fee_amount_sen != null ? (cur.fee_amount_sen / 100).toFixed(2) : ''}"></div>
    <label class="radio-card ${type === 'exempt' ? 'on' : ''}"><input type="radio" name="fee_type" value="exempt" ${type === 'exempt' ? 'checked' : ''}><span><b>Dikecualikan</b><small>Tiada bil untuk pelajar ini.</small></span></label></div>
    <div class="field" id="${p}-first-field" ${type === 'exempt' ? 'hidden' : ''}><label for="${p}-first">Bil pertama untuk bulan</label><select id="${p}-first" name="first_bill_month">${months.map((m) => `<option value="${m}" ${m === first ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}</select><div class="hint">Bil dijana pada ${set.bill_day} haribulan, akhir bayar ${set.due_day} haribulan.</div></div>`;
}
function bindFeeFields(root, p) {
  root.querySelectorAll('[name=fee_type]').forEach((r) => (r.onchange = () => {
    root.querySelectorAll('[name=fee_type]').forEach((x) => x.closest('.radio-card').classList.toggle('on', x.checked));
    root.querySelector(`#${p}-amt-field`).hidden = r.value !== 'special';
    root.querySelector(`#${p}-first-field`).hidden = r.value === 'exempt';
  }));
}

// ---- Pelajar ----------------------------------------------------------------

function feePill(s) {
  if (s.fee_type === 'exempt') return pill('mute', 'Dikecualikan');
  if (s.owed_sen > 0) return pill(s.oldest_unpaid < thisMonth() ? 'late' : 'wait', `${rm(s.owed_sen)} tertunggak`);
  if (s.pending > 0) return pill('wait', 'Menunggu semakan');
  if (!s.first_bill_month) return pill('mute', 'Tiada bil');
  return pill('ok', 'Selesai');
}

async function adminPupils() {
  const [d, a] = await Promise.all([api('/api/admin/pupils'), loadAdmin()]);
  const q = (state.pupilQuery || '').toLowerCase(), cls = state.pupilClass || '';
  const list = d.students.filter((s) => (!cls || s.class_id === cls) && (!q || s.name.toLowerCase().includes(q) || s.guardians.some((g) => g.name.toLowerCase().includes(q) || g.phone.includes(q.replace(/\D/g, '') || '§'))));
  app.innerHTML = heading('Pelajar', `${d.students.length} pelajar aktif.`) +
    `<div class="search-row"><label class="sr-only" for="pq">Cari pelajar</label><input id="pq" type="search" placeholder="Cari nama pelajar, ibu bapa atau telefon" value="${esc(state.pupilQuery || '')}"><label class="sr-only" for="pc">Kelas</label><select id="pc"><option value="">Semua kelas</option>${a.classes.map((c) => `<option value="${esc(c.id)}" ${c.id === cls ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
    <div class="btn-row top-actions"><button class="primary" id="add-pupil">${icon('user-plus')} Tambah pelajar</button></div>${inviteBox(state.lastInvite)}
    <section class="card">${list.length ? list.map((s) => `<button class="row-line as-button" data-pupil="${esc(s.id)}"><span class="who"><b>${esc(s.name)}</b><small>${esc(s.class_name)} · ${esc(reading(s))}${s.guardians.length ? ' · ' + esc(s.guardians.map((g) => g.name).join(', ')) : ' · tiada ibu bapa dipautkan'}</small></span><span class="right">${feePill(s)}</span></button>`).join('') : '<p class="subtitle">Tiada pelajar yang sepadan.</p>'}</section>`;
  const pq = $('#pq');
  pq.oninput = () => { state.pupilQuery = pq.value; clearTimeout(state.pqTimer); state.pqTimer = setTimeout(async () => { await adminPupils(); const el = $('#pq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 250); };
  $('#pc').onchange = (e) => { state.pupilClass = e.target.value; adminPupils(); };
  app.querySelectorAll('[data-pupil]').forEach((b) => (b.onclick = () => { state.pupilId = b.dataset.pupil; go('pupil'); }));
  if ($('#copy-invite')) $('#copy-invite').onclick = async () => { try { await navigator.clipboard.writeText(state.lastInvite.invite_url); notify('Pautan disalin.'); } catch { notify('Salin pautan secara manual.'); } };
  $('#add-pupil').onclick = () => {
    if (!a.classes.length) { notify('Tambah kelas dahulu di Lagi › Kelas.'); return; }
    openSheet(`<h2>Tambah pelajar</h2><p class="subtitle">Untuk keluarga yang daftar di surau. Ibu bapa yang daftar sendiri akan muncul di Pendaftaran.</p><form id="np-form">
      <div class="field"><label for="np-name">Nama pelajar</label><input id="np-name" name="name" type="text" maxlength="80" required></div>
      <div class="field"><label for="np-dob">Tarikh lahir <span class="muted">· pilihan</span></label><input id="np-dob" name="date_of_birth" type="date" max="${todayIso()}"></div>
      <div class="field"><label for="np-class">Kelas</label><select id="np-class" name="class_id">${opts(a.classes)}</select></div>
      <div class="grid-2f"><div class="field"><label for="np-book">Bacaan semasa</label><select id="np-book" name="current_book">${BOOKS.map((b) => `<option>${b}</option>`).join('')}</select></div><div class="field"><label for="np-page">Muka surat / ayat</label><input id="np-page" name="current_page" type="number" min="1" max="604" value="1"></div></div>
      <div class="field"><label for="np-gphone">Telefon ibu bapa <span class="muted">· pilihan</span></label><input id="np-gphone" name="guardian_phone" type="tel" inputmode="tel" placeholder="012-345 6789"><div class="hint">Jika nombor ini belum berdaftar, akaun ibu bapa dibuat dan anda dapat pautan jemputan untuk dihantar.</div></div>
      <div class="field"><label for="np-gname">Nama ibu bapa</label><input id="np-gname" name="guardian_name" type="text" maxlength="80"></div>
      ${feeFieldsHtml(state.feeSet || { fee_sen: 0, bill_day: 1, due_day: 10 }, 'np')}
      <div class="btn-row"><button class="secondary" type="button" data-close>Batal</button><button class="primary" type="submit">Tambah pelajar</button></div></form>`, (sh) => {
      bindFeeFields(sh, 'np');
      sh.querySelector('form').onsubmit = async (ev) => {
        ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
        Object.keys(f).forEach((k) => { if (f[k] === '') delete f[k]; });
        try {
          const r = await api('/api/admin/students', { method: 'POST', body: { ...f, current_page: Number(f.current_page) } });
          closeSheet();
          state.lastInvite = r.invite ? { ...r.invite, name: r.guardian.name } : null;
          notify(r.invite ? 'Pelajar ditambah. Hantar pautan jemputan kepada ibu bapa.' : r.guardian ? `Pelajar ditambah dan dipautkan kepada ${r.guardian.name}.` : 'Pelajar ditambah.');
          await adminPupils();
        } catch (err) { notify(err.message); }
      };
    });
  };
  if (!state.feeSet) api('/api/admin/fee-settings').then((s) => (state.feeSet = s)).catch(() => {});
}

async function adminPupil() {
  const d = await api(`/api/admin/students/${encodeURIComponent(state.pupilId)}/fees`);
  const st = d.student, set = d.settings;
  state.feeSet = set;
  const open = d.bills.filter((b) => ['unpaid', 'pending'].includes(b.status));
  const owed = d.bills.filter((b) => b.status === 'unpaid').reduce((a, b) => a + b.amount_sen, 0);
  const feeText = st.fee_type === 'exempt' ? 'Dikecualikan' : st.fee_type === 'special' ? `Yuran khas · ${rm(st.fee_amount_sen)} sebulan` : `Yuran biasa · ${rm(set.fee_sen)} sebulan`;
  app.innerHTML = `<button class="secondary back" id="back">${icon('arrow-left')} Pelajar</button>` + heading(st.name, `${esc(st.class_name)} · ${esc(reading(st))}${st.date_of_birth ? ' · ' + esc(ageOf(st.date_of_birth)) : ''}`) +
    `<div class="grid2"><section class="card"><h2>Yuran</h2><div class="kv"><span>Jenis</span><b>${esc(feeText)}</b></div><div class="kv"><span>Bil pertama</span><b>${st.first_bill_month ? esc(monthLabel(st.first_bill_month)) : 'Tiada bil'}</b></div><div class="kv"><span>Tertunggak</span><b>${rm(owed)}</b></div><div class="btn-row"><button class="secondary" id="edit-fee">Ubah yuran</button>${open.length ? '<button class="secondary" id="cash">Rekod bayaran tunai</button>' : ''}</div></section>
    <section class="card"><h2>Ibu bapa</h2>${d.guardians.length ? d.guardians.map((g) => `<div class="row-line"><span class="who"><b>${esc(g.name)}</b><small>${esc(phoneLabel(g.phone))}${g.email ? ' · ' + esc(g.email) : ' · tiada email'}</small></span><a class="secondary wa" target="_blank" rel="noopener" href="${esc(waLink(g.phone, owed ? `Assalamualaikum ${g.name}. Peringatan yuran Halaqah untuk ${st.name}: ${rm(owed)} belum dibayar. Boleh semak dan bayar di portal Halaqah. Terima kasih.` : `Assalamualaikum ${g.name}. Ini admin Halaqah tentang ${st.name}.`))}">${icon('message-circle')} WhatsApp</a></div>`).join('') : '<p class="subtitle">Belum ada ibu bapa dipautkan. Pautkan di Lagi › Pengguna & akses.</p>'}</section></div>
    <section class="card"><h2>Bil</h2>${d.bills.length ? d.bills.map((b) => `<div class="row-line"><span class="who"><b>${esc(monthLabel(b.month))}</b><small>${b.status === 'paid' ? `${b.method === 'cash' ? 'Tunai' : 'Pindahan bank'}${b.reference ? ' · Ruj. ' + esc(b.reference) : ''} · ${esc(shortDate(b.paid_at))}` : b.status === 'waived' ? esc(b.note || 'Dikecualikan') : 'Akhir bayar ' + esc(shortDate(b.due_date))}${b.status === 'pending' && b.reference ? ' · Ruj. ' + esc(b.reference) : ''}</small></span><span class="right"><b>${rm(b.amount_sen)}</b>${billPill(b)}${b.status === 'unpaid' ? `<button class="link-button" data-waive="${esc(b.id)}">Kecualikan</button>` : ''}</span></div>`).join('') : '<p class="subtitle">Tiada bil lagi.</p>'}</section>`;
  $('#back').onclick = () => go('pupils');
  $('#edit-fee').onclick = () => openSheet(`<h2>Ubah yuran ${esc(st.name)}</h2><p class="subtitle">Bil sedia ada kekal. Bulan baharu ikut tetapan ini.</p><form>${feeFieldsHtml(set, 'ef', st)}<div class="btn-row"><button class="secondary" type="button" data-close>Batal</button><button class="primary" type="submit">Simpan</button></div></form>`, (sh) => {
    bindFeeFields(sh, 'ef');
    sh.querySelector('form').onsubmit = async (ev) => { ev.preventDefault(); try { const r = await api(`/api/admin/students/${encodeURIComponent(st.id)}/fee`, { method: 'PUT', body: Object.fromEntries(new FormData(ev.target)) }); closeSheet(); notify(r.bills_created ? `Yuran disimpan. ${r.bills_created} bil dijana.` : 'Yuran disimpan.'); await adminPupil(); } catch (err) { notify(err.message); } };
  });
  app.querySelectorAll('[data-waive]').forEach((btn) => (btn.onclick = () => {
    const b = d.bills.find((x) => x.id === btn.dataset.waive);
    openSheet(`<h2>Kecualikan bil ${esc(monthLabel(b.month))}?</h2><p class="subtitle">${esc(st.name)} · ${rm(b.amount_sen)}. Ibu bapa tidak perlu bayar bil ini.</p><form><div class="field"><label for="wv-note">Catatan <span class="muted">· pilihan</span></label><input id="wv-note" name="note" type="text" maxlength="200" placeholder="Contoh: bantuan asnaf"></div><div class="btn-row"><button class="secondary" type="button" data-close>Batal</button><button class="primary" type="submit">Kecualikan</button></div></form>`, (sh) => {
      sh.querySelector('form').onsubmit = async (ev) => { ev.preventDefault(); try { await api(`/api/admin/bills/${encodeURIComponent(b.id)}/waive`, { method: 'POST', body: { note: sh.querySelector('#wv-note').value } }); closeSheet(); notify('Bil dikecualikan.'); await adminPupil(); } catch (err) { notify(err.message); } };
    });
  }));
  if ($('#cash')) $('#cash').onclick = () => {
    const cid = newClientId();
    openSheet(`<h2>Rekod bayaran tunai</h2><p class="subtitle">${esc(st.name)}. Bil yang ditanda terus menjadi Dibayar.</p><form>${open.map((b) => `<label class="checkrow row-line"><input type="checkbox" name="bill" value="${esc(b.id)}" data-amt="${b.amount_sen}" checked><span class="who"><b>${esc(monthLabel(b.month))} · ${rm(b.amount_sen)}</b>${b.status === 'pending' ? '<small>Ada pindahan bank menunggu semakan</small>' : ''}</span></label>`).join('')}<div class="field"><label for="cs-date">Tarikh terima</label><input id="cs-date" name="paid_on" type="date" max="${todayIso()}" value="${todayIso()}"></div><div class="field"><label for="cs-ref">No. resit <span class="muted">· pilihan</span></label><input id="cs-ref" name="reference" type="text" maxlength="40"></div><div class="btn-row"><button class="secondary" type="button" data-close>Batal</button><button class="primary" type="submit" id="cs-btn">Rekod ${rm(open.reduce((a, b) => a + b.amount_sen, 0))}</button></div></form>`, (sh) => {
      const ticked = () => [...sh.querySelectorAll('[name=bill]')].filter((c) => c.checked);
      sh.querySelectorAll('[name=bill]').forEach((c) => (c.onchange = () => { sh.querySelector('#cs-btn').textContent = 'Rekod ' + rm(ticked().reduce((a, x) => a + Number(x.dataset.amt), 0)); sh.querySelector('#cs-btn').disabled = !ticked().length; }));
      sh.querySelector('form').onsubmit = async (ev) => { ev.preventDefault(); try { await api('/api/admin/payments/cash', { method: 'POST', body: { client_id: cid, student_id: st.id, bill_ids: ticked().map((c) => c.value), paid_on: sh.querySelector('#cs-date').value, reference: sh.querySelector('#cs-ref').value } }); closeSheet(); notify('Bayaran tunai direkod.'); await adminPupil(); refreshBadges(); } catch (err) { notify(err.message); } };
    });
  };
}

// ---- Yuran -------------------------------------------------------------------

async function adminFees() {
  if (!state.feeTab) await refreshBadges();
  const tab = state.feeTab || (badgeCounts.payments ? 'check' : 'status');
  const tabs = `<div class="filter-chips" role="tablist">${[['status', 'Status yuran'], ['check', 'Semak bayaran']].map(([k, l]) => `<button class="chip ${k === tab ? 'selected' : ''}" role="tab" aria-selected="${k === tab}" data-tab="${k}">${l}${k === 'check' && badgeCounts.payments ? ` · ${badgeCounts.payments}` : ''}</button>`).join('')}</div>`;
  if (tab === 'check') await feeCheck(tabs); else await feeStatus(tabs);
  app.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { state.feeTab = b.dataset.tab; adminFees(); }));
}

async function feeStatus(tabs) {
  const d = await api('/api/admin/pupils');
  const f = state.feeFilter || 'owed';
  const groups = { owed: (s) => s.owed_sen > 0, pending: (s) => s.pending > 0, clear: (s) => !s.owed_sen && !s.pending, all: () => true };
  const list = d.students.filter(groups[f]).sort((a, b) => b.owed_sen - a.owed_sen || a.name.localeCompare(b.name));
  const owed = d.students.reduce((a, s) => a + s.owed_sen, 0);
  const families = new Set(d.students.filter((s) => s.owed_sen).flatMap((s) => s.guardians.map((g) => g.id))).size;
  const reminderLine = (s) => {
    const withEmail = s.guardians.filter((g) => g.email);
    if (!s.guardians.length) return 'Tiada ibu bapa dipautkan';
    if (!withEmail.length) return 'Tiada email · hantar melalui WhatsApp';
    const last = withEmail.map((g) => g.last_reminder).filter(Boolean).sort().pop();
    const res = withEmail.find((g) => g.last_reminder === last)?.last_reminder_result || '';
    return last ? `Peringatan terakhir ${shortDate(last)}${res.startsWith('skipped') ? ' · email belum dihidupkan' : res.startsWith('failed') ? ' · gagal dihantar' : ''}` : 'Belum ada peringatan';
  };
  const waMsg = (s, g) => `Assalamualaikum ${g.name}. Peringatan yuran Halaqah untuk ${s.name}: ${rm(s.owed_sen)} belum dibayar (sejak ${monthLabel(s.oldest_unpaid)}). Boleh semak dan bayar di portal Halaqah. Terima kasih.`;
  app.innerHTML = heading('Yuran', `Bulan semasa: ${esc(monthLabel(d.month))}.`) + tabs +
    `<div class="tiles">${tile('Tertunggak', rm(owed), `${d.students.filter((s) => s.owed_sen).length} pelajar · ${families} keluarga`, owed > 0)}${tile('Menunggu semakan', d.students.filter((s) => s.pending).length, 'pelajar', false, 'feesAdmin:check')}</div>
    <div class="filter-chips">${[['owed', 'Tertunggak'], ['pending', 'Menunggu semakan'], ['clear', 'Selesai'], ['all', 'Semua']].map(([k, l]) => `<button class="chip ${k === f ? 'selected' : ''}" data-ff="${k}">${l}</button>`).join('')}</div>
    <section class="card">${list.length ? list.map((s) => { const g = s.guardians.find((x) => !x.email) || s.guardians[0]; return `<div class="row-line"><button class="who as-link" data-pupil="${esc(s.id)}"><b>${esc(s.name)}</b><small>${esc(s.class_name)}${s.owed_sen ? ` · ${s.unpaid} bil sejak ${esc(monthLabel(s.oldest_unpaid))}` : s.last_paid ? ` · dibayar hingga ${esc(monthLabel(s.last_paid))}` : ''}</small>${s.owed_sen ? `<small>${esc(reminderLine(s))}</small>` : ''}</button><span class="right">${feePill(s)}${s.owed_sen && g ? `<a class="secondary wa small" target="_blank" rel="noopener" href="${esc(waLink(g.phone, waMsg(s, g)))}">${icon('message-circle')} WhatsApp</a>` : ''}</span></div>`; }).join('') : '<p class="subtitle">Tiada pelajar dalam senarai ini.</p>'}</section>`;
  app.querySelectorAll('[data-ff]').forEach((b) => (b.onclick = () => { state.feeFilter = b.dataset.ff; adminFees(); }));
  app.querySelectorAll('[data-pupil]').forEach((b) => (b.onclick = () => { state.pupilId = b.dataset.pupil; go('pupil'); }));
  bindJumps();
}

async function feeCheck(tabs) {
  const st = state.payStatus || 'submitted';
  const rows = await api(`/api/admin/payments?status=${st}`);
  const card = (p) => `<article class="enrol-card"><div class="top"><div><h3>${rm(p.amount_sen)}</h3><small>${esc(p.guardian_name || 'Tanpa akaun ibu bapa')} · ${esc(phoneLabel(p.guardian_phone))}</small></div>${p.status === 'submitted' ? pill('wait', 'Perlu disemak') : p.status === 'confirmed' ? pill('ok', p.method === 'cash' ? 'Tunai' : 'Disahkan') : pill('late', 'Ditolak')}</div>
    <div class="meta"><div><span>No. rujukan</span><b class="mono">${esc(p.reference)}</b></div><div><span>Tarikh bayar</span>${esc(shortDate(p.paid_on))}</div><div><span>Dihantar</span>${esc(shortDate(p.created_at))}</div>${p.decided_by_name ? `<div><span>Disemak oleh</span>${esc(p.decided_by_name)} · ${esc(shortDate(p.decided_at))}</div>` : ''}${p.reason ? `<div><span>Sebab</span>${esc(p.reason)}</div>` : ''}</div>
    ${p.bills.map((b) => `<div class="kv"><span>${esc(b.student_name)} · ${esc(monthLabel(b.month))}</span><b>${rm(b.amount_sen)}</b></div>`).join('')}
    ${p.bills_total_sen !== p.amount_sen ? `<div class="notice warn">Jumlah dipindahkan ${rm(p.amount_sen)} tidak sama dengan jumlah bil ${rm(p.bills_total_sen)}.</div>` : ''}
    ${p.status === 'submitted' ? `<p class="muted-note">Semak penyata bank: jumlah dan nombor rujukan ini mesti ada sebelum disahkan.</p><div class="btn-row"><button class="primary" data-confirm="${esc(p.id)}">Sahkan bayaran</button><button class="secondary danger" data-rejectpay="${esc(p.id)}">Tolak</button></div>` : ''}</article>`;
  app.innerHTML = heading('Yuran', 'Sahkan pindahan bank selepas semak penyata.') + tabs +
    `<div class="filter-chips">${[['submitted', 'Perlu disemak'], ['confirmed', 'Disahkan'], ['rejected', 'Ditolak']].map(([k, l]) => `<button class="chip ${k === st ? 'selected' : ''}" data-ps="${k}">${l}</button>`).join('')}</div>` +
    (rows.length ? rows.map(card).join('') : `<div class="notice">${st === 'submitted' ? 'Tiada bayaran untuk disemak.' : 'Tiada rekod.'}</div>`);
  app.querySelectorAll('[data-ps]').forEach((b) => (b.onclick = () => { state.payStatus = b.dataset.ps; adminFees(); }));
  const decide = async (id, body, msg) => { try { await api(`/api/admin/payments/${encodeURIComponent(id)}/decide`, { method: 'POST', body }); closeSheet(); notify(msg); await refreshBadges(); await adminFees(); } catch (err) { notify(err.message); } };
  app.querySelectorAll('[data-confirm]').forEach((b) => (b.onclick = () => {
    const p = rows.find((x) => x.id === b.dataset.confirm);
    openSheet(`<h2>Sahkan ${rm(p.amount_sen)}?</h2><p class="subtitle">Rujukan ${esc(p.reference)} daripada ${esc(p.guardian_name || '')}. ${p.bills.length} bil akan menjadi Dibayar.</p><div class="btn-row"><button class="secondary" data-close>Batal</button><button class="primary" id="do-confirm">Sahkan</button></div>`, (sh) => { sh.querySelector('#do-confirm').onclick = () => decide(p.id, { action: 'confirm' }, 'Bayaran disahkan.'); });
  }));
  app.querySelectorAll('[data-rejectpay]').forEach((b) => (b.onclick = () => {
    const p = rows.find((x) => x.id === b.dataset.rejectpay);
    openSheet(`<h2>Tolak bayaran ${esc(p.reference)}?</h2><p class="subtitle">Bil kembali belum dibayar dan ibu bapa nampak sebab ini.</p><form><div class="field"><label for="rp-reason">Sebab</label><textarea id="rp-reason" rows="3" maxlength="300" required placeholder="Contoh: tiada dalam penyata bank"></textarea></div><div class="btn-row"><button class="secondary" type="button" data-close>Batal</button><button class="primary" type="submit">Tolak bayaran</button></div></form>`, (sh) => {
      sh.querySelector('form').onsubmit = (ev) => { ev.preventDefault(); const reason = sh.querySelector('#rp-reason').value.trim(); if (!reason) { notify('Isi sebab.'); return; } decide(p.id, { action: 'reject', reason }, 'Bayaran ditolak.'); };
    });
  }));
}

// ---- Lagi & Tetapan yuran ----------------------------------------------------

async function adminMore() {
  app.innerHTML = heading('Lagi', 'Tetapan kelas, pengguna dan yuran.') + `<section class="card">${[['classes', 'layers', 'Kelas', 'Tambah kelas dan lihat senarai mengikut kelas'], ['people', 'user-plus', 'Pengguna & akses', 'Cikgu, ibu bapa dan admin'], ['template', 'sliders', 'Template pembelajaran', 'Medan dalam borang cikgu'], ['feeSettings', 'credit-card', 'Tetapan yuran', 'Jumlah, tarikh, akaun bank dan WhatsApp admin']].map(([v, ic, t, s]) => `<button class="row-line as-button" data-go="${v}"><span class="who"><b>${icon(ic)} ${t}</b><small>${s}</small></span><span class="right">${icon('chevron-right')}</span></button>`).join('')}</section>`;
  app.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => go(b.dataset.go)));
}

async function adminFeeSettings() {
  const s = await api('/api/admin/fee-settings');
  state.feeSet = s;
  const day = (name, v, label) => `<div class="field"><label for="fs-${name}">${label}</label><select id="fs-${name}" name="${name}">${Array.from({ length: 28 }, (_, i) => i + 1).map((n) => `<option ${n === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div>`;
  app.innerHTML = `<button class="secondary back" id="back">${icon('arrow-left')} Lagi</button>` + heading('Tetapan yuran', 'Dipakai untuk semua pelajar dengan yuran biasa.') +
    `<div class="notice">Gunakan maklumat contoh sahaja sehingga pilot diluluskan untuk data sebenar.</div>
    <form id="fs-form"><section class="card"><h2>Yuran & tarikh</h2><div class="field"><label for="fs-fee">Yuran bulanan seorang (RM)</label><input id="fs-fee" name="fee" type="text" inputmode="decimal" value="${(s.fee_sen / 100).toFixed(2)}"><div class="hint">RM 0 bermaksud tiada bil dijana.</div></div><div class="grid-2f">${day('bill_day', s.bill_day, 'Bil dijana pada hari')}${day('due_day', s.due_day, 'Akhir bayar pada hari')}</div><div class="field"><label for="fs-rem">Hantar peringatan setiap</label><select id="fs-rem" name="reminder_days">${[3, 5, 7, 10, 14, 30].map((n) => `<option value="${n}" ${n === s.reminder_days ? 'selected' : ''}>${n} hari</option>`).join('')}</select><div class="hint">Email pertama pada hari bil, kemudian mengikut selang ini sehingga bil dibayar.</div></div></section>
    <section class="card"><h2>Akaun bank surau</h2><div class="field"><label for="fs-bank">Nama bank</label><input id="fs-bank" name="bank_name" type="text" maxlength="60" value="${esc(s.bank_name)}"></div><div class="field"><label for="fs-acc">Nombor akaun</label><input id="fs-acc" name="account_no" type="text" inputmode="numeric" maxlength="30" value="${esc(s.account_no)}"></div><div class="field"><label for="fs-holder">Nama pemegang akaun</label><input id="fs-holder" name="account_holder" type="text" maxlength="80" value="${esc(s.account_holder)}"></div><div class="field"><label for="fs-wa">WhatsApp admin untuk resit</label><input id="fs-wa" name="admin_whatsapp" type="tel" inputmode="tel" value="${esc(s.admin_whatsapp ? phoneLabel(s.admin_whatsapp) : '')}"></div></section>
    <button class="primary wide" type="submit">Simpan tetapan</button></form>
    <section class="card"><h2>Bil & peringatan</h2><div class="kv"><span>Email peringatan</span><b>${s.email_on ? 'Hidup' : 'Belum dihidupkan'}</b></div><p class="muted-note">${s.email_on ? 'Email dihantar setiap pagi kepada ibu bapa yang ada bil lewat.' : 'Email belum dihidupkan. Bil tetap dijana setiap hari, dan ibu bapa tanpa email boleh diingatkan melalui WhatsApp di halaman Yuran.'}</p><div class="btn-row"><button class="secondary" id="run-bills">Jana bil sekarang</button></div></section>`;
  $('#back').onclick = () => go('more');
  $('#fs-form').onsubmit = async (e) => { e.preventDefault(); try { await api('/api/admin/fee-settings', { method: 'PUT', body: Object.fromEntries(new FormData(e.target)) }); notify('Tetapan yuran disimpan.'); await adminFeeSettings(); } catch (err) { notify(err.message); } };
  $('#run-bills').onclick = async () => { try { const r = await api('/api/admin/bills/run', { method: 'POST', body: {} }); notify(r.bills_created ? `${r.bills_created} bil baharu dijana.` : 'Semua bil sudah dijana.'); } catch (err) { notify(err.message); } };
}
