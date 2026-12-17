# Halaqah pilot (Cloudflare Workers + D1)

Pilot slice for one surau: Mengaji + Tajwid, real logins, shared records, plus parent sign-up, enrolment and fees (branch `feat/enrolment-fees`).
The browser-only demo in `dist/` is unchanged apart from a phone readability fix in `dist/style.css`.

## What is here

- `src/worker.js`: API on Cloudflare Workers. Sessions in an HttpOnly cookie, CSRF header check, login lockout, every query scoped by institution.
- `migrations/0001_init.sql`: D1 schema (institutions, users, roles, classes, students, guardian links, templates, records, attendance, invites, sessions, audit log).
- `seed/synthetic.sql`: synthetic data only. No real student data goes into development.
- `web/`: the real app (login, invite, teacher, guardian and admin screens). `scripts/build.mjs` copies it with the shared assets into `public/`.
- `tests/acceptance.mjs`: API acceptance tests AT1 to AT12 from the pilot plan.
- `migrations/0002_enrolment_fees.sql`: parent profiles, enrolments, per-child fee, fee settings, bills, payments, reminders.
- `web/fees.js` (parent: Daftar akaun, Anak saya, Yuran, Bayar) and `web/admin.js` (admin: Ringkasan, Pendaftaran, Pelajar, Yuran, Lagi > Tetapan yuran).
- `tests/fees.mjs`: fee and enrolment checks F0 to F12.
- `scripts/local-server.mjs`: runs the Worker on Node 22 with `node:sqlite` standing in for D1, so it can be tried without wrangler.

## Fees in short

- Parents sign up at `#/daftar` (name, phone, address, password; email optional), then enrol a child under Anak saya. Admin approves, waitlists or rejects under Pendaftaran and puts the child in a class with a fee.
- Each child has a standard, special or exempt fee and a first bill month. Bills are made on the bill day (default the 1st), due on the due day (default the 10th).
- Parents pay by bank transfer, enter the reference and tap "Saya dah bayar", with a WhatsApp button to the admin. Admin confirms or rejects under Yuran > Semak bayaran. Admin can also record cash or waive a bill.
- Reminder emails go on the bill day and then every few days until paid, only when email is switched on (see `wrangler.toml`). Until then each reminder is logged as skipped.
- Existing pupils get no bills until admin sets their first bill month on the pupil page.

## Run locally

```
npm install
npm run db:migrate
npm run db:seed
npm run dev            # http://127.0.0.1:8787
npm run admin:invite   # prints a one-time invite link for the seeded admin
npm test               # with dev running in another terminal
```

Without wrangler (Node 22, nothing to install):

```
npm run dev:local -- --fresh     # http://127.0.0.1:8790, synthetic data in .local/
export HALAQAH_BASE=http://127.0.0.1:8790 HALAQAH_SQLITE=.local/halaqah.sqlite
npm test                         # pilot checks
npm run test:fees                # fee and enrolment checks
```

`POST /__dev/run-daily` with `{"now":"2027-02-01T00:00:00Z"}` runs the daily bill and reminder job on the local server only.

`npm run demo` still serves the old browser-only demo from `dist/`.

## Login

Admin adds a person and gets a one-time invite link (7 days) to send on WhatsApp. The person opens it and sets a password. Login ID is the phone number (`012-…` and `6012…` both work).

## Staging

The D1 database `halaqah-staging` exists (APAC, synthetic data loaded, migration 0001 recorded). The Worker is deployed from a computer signed in to Cloudflare:

```
npm install
npx wrangler login
npm run deploy:staging
npm run admin:invite -- --env staging --base https://halaqah-staging.svanistelrooy901.workers.dev
```

## Not done yet (needs Mamu)

- Workers Paid (USD 5/month) before real passwords, for the password hashing CPU time.
- A staging deploy, to check on a real phone (AT13).
- Domain or URL for the pilot.
- The official curriculum and template content (the seeded template is an example).
- Fees: the real monthly fee, the surau bank account and the admin WhatsApp number (Lagi > Tetapan yuran).
- Fees: migration 0002 on staging, the daily cron, and an email sender (Workers Paid plus a sending domain). Turnstile keys if sign-up gets spam.
