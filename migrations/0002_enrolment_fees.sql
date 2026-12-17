-- Parent sign-up, enrolments, monthly fees and payments.
-- Money is stored in sen (RM 30.00 = 3000) so totals never round wrongly.

CREATE TABLE guardian_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  email TEXT,
  address TEXT NOT NULL DEFAULT '',
  email_reminders INTEGER NOT NULL DEFAULT 1,
  consent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE enrolments (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  guardian_user_id TEXT NOT NULL REFERENCES users(id),
  child_name TEXT NOT NULL,
  date_of_birth TEXT NOT NULL,              -- YYYY-MM-DD
  level TEXT NOT NULL,                      -- 'Belum mula', 'Iqra’ 1'..'Iqra’ 6', 'Al-Quran'
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','waitlist','approved','rejected')),
  reason TEXT NOT NULL DEFAULT '',          -- shown to the parent when rejected or wait-listed
  decided_by TEXT REFERENCES users(id),
  decided_at TEXT,
  student_id TEXT REFERENCES students(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX enrolments_status ON enrolments(institution_id, status, created_at);
CREATE INDEX enrolments_guardian ON enrolments(guardian_user_id);

ALTER TABLE students ADD COLUMN date_of_birth TEXT;
ALTER TABLE students ADD COLUMN fee_type TEXT NOT NULL DEFAULT 'standard' CHECK (fee_type IN ('standard','special','exempt'));
ALTER TABLE students ADD COLUMN fee_amount_sen INTEGER;       -- only for fee_type 'special'
ALTER TABLE students ADD COLUMN first_bill_month TEXT;        -- YYYY-MM; NULL = no bills until admin sets it

CREATE TABLE fee_settings (
  institution_id TEXT PRIMARY KEY REFERENCES institutions(id),
  fee_sen INTEGER NOT NULL DEFAULT 0,       -- 0 = fees not set up yet, no bills are made
  bill_day INTEGER NOT NULL DEFAULT 1,
  due_day INTEGER NOT NULL DEFAULT 10,
  reminder_days INTEGER NOT NULL DEFAULT 7,
  bank_name TEXT NOT NULL DEFAULT '',
  account_no TEXT NOT NULL DEFAULT '',
  account_holder TEXT NOT NULL DEFAULT '',
  admin_whatsapp TEXT NOT NULL DEFAULT '',
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE bills (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  student_id TEXT NOT NULL REFERENCES students(id),
  month TEXT NOT NULL,                      -- YYYY-MM
  amount_sen INTEGER NOT NULL,
  due_date TEXT NOT NULL,                   -- YYYY-MM-DD
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','pending','paid','waived','cancelled')),
  paid_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (student_id, month)
);
CREATE INDEX bills_status ON bills(institution_id, status, month);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  guardian_user_id TEXT REFERENCES users(id),   -- NULL for cash recorded by admin with no parent account
  method TEXT NOT NULL CHECK (method IN ('bank','cash')),
  reference TEXT NOT NULL DEFAULT '',
  paid_on TEXT NOT NULL,                    -- YYYY-MM-DD
  amount_sen INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('submitted','confirmed','rejected')),
  reason TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id),
  decided_by TEXT REFERENCES users(id),
  decided_at TEXT,
  client_id TEXT NOT NULL,                  -- makes a repeated "Saya dah bayar" tap idempotent
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (institution_id, client_id)
);
CREATE INDEX payments_status ON payments(institution_id, status, created_at);

CREATE TABLE payment_bills (
  payment_id TEXT NOT NULL REFERENCES payments(id),
  bill_id TEXT NOT NULL REFERENCES bills(id),
  PRIMARY KEY (payment_id, bill_id)
);
CREATE INDEX payment_bills_bill ON payment_bills(bill_id);

CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  guardian_user_id TEXT NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL CHECK (channel IN ('email','whatsapp')),
  bill_ids TEXT NOT NULL,                   -- JSON array
  result TEXT NOT NULL,                     -- 'sent', 'skipped: …' or 'error: …'
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX reminders_guardian ON reminders(guardian_user_id, channel, sent_at);

CREATE TABLE signup_attempts (
  ip_hash TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL
);

-- Fee settings row for every existing institution; amounts stay 0 until admin sets them.
INSERT INTO fee_settings (institution_id) SELECT id FROM institutions;
