import type {
  CaseRow,
  DataQualityIssueRow,
  Env,
  InvestigatorRow,
  SheetMetaRow,
  WbManifest,
} from "./types";

const TH_OFFSET_MS = 7 * 60 * 60 * 1000;

export function nowThDate(): Date {
  return new Date(Date.now() + TH_OFFSET_MS);
}

export function fmtThDt(d: Date = nowThDate(), withSeconds = false): string {
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyyBe = d.getUTCFullYear() + 543;
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  if (!withSeconds) return `${dd}/${mm}/${yyyyBe} ${hh}:${mi}`;
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${dd}/${mm}/${yyyyBe} ${hh}:${mi}:${ss}`;
}

export function fmtThDateOnly(d: Date = nowThDate()): string {
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyyBe = d.getUTCFullYear() + 543;
  return `${dd}/${mm}/${yyyyBe}`;
}

export function todayIsoTh(d: Date = nowThDate()): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function hhmmTh(d: Date = nowThDate()): string {
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mi}`;
}

export function noteKey(sheetId: string, caseKey: string): string {
  return `${sheetId.trim()}::${caseKey.trim()}`;
}

export function getAdminPin(env: Env): { pin: string; fromEnv: boolean } {
  const raw = (env.ADMIN_PIN || "").trim();
  return raw ? { pin: raw, fromEnv: true } : { pin: "1919", fromEnv: false };
}

async function hmacSignHex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function createAdminToken(env: Env): Promise<string> {
  const { pin } = getAdminPin(env);
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payload = `admin:${exp}`;
  const sig = await hmacSignHex(pin, payload);
  return `${exp}.${sig}`;
}

export async function verifyAdminToken(env: Env, token: string | undefined | null): Promise<boolean> {
  if (!token) return false;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return false;
  const exp = Number(parts[0]);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const { pin } = getAdminPin(env);
  const expected = await hmacSignHex(pin, `admin:${exp}`);
  return timingSafeEqual(parts[1], expected);
}

export function toApiCase(
  row: CaseRow,
  noteRec?: { note: string; followup_status: string; updated_at: string },
  chatRec?: {
    chat_count: number;
    latest_chat_message: string;
    latest_chat_sender: string;
    latest_chat_stage: string;
    latest_chat_at: string;
  }
) {
  return {
    row_num: row.row_num,
    seq: row.seq,
    sheet_id: row.sheet_id,
    year_be: row.year_be,
    case_key: row.case_key,
    case_num: row.case_num,
    case_year: row.case_year,
    investigator: row.investigator,
    investigator_raw: row.investigator_raw,
    charge: row.charge,
    incident_date: row.incident_date,
    report_date: row.report_date,
    received_date: row.received_date,
    received_iso: row.received_iso,
    received_month_key: row.received_month_key,
    received_month_label: row.received_month_label,
    suspect_status: row.suspect_status,
    due_419_date: row.due_419_date,
    extend_count: row.extend_count,
    extend_until: row.extend_until,
    over_419: Boolean(row.over_419),
    not_over_419: Boolean(row.not_over_419),
    days_to_419: row.days_to_419,
    due_soon_419: Boolean(row.due_soon_419),
    inv_result: row.inv_result,
    send_no: row.send_no,
    sent_date: row.sent_date,
    pros_result: row.pros_result,
    remarks: row.remarks,
    status: row.status,
    is_pending: Boolean(row.is_pending),
    is_unsent: Boolean(row.is_unsent),
    duration_days: row.duration_days,
    duration_months: row.duration_months,
    duration_text: row.duration_text,
    age_bucket: row.age_bucket,
    over_5_months: Boolean(row.over_5_months),
    over_6_months: Boolean(row.over_6_months),
    data_quality: row.data_quality,
    followup_note: noteRec?.note || "",
    followup_status: noteRec?.followup_status || "",
    followup_updated_at: noteRec?.updated_at || "",
    chat_count: chatRec?.chat_count || 0,
    latest_chat_message: chatRec?.latest_chat_message || "",
    latest_chat_sender: chatRec?.latest_chat_sender || "",
    latest_chat_stage: chatRec?.latest_chat_stage || "",
    latest_chat_at: chatRec?.latest_chat_at || "",
  };
}

export async function getKv<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db
    .prepare("SELECT value_json FROM app_kv WHERE key = ?")
    .bind(key)
    .first<{ value_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return null;
  }
}

export async function setKv(db: D1Database, key: string, value: unknown): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_kv (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    )
    .bind(key, JSON.stringify(value), fmtThDt(nowThDate(), true))
    .run();
}

export async function getKvMany<T>(db: D1Database, keys: string[]): Promise<Map<string, T>> {
  const result = new Map<string, T>();
  if (!keys.length) return result;
  const uniqueKeys = Array.from(new Set(keys));
  const batchSize = 50;
  for (let i = 0; i < uniqueKeys.length; i += batchSize) {
    const slice = uniqueKeys.slice(i, i + batchSize);
    const placeholders = slice.map(() => "?").join(", ");
    const { results } = await db
      .prepare(`SELECT key, value_json FROM app_kv WHERE key IN (${placeholders})`)
      .bind(...slice)
      .all<{ key: string; value_json: string }>();
    for (const row of results || []) {
      try {
        result.set(row.key, JSON.parse(row.value_json) as T);
      } catch {
        // Ignore malformed JSON row
      }
    }
  }
  return result;
}

export async function getManifest(db: D1Database): Promise<WbManifest | null> {
  const manifest = await getKv<WbManifest>(db, "wb::manifest");
  if (!manifest || manifest.version !== 2 || !Array.isArray(manifest.chunks)) {
    return null;
  }
  return manifest;
}

function normalizeSheetMeta(raw: any, idx: number): SheetMetaRow {
  return {
    id: String(raw?.id || ""),
    label: String(raw?.label || raw?.id || ""),
    actual_sheet: raw?.actual_sheet ?? null,
    exists_flag:
      raw?.exists_flag !== undefined ? (raw.exists_flag ? 1 : 0) : raw?.exists === false ? 0 : 1,
    sheet_type: String(raw?.sheet_type ?? raw?.type ?? ""),
    year_be: Number(raw?.year_be || 0),
    total_cases: Number(raw?.total_cases || 0),
    unsent_cases: Number(raw?.unsent_cases || 0),
    pending_cases: Number(raw?.pending_cases || 0),
    over_5m_cases: Number(raw?.over_5m_cases || 0),
    sort_order: raw?.sort_order !== undefined ? Number(raw.sort_order) : idx,
  };
}

function normalizeInvestigator(raw: any, idx: number): InvestigatorRow {
  return {
    id: String(raw?.id || ""),
    rank: String(raw?.rank || ""),
    first_name: String(raw?.first_name || ""),
    last_name: String(raw?.last_name || ""),
    name: String(raw?.name || ""),
    position: String(raw?.position || ""),
    remarks: String(raw?.remarks || ""),
    active: raw?.active === false || raw?.active === 0 ? 0 : 1,
    sort_order: raw?.sort_order !== undefined ? Number(raw.sort_order) : idx,
  };
}

export async function getSheetsMeta(db: D1Database): Promise<SheetMetaRow[]> {
  const manifest = await getManifest(db);
  if (manifest) {
    const rawList = (await getKv<any[]>(db, "wb::sheets_meta")) || [];
    return rawList.map((s, idx) => normalizeSheetMeta(s, idx));
  }
  const { results } = await db
    .prepare("SELECT * FROM sheets_meta ORDER BY sort_order ASC")
    .all<SheetMetaRow>();
  return results || [];
}

export async function getInvestigators(db: D1Database): Promise<InvestigatorRow[]> {
  const manifest = await getManifest(db);
  if (manifest) {
    const rawList = (await getKv<any[]>(db, "wb::investigators")) || [];
    return rawList.map((inv, idx) => normalizeInvestigator(inv, idx));
  }
  const { results } = await db
    .prepare("SELECT * FROM investigators ORDER BY sort_order ASC")
    .all<InvestigatorRow>();
  return results || [];
}

export async function resolveSheetId(db: D1Database, rawSheet: string): Promise<string> {
  const s = (rawSheet || "").trim();
  if (s === "ALL") return "ALL";
  const sheets = await getSheetsMeta(db);
  if (!sheets.length) return s || "รวม 69";
  const compact = s.replace(/\s+/g, "");
  for (const m of sheets) {
    if (m.id === s || m.actual_sheet === s || m.id.replace(/\s+/g, "") === compact) {
      return m.id;
    }
  }
  const active =
    sheets.find((m) => m.exists_flag === 1 && m.id === "รวม 69") ||
    sheets.find((m) => m.exists_flag === 1 && !m.id.includes("เตรียม") && m.total_cases > 0) ||
    sheets[0];
  return active.id;
}

export async function fetchCases(
  db: D1Database,
  sheet: string,
  minYearBe = 0
): Promise<CaseRow[]> {
  const manifest = await getManifest(db);
  const resolved = await resolveSheetId(db, sheet);

  if (manifest) {
    const matchingChunks =
      resolved === "ALL"
        ? manifest.chunks.filter((ch) => minYearBe <= 0 || ch.year_be >= minYearBe)
        : manifest.chunks.filter((ch) => ch.sheet_id === resolved);
    if (!matchingChunks.length) return [];
    const kvMap = await getKvMany<CaseRow[]>(
      db,
      matchingChunks.map((ch) => ch.key)
    );
    const out: CaseRow[] = [];
    for (const ch of matchingChunks) {
      const items = kvMap.get(ch.key) || [];
      for (const item of items) {
        if (!item.year_be && ch.year_be) {
          out.push({ ...item, year_be: ch.year_be });
        } else {
          out.push(item);
        }
      }
    }
    return out;
  }

  // Legacy SQL table fallback (zero downtime before first v2 sync)
  if (resolved === "ALL") {
    if (minYearBe > 0) {
      const { results } = await db
        .prepare("SELECT * FROM cases WHERE year_be >= ? ORDER BY year_be DESC, id ASC")
        .bind(minYearBe)
        .all<CaseRow>();
      return results || [];
    }
    const { results } = await db
      .prepare("SELECT * FROM cases ORDER BY year_be DESC, id ASC")
      .all<CaseRow>();
    return results || [];
  }
  const { results } = await db
    .prepare("SELECT * FROM cases WHERE sheet_id = ? ORDER BY id ASC")
    .bind(resolved)
    .all<CaseRow>();
  return results || [];
}

export async function fetchCasesForSheets(db: D1Database, sheetIds: string[]): Promise<CaseRow[]> {
  const uniqueSheets = Array.from(new Set(sheetIds.map((s) => s.trim()).filter(Boolean)));
  if (!uniqueSheets.length) return [];

  const manifest = await getManifest(db);
  if (manifest) {
    const targetSet = new Set(uniqueSheets);
    const matchingChunks = manifest.chunks.filter((ch) => targetSet.has(ch.sheet_id));
    if (!matchingChunks.length) return [];
    const kvMap = await getKvMany<CaseRow[]>(
      db,
      matchingChunks.map((ch) => ch.key)
    );
    const out: CaseRow[] = [];
    for (const ch of matchingChunks) {
      for (const item of kvMap.get(ch.key) || []) out.push(item);
    }
    return out;
  }

  const placeholders = uniqueSheets.map(() => "?").join(", ");
  const { results } = await db
    .prepare(`SELECT * FROM cases WHERE sheet_id IN (${placeholders})`)
    .bind(...uniqueSheets)
    .all<CaseRow>();
  return results || [];
}

export async function findCaseMeta(
  db: D1Database,
  sheetId: string,
  caseKey: string
): Promise<{ investigator: string; charge: string; status: string } | null> {
  const manifest = await getManifest(db);
  if (manifest) {
    const resolved = await resolveSheetId(db, sheetId);
    const rows = await fetchCases(db, resolved, 0);
    const found = rows.find((r) => r.case_key === caseKey);
    return found
      ? { investigator: found.investigator, charge: found.charge, status: found.status }
      : null;
  }
  const row = await db
    .prepare("SELECT investigator, charge, status FROM cases WHERE sheet_id = ? AND case_key = ? LIMIT 1")
    .bind(sheetId, caseKey)
    .first<{ investigator: string; charge: string; status: string }>();
  return row || null;
}

export async function getDataQualityIssues(
  db: D1Database,
  sheet = "ALL",
  minYearBe = 2569
): Promise<{ issues: DataQualityIssueRow[]; total: number }> {
  const manifest = await getManifest(db);
  const resolved = await resolveSheetId(db, sheet);

  if (manifest) {
    const dqKeys =
      Array.isArray(manifest.dq_keys) && manifest.dq_keys.length
        ? manifest.dq_keys
        : ["wb::dq_issues"];
    const kvMap = await getKvMany<DataQualityIssueRow[]>(db, dqKeys);
    const all: DataQualityIssueRow[] = [];
    for (const k of dqKeys) {
      for (const item of kvMap.get(k) || []) all.push(item);
    }
    const filtered = all.filter((item) => {
      if (resolved !== "ALL") return item.sheet_id === resolved;
      return minYearBe <= 0 || Number(item.year_be || 2569) >= minYearBe;
    });
    const total =
      resolved === "ALL" && minYearBe === 2569 && manifest.dq_total > filtered.length
        ? manifest.dq_total
        : filtered.length;
    return { issues: filtered.slice(0, 500), total };
  }

  // Legacy SQL table fallback
  if (resolved !== "ALL") {
    const { results } = await db
      .prepare("SELECT * FROM data_quality_issues WHERE sheet_id = ? ORDER BY id ASC LIMIT 500")
      .bind(resolved)
      .all<DataQualityIssueRow>();
    const list = results || [];
    return { issues: list, total: list.length };
  }
  const { results } = await db
    .prepare("SELECT * FROM data_quality_issues WHERE year_be >= ? ORDER BY id ASC LIMIT 500")
    .bind(minYearBe)
    .all<DataQualityIssueRow>();
  const list = results || [];
  return { issues: list, total: list.length };
}
