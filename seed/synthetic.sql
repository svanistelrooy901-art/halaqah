-- Synthetic data only. Never put real student, guardian or teacher details in this file.
INSERT INTO institutions (id, name, slug) VALUES
  ('inst-assaadah', 'Halaqah Al-Quran As-Sa’adah', 'as-saadah');

INSERT INTO templates (institution_id, version, config, created_by) VALUES
  ('inst-assaadah', 1, '{"focus":true,"tajwid":true,"note":true,"statuses":["Lancar","Perlu bimbingan","Perlu ulang"],"topics":["Ikhfa’","Izhar","Idgham","Iqlab","Mad asli","Qalqalah"]}', NULL);

INSERT INTO classes (id, institution_id, name, schedule) VALUES
  ('class-annur', 'inst-assaadah', 'Kumpulan An-Nur', 'Selasa & Khamis · 5.00–6.30 petang'),
  ('class-alfalah', 'inst-assaadah', 'Kumpulan Al-Falah', 'Isnin & Rabu · 5.00–6.30 petang');

INSERT INTO students (id, institution_id, class_id, name, current_book, current_page) VALUES
  ('stu-01', 'inst-assaadah', 'class-annur', 'Addeena Safiya', 'Iqra’ 4', 13),
  ('stu-02', 'inst-assaadah', 'class-annur', 'Muhammad Harith', 'Al-Quran', 16),
  ('stu-03', 'inst-assaadah', 'class-annur', 'Nur Aisyah', 'Iqra’ 4', 19),
  ('stu-04', 'inst-assaadah', 'class-annur', 'Adam Rayyan', 'Al-Quran', 22),
  ('stu-05', 'inst-assaadah', 'class-annur', 'Siti Maryam', 'Iqra’ 4', 25),
  ('stu-06', 'inst-assaadah', 'class-annur', 'Umar Hakim', 'Al-Quran', 28),
  ('stu-07', 'inst-assaadah', 'class-alfalah', 'Hana Sofea', 'Iqra’ 2', 8),
  ('stu-08', 'inst-assaadah', 'class-alfalah', 'Irfan Danish', 'Iqra’ 3', 11),
  ('stu-09', 'inst-assaadah', 'class-alfalah', 'Zara Alya', 'Iqra’ 1', 5);

-- First admin. No password yet: run `npm run admin:invite` to print an invite link for it.
INSERT INTO users (id, institution_id, name, login_id) VALUES
  ('user-admin', 'inst-assaadah', 'Pentadbir Contoh', '60100000001');
INSERT INTO user_roles (user_id, institution_id, role) VALUES
  ('user-admin', 'inst-assaadah', 'admin');

-- Fee settings start empty (fee 0 = no bills). Admin fills them in on Tetapan yuran.
INSERT OR IGNORE INTO fee_settings (institution_id) VALUES ('inst-assaadah');
