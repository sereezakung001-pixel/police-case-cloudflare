export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  ADMIN_PIN?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_GROUP_CHAT_ID?: string;
  TELEGRAM_ENABLED?: string;
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  LINE_GROUP_ID?: string;
  LINE_ENABLED?: string;
  NOTIFY_ON_CHAT?: string;
  DIGEST_ENABLED?: string;
  DIGEST_TIME?: string;
  DIGEST_WEEKDAYS_ONLY?: string;
}

export interface SheetMetaRow {
  id: string;
  label: string;
  actual_sheet: string | null;
  exists_flag: number;
  sheet_type: string;
  year_be: number;
  total_cases: number;
  unsent_cases: number;
  pending_cases: number;
  over_5m_cases: number;
  sort_order: number;
}

export interface CaseRow {
  id?: number;
  sheet_id: string;
  year_be: number;
  row_num: number;
  seq: string;
  case_key: string;
  case_num: string;
  case_year: string;
  investigator: string;
  investigator_raw: string;
  charge: string;
  incident_date: string;
  report_date: string;
  received_date: string;
  received_iso: string;
  received_month_key: string;
  received_month_label: string;
  suspect_status: string;
  due_419_date: string;
  extend_count: string;
  extend_until: string;
  over_419: number | boolean;
  not_over_419: number | boolean;
  days_to_419: number | null;
  due_soon_419: number | boolean;
  inv_result: string;
  send_no: string;
  sent_date: string;
  pros_result: string;
  remarks: string;
  status: string;
  is_pending: number | boolean;
  is_unsent: number | boolean;
  duration_days: number | null;
  duration_months: number | null;
  duration_text: string;
  age_bucket: string;
  over_5_months: number | boolean;
  over_6_months: number | boolean;
  data_quality: string;
}

export interface InvestigatorRow {
  id: string;
  rank: string;
  first_name: string;
  last_name: string;
  name: string;
  position: string;
  remarks: string;
  active: number | boolean;
  sort_order: number;
}

export interface WbChunkRef {
  sheet_id: string;
  year_be: number;
  key: string;
  count: number;
}

export interface WbManifest {
  version: number;
  chunks: WbChunkRef[];
  dq_keys: string[];
  total_cases: number;
  dq_total: number;
  dq_counts?: Record<string, number>;
  updated_at?: string;
}

export interface DataQualityIssueRow {
  category: string;
  category_label: string;
  severity: string;
  sheet_id: string;
  year_be: number;
  row_num: number;
  case_key: string;
  investigator: string;
  detail: string;
}

export interface ChatMessageRow {
  id: number;
  sheet_id: string;
  case_key: string;
  sender_name: string;
  sender_role: string;
  stage: string;
  message: string;
  created_at: string;
}

export interface FollowupNoteRow {
  note_key: string;
  sheet_id: string;
  case_key: string;
  note: string;
  followup_status: string;
  updated_at: string;
}

export interface NotificationConfig {
  telegram_enabled: boolean;
  telegram_bot_token: string;
  telegram_group_chat_id: string;
  line_enabled: boolean;
  line_channel_access_token: string;
  line_group_id: string;
  notify_on_chat: boolean;
  digest_enabled: boolean;
  digest_time: string;
  digest_weekdays_only: boolean;
  last_digest_date: string;
}

export interface ContactEntry {
  telegram_chat_id?: string;
  line_user_id?: string;
}
