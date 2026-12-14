-- Halaqah pilot schema. Every row carries institution_id so more institutions can be added later.
CREATE TABLE institutions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  name TEXT NOT NULL,
  login_id TEXT NOT NULL UNIQUE,            -- phone number, digits only (60xxxxxxxxx)
  password_hash TEXT,                       -- NULL until the invite is accepted
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id),
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  role TEXT NOT NULL CHECK (role IN ('admin','teacher','guardian')),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE classes (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  name TEXT NOT NULL,
  schedule TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE class_teachers (
  class_id TEXT NOT NULL REFERENCES classes(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (class_id, user_id)
);

CREATE TABLE students (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  class_id TEXT NOT NULL REFERENCES classes(id),
  name TEXT NOT NULL,
  current_book TEXT NOT NULL DEFAULT 'Iqra’ 1',
  current_page INTEGER NOT NULL DEFAULT 1,
  current_surah TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE guardian_links (
  guardian_user_id TEXT NOT NULL REFERENCES users(id),
  student_id TEXT NOT NULL REFERENCES students(id),
  relationship TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (guardian_user_id, student_id)
);

CREATE TABLE templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  version INTEGER NOT NULL,
  config TEXT NOT NULL,                      -- JSON: focus, tajwid, note, statuses[], topics[]
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (institution_id, version)
);

CREATE TABLE records (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  student_id TEXT NOT NULL REFERENCES students(id),
  class_id TEXT NOT NULL REFERENCES classes(id),
  teacher_id TEXT NOT NULL REFERENCES users(id),
  session_date TEXT NOT NULL,               -- YYYY-MM-DD, Asia/Kuala_Lumpur
  book TEXT NOT NULL,
  page INTEGER NOT NULL,
  surah TEXT,
  assessment TEXT NOT NULL,                 -- label text as saved; survives template changes
  focus TEXT NOT NULL DEFAULT '[]',
  next_action TEXT NOT NULL,
  tajwid_topic TEXT,
  tajwid_mastery TEXT,
  note TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  template_version INTEGER NOT NULL,
  client_id TEXT NOT NULL,                  -- makes a repeated Simpan tap idempotent
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (institution_id, client_id)
);
CREATE INDEX records_student ON records(student_id, created_at DESC);

CREATE TABLE attendance (
  student_id TEXT NOT NULL REFERENCES students(id),
  session_date TEXT NOT NULL,
  institution_id TEXT NOT NULL REFERENCES institutions(id),
  status TEXT NOT NULL CHECK (status IN ('Hadir','Tidak hadir','Berizin')),
  marked_by TEXT NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (student_id, session_date)
);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_attempts (
  login_id TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  institution_id TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
