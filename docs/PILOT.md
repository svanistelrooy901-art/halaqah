# Halaqah pilot (Cloudflare Workers + D1)

Pilot slice for one surau: Mengaji + Tajwid, real logins, shared records. Yuran (fees) is out of scope.
The browser-only demo in `dist/` is unchanged apart from a phone readability fix in `dist/style.css`.

## What is here

- `src/worker.js`: API on Cloudflare Workers. Sessions in an HttpOnly cookie, CSRF header check, login lockout, every query scoped by institution.
- `migrations/0001_init.sql`: D1 schema (institutions, users, roles, classes, students, guardian links, templates, records, attendance, invites, sessions, audit log).
- `seed/synthetic.sql`: synthetic data only. No real student data goes into development.
- `web/`: the real app (login, invite, teacher, guardian and admin screens). `scripts/build.mjs` copies it with the shared assets into `public/`.
- `tests/acceptance.mjs`: API acceptance tests AT1 to AT12 from the pilot plan.

## Run locally

```
npm install
npm run db:migrate
npm run db:seed
npm run dev            # http://127.0.0.1:8787
npm run admin:invite   # prints a one-time invite link for the seeded admin
npm test               # with dev running in another terminal
```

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
