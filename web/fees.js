'use strict';
// Parent sign-up, "Anak saya", "Yuran" and shared helpers for fees. Loaded before app.js; uses its helpers at run time.

const rm = (sen) => 'RM ' + (Number(sen || 0) / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONTHS_MS = ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'];
const monthLabel = (ym) => (ym ? `${MONTHS_MS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` : '');
const shortDate = (iso) => (iso ? new Date(iso.length === 10 ? iso + 'T00:00:00+08:00' : iso).toLocaleDateString('ms-MY', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }) : '');
const todayIso = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const thisMonth = () => todayIso().slice(0, 7);
const addMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
const ageOf = (dob) => { if (!dob) return ''; const t = todayIso(); let a = Number(t.slice(0, 4)) - Number(dob.slice(0, 4)); if (t.slice(5) < dob.slice(5)) a--; return a >= 0 ? `${a} tahun` : ''; };
const pill = (cls, text) => `<span class="st st-${cls}">${esc(text)}</span>`;
const phoneLabel = (d) => { const s = String(d || ''); return s.startsWith('60') ? '0' + s.slice(2).replace(/^(\d{2})(\d{3,4})(\d{4})$/, '$1-$2 $3') : s; };
const waLink = (digits, text) => `https://wa.me/${encodeURIComponent(String(digits || '').replace(/\D/g, ''))}?text=${encodeURIComponent(text)}`;

function billPill(b) {
  if (b.status === 'paid') return pill('ok', 'Dibayar');
  if (b.status === 'pending') return pill('wait', 'Menunggu semakan');
  if (b.status === 'waived') return pill('mute', 'Dikecualikan');
  if (b.status === 'cancelled') return pill('mute', 'Dibatalkan');
  return b.due_date < todayIso() ? pill('late', 'Lewat') : pill('mute', 'Belum dibayar');
}
const ENROL_PILL = { new: ['new', 'Menunggu kelulusan'], waitlist: ['wait', 'Senarai menunggu'], approved: ['ok', 'Diluluskan'], rejected: ['late', 'Ditolak'] };

// Bottom sheet used for every confirm-with-details step.
function openSheet(inner, mount) {
  closeSheet();
  document.body.insertAdjacentHTML('beforeend', `<div class="overlay" id="sheet-overlay"></div><div class="sheet" id="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${inner}</div>`);
  $('#sheet-overlay').onclick = closeSheet;
  document.querySelectorAll('#sheet [data-close]').forEach((b) => (b.onclick = closeSheet));
  if (mount) mount($('#sheet'));
  $('#sheet').querySelector('input,select,textarea,button')?.focus();
}
function closeSheet() { $('#sheet')?.remove(); $('#sheet-overlay')?.remove(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

// ---- Sign up (public) -----------------------------------------------------------

let siteConfig = null;
async function loadConfig() { if (!siteConfig) { try { siteConfig = await api('/api/config'); } catch { siteConfig = {}; } } return siteConfig; }

async function signupView() {
  shell();
  const cfg = await loadConfig();
  app.innerHTML = `<section class="card auth-card"><p class="subtitle">${esc(cfg.institution || 'Halaqah Al-Quran As-Sa’adah')}</p><h1>Daftar sebagai ibu bapa</h1><p class="subtitle">Untuk ibu bapa atau penjaga yang ingin mendaftarkan anak ke kelas mengaji dan tajwid.</p>
  <form id="signup-form" novalidate>
    <div class="field"><label for="su-name">Nama penuh</label><input id="su-name" name="name" type="text" maxlength="80" autocomplete="name" required></div>
    <div class="field"><label for="su-phone">Nombor telefon (WhatsApp)</label><input id="su-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="012-345 6789" required><div class="hint">Nombor ini juga ID log masuk anda.</div></div>
    <div class="field"><label for="su-email">Email <span class="muted">· pilihan</span></label><input id="su-email" name="email" type="email" maxlength="120" autocomplete="email"><div class="hint">Untuk peringatan yuran bulanan. Boleh dibiarkan kosong.</div></div>
    <div class="field"><label for="su-address">Alamat rumah</label><textarea id="su-address" name="address" rows="3" maxlength="300" autocomplete="street-address" required></textarea></div>
    <div class="field"><label for="su-pw1">Kata laluan</label><input id="su-pw1" name="pw1" type="password" minlength="8" autocomplete="new-password" required><div class="hint">Sekurang-kurangnya 8 aksara.</div></div>
    <div class="field"><label for="su-pw2">Ulang kata laluan</label><input id="su-pw2" name="pw2" type="password" minlength="8" autocomplete="new-password" required></div>
    <div class="hp" aria-hidden="true"><label for="su-website">Laman web</label><input id="su-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
    <label class="consent"><input type="checkbox" name="consent" required><span>Saya bersetuju maklumat ini disimpan dan digunakan oleh ${esc(cfg.institution || 'Halaqah')} untuk urusan kelas dan yuran sahaja.</span></label>
    ${cfg.turnstile_site_key ? `<div class="cf-turnstile" data-sitekey="${esc(cfg.turnstile_site_key)}" data-language="ms"></div>` : ''}
    <button class="primary" type="submit" id="su-btn">Daftar akaun</button>
  </form><p class="subtitle center">Sudah ada akaun? <a href="#/masuk">Log masuk</a></p></section>`;
  if (cfg.turnstile_site_key && !window.turnstile) {
    const s = document.createElement('script'); s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js'; s.async = true; document.head.appendChild(s);
  } else if (window.turnstile) window.turnstile.render('.cf-turnstile');
  $('#signup-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    if (!f.get('name') || !f.get('phone') || !f.get('address')) { notify('Isi nama, telefon dan alamat.'); return; }
    if (String(f.get('pw1')).length < 8) { notify('Kata laluan mesti sekurang-kurangnya 8 aksara.'); return; }
    if (f.get('pw1') !== f.get('pw2')) { notify('Kata laluan tidak sama.'); return; }
    if (!f.has('consent')) { notify('Sila tandakan persetujuan untuk meneruskan.'); return; }
    const btn = $('#su-btn'); btn.disabled = true;
    try {
      await api('/api/signup', { method: 'POST', body: { name: f.get('name'), phone: f.get('phone'), email: f.get('email'), address: f.get('address'), password: f.get('pw1'), consent: true, website: f.get('website'), turnstile_token: f.get('cf-turnstile-response') || '' } });
      history.replaceState(null, '', '#/');
      notify('Akaun dibuat. Sekarang daftarkan anak anda.');
      await start('children');
    } catch (err) { btn.disabled = false; notify(err.message); if (window.turnstile) window.turnstile.reset(); }
  };
}

// ---- Parent: Anak saya ------------------------------------------------------------

async function guardianChildren() {
  const list = await api('/api/guardian/enrolments');
  const maxDob = `${Number(todayIso().slice(0, 4)) - 3}${todayIso().slice(4)}`;
  const status = list.length ? `<section class="card"><h2>Status pendaftaran</h2>${list.map((e) => `<div class="row-line"><div class="who"><b>${esc(e.child_name)}</b><small>Dihantar ${esc(shortDate(e.created_at))} · ${esc(e.level)}</small>${e.reason && e.status !== 'approved' ? `<small class="reason">${esc(e.reason)}</small>` : ''}</div><div class="right">${pill(...ENROL_PILL[e.status])}${e.class_name ? `<small>${esc(e.class_name)}</small>` : ''}</div></div>`).join('')}</section>` : '';
  app.innerHTML = heading('Anak saya', 'Daftarkan anak dan semak status permohonan.') + status + `<section class="card"><h2>Daftarkan anak</h2><form id="enrol-form">
    <div class="field"><label for="en-name">Nama penuh anak</label><input id="en-name" name="child_name" type="text" maxlength="80" placeholder="Seperti dalam MyKid / sijil lahir" required></div>
    <div class="field"><label for="en-dob">Tarikh lahir</label><input id="en-dob" name="date_of_birth" type="date" min="1930-01-01" max="${maxDob}" required><div class="hint" id="en-age">&nbsp;</div></div>
    <div class="field"><span class="field-label">Bacaan semasa</span><div class="chips">${[['iqra', 'Iqra’'], ['quran', 'Al-Quran'], ['none', 'Belum mula']].map(([v, l], i) => `<label class="chip"><input type="radio" name="kind" value="${v}" ${i === 0 ? 'checked' : ''}>${l}</label>`).join('')}</div></div>
    <div class="field" id="en-iqra-field"><label for="en-iqra">Iqra’ berapa?</label><select id="en-iqra" name="iqra">${[1, 2, 3, 4, 5, 6].map((n) => `<option value="Iqra’ ${n}">Iqra’ ${n}</option>`).join('')}</select><div class="hint">Tidak pasti? Pilih yang paling hampir. Cikgu akan semak semasa kelas pertama.</div></div>
    <div class="field"><label for="en-note">Catatan untuk cikgu <span class="muted">· pilihan</span></label><textarea id="en-note" name="note" rows="2" maxlength="300" placeholder="Contoh: pernah belajar di tadika"></textarea></div>
    <button class="primary wide" type="submit" id="en-btn">Hantar pendaftaran</button>
    <p class="muted-note">Admin akan menyemak dan menempatkan anak ke kelas. Anda akan nampak status di halaman ini.</p></form></section>`;
  const form = $('#enrol-form');
  $('#en-dob').oninput = () => { $('#en-age').textContent = ageOf($('#en-dob').value) ? 'Umur: ' + ageOf($('#en-dob').value) : ' '; };
  form.querySelectorAll('[name=kind]').forEach((r) => (r.onchange = () => { $('#en-iqra-field').hidden = form.kind.value !== 'iqra'; }));
  form.onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(form);
    const level = f.get('kind') === 'iqra' ? f.get('iqra') : f.get('kind') === 'quran' ? 'Al-Quran' : 'Belum mula';
    if (!f.get('child_name') || !f.get('date_of_birth')) { notify('Isi nama dan tarikh lahir anak.'); return; }
    $('#en-btn').disabled = true;
    try {
      await api('/api/guardian/enrolments', { method: 'POST', body: { child_name: f.get('child_name'), date_of_birth: f.get('date_of_birth'), level, note: f.get('note') } });
      notify('Pendaftaran dihantar. Admin akan menyemak.');
      await guardianChildren();
    } catch (err) { $('#en-btn').disabled = false; notify(err.message); }
  };
}

// ---- Parent: Yuran -----------------------------------------------------------------

async function guardianFees() {
  const d = await api('/api/guardian/fees');
  state.fees = d;
  const unpaid = d.bills.filter((b) => b.status === 'unpaid').sort((a, b) => a.month.localeCompare(b.month));
  const pending = d.bills.filter((b) => b.status === 'pending');
  const history = d.bills.filter((b) => ['paid', 'waived'].includes(b.status)).slice(0, 12);
  const owed = unpaid.reduce((a, b) => a + b.amount_sen, 0);
  const late = unpaid.filter((b) => b.due_date < todayIso());
  const rejected = d.payments.filter((p) => p.status === 'rejected' && p.decided_at && Date.parse(p.decided_at) > Date.now() - 30 * 864e5);
  let html = heading('Yuran', 'Bil bulanan untuk semua anak di bawah jagaan anda.');
  if (!d.has_children) {
    app.innerHTML = html + `<div class="notice">Bil yuran akan muncul selepas anak anda diluluskan ke kelas. <a href="#" data-go="children">Daftarkan anak</a>.</div>`;
    app.querySelector('[data-go]').onclick = (e) => { e.preventDefault(); go('children'); };
    return;
  }
  html += rejected.map((p) => `<div class="notice warn">Bayaran rujukan <b>${esc(p.reference)}</b> (${rm(p.amount_sen)}) tidak dapat disahkan: ${esc(p.reason)}. Bil berkaitan kembali belum dibayar.</div>`).join('');
  html += `<div class="owe-card"><small>Jumlah tertunggak</small><div class="big-amount">${rm(owed)}</div><small>${unpaid.length ? `${unpaid.length} bil${late.length ? ` · ${late.length} lewat dari tarikh akhir` : ''}` : pending.length ? 'Tiada tunggakan. Bayaran sedang disemak.' : 'Tiada tunggakan. Terima kasih.'}</small>${unpaid.length ? `<button class="primary" id="pay-btn">Bayar bil dipilih · <span id="pay-total">${rm(owed)}</span></button>` : ''}</div>`;
  if (unpaid.length || pending.length) {
    html += `<section class="card"><h2>Bil belum selesai</h2>${unpaid.map((b) => `<div class="row-line"><label class="checkrow"><input type="checkbox" data-bill="${esc(b.id)}" data-amt="${b.amount_sen}" checked><span class="who"><b>${esc(b.student_name)} · ${monthLabel(b.month)}</b><small>Akhir bayar ${esc(shortDate(b.due_date))}</small></span></label><div class="right"><b>${rm(b.amount_sen)}</b>${billPill(b)}</div></div>`).join('')}${pending.map((b) => `<div class="row-line"><span class="who"><b>${esc(b.student_name)} · ${monthLabel(b.month)}</b><small>${b.reference ? 'Ruj. ' + esc(b.reference) : ''}</small></span><div class="right"><b>${rm(b.amount_sen)}</b>${billPill(b)}</div></div>`).join('')}</section>`;
  } else if (!d.settings.fee_sen && !history.length) {
    html += '<div class="notice">Yuran bulanan belum ditetapkan oleh pengurusan kelas.</div>';
  }
  if (history.length) html += `<section class="card"><h2>Sejarah bayaran</h2>${history.map((b) => `<div class="row-line"><span class="who"><b>${esc(b.student_name)} · ${monthLabel(b.month)}</b><small>${b.status === 'paid' ? `Disahkan ${esc(shortDate(b.paid_at))}${b.reference ? ' · Ruj. ' + esc(b.reference) : ''}` : esc(b.note || 'Dikecualikan')}</small></span><div class="right"><b>${rm(b.amount_sen)}</b>${billPill(b)}</div></div>`).join('')}</section>`;
  html += `<section class="card"><h2>Peringatan yuran</h2><form id="remind-form"><div class="field"><label for="rm-email">Email untuk peringatan</label><input id="rm-email" name="email" type="email" maxlength="120" value="${esc(d.email)}" placeholder="nama@contoh.com"></div><label class="template-row"><input type="checkbox" name="on" ${d.email_reminders ? 'checked' : ''}> Hantar peringatan email sehingga bil dibayar</label><button class="secondary" type="submit">Simpan</button></form></section>`;
  app.innerHTML = html;
  const sel = () => [...app.querySelectorAll('[data-bill]')].filter((c) => c.checked);
  app.querySelectorAll('[data-bill]').forEach((c) => (c.onchange = () => { $('#pay-total').textContent = rm(sel().reduce((a, x) => a + Number(x.dataset.amt), 0)); $('#pay-btn').disabled = !sel().length; }));
  if ($('#pay-btn')) $('#pay-btn').onclick = () => { state.payBills = sel().map((c) => c.dataset.bill); state.payClientId = newClientId(); go('pay'); };
  $('#remind-form').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    try { await api('/api/guardian/profile', { method: 'PUT', body: { email: f.get('email'), email_reminders: f.has('on') } }); notify('Tetapan peringatan disimpan.'); } catch (err) { notify(err.message); }
  };
}

async function guardianPay() {
  const d = state.fees || await api('/api/guardian/fees');
  const bills = d.bills.filter((b) => (state.payBills || []).includes(b.id) && b.status === 'unpaid');
  if (!bills.length) { go('fees'); return; }
  const total = bills.reduce((a, b) => a + b.amount_sen, 0);
  const st = d.settings;
  const names = [...new Set(bills.map((b) => b.student_name))];
  const refHint = 'HQ-' + names[0].split(' ')[0].toUpperCase().replace(/[^A-Z]/g, '').slice(0, 10);
  const waText = (ref) => `Assalamualaikum admin. Saya sudah bayar yuran ${names.join(', ')} untuk ${[...new Set(bills.map((b) => monthLabel(b.month)))].join(', ')}. Jumlah ${rm(total)}${ref ? `, rujukan ${ref}` : ''}. Resit dilampirkan.`;
  app.innerHTML = heading('Bayar yuran', `${bills.length} bil dipilih · ${esc(names.join(', '))}`) + `<section class="card">
    <div class="step"><div class="n">1</div><div class="body"><h3>Pindahkan ${rm(total)} ke akaun surau</h3>${st.account_no ? `<div class="bank-box">${esc(st.bank_name)}<br><span class="num">${esc(st.account_no)}</span><br>${esc(st.account_holder)}<div class="btn-row"><button class="secondary" type="button" id="copy-acc">Salin no. akaun</button></div></div><p class="muted-note">Gunakan rujukan: <b>${esc(refHint)}</b> supaya mudah disemak.</p>` : '<div class="notice">Butiran akaun bank belum ditetapkan. Hubungi admin.</div>'}</div></div>
    <form id="pay-form"><div class="step"><div class="n">2</div><div class="body"><h3>Isi butiran pemindahan</h3>
      <div class="field"><label for="pf-ref">Nombor rujukan bank</label><input id="pf-ref" name="reference" type="text" maxlength="40" required autocomplete="off"></div>
      <div class="field"><label for="pf-date">Tarikh bayar</label><input id="pf-date" name="paid_on" type="date" max="${todayIso()}" value="${todayIso()}" required></div>
      <div class="field"><label for="pf-amt">Jumlah dipindahkan (RM)</label><input id="pf-amt" name="amount" type="text" inputmode="decimal" value="${(total / 100).toFixed(2)}" required></div></div></div>
    <div class="step"><div class="n">3</div><div class="body"><h3>Hantar untuk semakan</h3><button class="primary wide" type="submit" id="pf-btn">Saya dah bayar</button>
      ${st.admin_whatsapp ? `<a class="secondary wa wide" id="pf-wa" target="_blank" rel="noopener" href="${waLink(st.admin_whatsapp, waText(''))}">${icon('message-circle')} WhatsApp resit kepada admin</a><p class="muted-note">Butang WhatsApp membuka mesej siap ditulis: nama anak, bulan, jumlah dan nombor rujukan. Lampirkan gambar resit di WhatsApp jika perlu.</p>` : ''}
      <button class="secondary wide" type="button" id="pf-back">Kembali</button></div></div></form></section>
    <div class="notice">Selepas dihantar, bil bertukar ke <b>Menunggu semakan</b>. Bil menjadi <b>Dibayar</b> selepas admin menyemak penyata bank.</div>`;
  if ($('#copy-acc')) $('#copy-acc').onclick = async () => { try { await navigator.clipboard.writeText(st.account_no.replace(/\s/g, '')); notify('Nombor akaun disalin.'); } catch { notify('Salin nombor akaun secara manual.'); } };
  if ($('#pf-wa')) $('#pf-ref').oninput = () => { $('#pf-wa').href = waLink(st.admin_whatsapp, waText($('#pf-ref').value.trim())); };
  $('#pf-back').onclick = () => go('fees');
  $('#pay-form').onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    if (!String(f.get('reference')).trim()) { notify('Isi nombor rujukan bank.'); return; }
    $('#pf-btn').disabled = true;
    try {
      await api('/api/guardian/payments', { method: 'POST', body: { client_id: state.payClientId, bill_ids: bills.map((b) => b.id), reference: f.get('reference'), paid_on: f.get('paid_on'), amount: f.get('amount') } });
      state.payBills = null; state.fees = null;
      notify('Terima kasih. Bayaran dihantar untuk semakan admin.');
      await go('fees');
    } catch (err) { $('#pf-btn').disabled = false; notify(err.message); }
  };
}
