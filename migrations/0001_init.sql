-- Cloudflare D1 Schema for Police Case Tracking System (สภ.เมืองนครปฐม)

CREATE TABLE IF NOT EXISTS sheets_meta (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  actual_sheet TEXT,
  exists_flag INTEGER NOT NULL DEFAULT 1,
  sheet_type TEXT NOT NULL DEFAULT '',
  year_be INTEGER NOT NULL DEFAULT 0,
  total_cases INTEGER NOT NULL DEFAULT 0,
  unsent_cases INTEGER NOT NULL DEFAULT 0,
  pending_cases INTEGER NOT NULL DEFAULT 0,
  over_5m_cases INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id TEXT NOT NULL,
  year_be INTEGER NOT NULL DEFAULT 0,
  row_num INTEGER NOT NULL DEFAULT 0,
  seq TEXT NOT NULL DEFAULT '',
  case_key TEXT NOT NULL,
  case_num TEXT NOT NULL DEFAULT '',
  case_year TEXT NOT NULL DEFAULT '',
  investigator TEXT NOT NULL,
  investigator_raw TEXT NOT NULL DEFAULT '',
  charge TEXT NOT NULL DEFAULT '',
  incident_date TEXT NOT NULL DEFAULT '',
  report_date TEXT NOT NULL DEFAULT '',
  received_date TEXT NOT NULL DEFAULT '',
  received_iso TEXT NOT NULL DEFAULT '',
  received_month_key TEXT NOT NULL DEFAULT '',
  received_month_label TEXT NOT NULL DEFAULT '',
  suspect_status TEXT NOT NULL DEFAULT '',
  due_419_date TEXT NOT NULL DEFAULT '',
  extend_count TEXT NOT NULL DEFAULT '',
  extend_until TEXT NOT NULL DEFAULT '',
  over_419 INTEGER NOT NULL DEFAULT 0,
  not_over_419 INTEGER NOT NULL DEFAULT 0,
  days_to_419 INTEGER,
  due_soon_419 INTEGER NOT NULL DEFAULT 0,
  inv_result TEXT NOT NULL DEFAULT '',
  send_no TEXT NOT NULL DEFAULT '',
  sent_date TEXT NOT NULL DEFAULT '',
  pros_result TEXT NOT NULL DEFAULT '',
  remarks TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  is_pending INTEGER NOT NULL DEFAULT 0,
  is_unsent INTEGER NOT NULL DEFAULT 0,
  duration_days INTEGER,
  duration_months REAL,
  duration_text TEXT NOT NULL DEFAULT '',
  age_bucket TEXT NOT NULL DEFAULT '',
  over_5_months INTEGER NOT NULL DEFAULT 0,
  over_6_months INTEGER NOT NULL DEFAULT 0,
  data_quality TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_cases_sheet ON cases(sheet_id);
CREATE INDEX IF NOT EXISTS idx_cases_year ON cases(year_be);
CREATE INDEX IF NOT EXISTS idx_cases_inv ON cases(investigator);
CREATE INDEX IF NOT EXISTS idx_cases_status ON cases(status);
CREATE INDEX IF NOT EXISTS idx_cases_key ON cases(case_key);

CREATE TABLE IF NOT EXISTS investigators (
  id TEXT PRIMARY KEY,
  rank TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  position TEXT NOT NULL DEFAULT '',
  remarks TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS case_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  sender_role TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_case_messages_sheet_case ON case_messages(sheet_id, case_key);
CREATE INDEX IF NOT EXISTS idx_case_messages_id_desc ON case_messages(id DESC);

CREATE TABLE IF NOT EXISTS followup_notes (
  note_key TEXT PRIMARY KEY,
  sheet_id TEXT NOT NULL,
  case_key TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  followup_status TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS app_kv (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS data_quality_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL,
  category_label TEXT NOT NULL,
  severity TEXT NOT NULL,
  sheet_id TEXT NOT NULL,
  year_be INTEGER NOT NULL DEFAULT 0,
  row_num INTEGER NOT NULL DEFAULT 0,
  case_key TEXT NOT NULL DEFAULT '',
  investigator TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_dq_year ON data_quality_issues(year_be);
