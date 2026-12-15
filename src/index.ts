import { Hono } from "hono";
import type { Context } from "hono";
import indexHtml from "../public/index.html?raw";
import stylesCss from "../public/static/styles.css?raw";
import appJs from "../public/static/app.js?raw";
import type {
  CaseRow,
  ChatMessageRow,
  Env,
  FollowupNoteRow,
  WbManifest,
} from "./types";
import {
  createAdminToken,
  fetchCases,
  fetchCasesForSheets,
  findCaseMeta,
  fmtThDt,
  getAdminPin,
  getDataQualityIssues,
  getInvestigators,
  getKv,
  getManifest,
  getSheetsMeta,
  hhmmTh,
  noteKey,
  nowThDate,
  resolveSheetId,
  setKv,
  toApiCase,
  todayIsoTh,
  verifyAdminToken,
} from "./helpers";
import {
  buildChatUpdateNotification,
  buildDailyDigestMessage,
  dispatchNotification,
  getMaskedNotificationConfig,
  loadContacts,
  loadNotificationConfig,
  saveContacts,
  saveNotificationConfig,
} from "./notifier";

const app = new Hono<{ Bindings: Env }>();

// No-cache middleware for root HTML & /static/*
app.use("*", async (c, next) => {
  await next();
  const path = new URL(c.req.url).pathname;
  if (path === "/" || path.startsWith("/static/")) {
    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
    c.header("Pragma", "no-cache");
    c.header("Expires", "0");
  }
});

async function requireAdmin(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  const token = c.req.header("X-Admin-Token");
  const ok = await verifyAdminToken(c.env, token);
  if (!ok) {
    return c.json({ detail: "ต้องเข้าสู่ระบบแอดมินก่อนดำเนินการ" }, 401);
  }
  return null;
}

async function loadNotesMap(db: D1Database): Promise<Map<string, FollowupNoteRow>> {
  const { results } = await db.prepare("SELECT * FROM followup_notes").all<FollowupNoteRow>();
  const map = new Map<string, FollowupNoteRow>();
  for (const r of results || []) map.set(r.note_key, r);
  return map;
}

async function loadChatSummaryMap(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT m.sheet_id, m.case_key, cnt.chat_count, m.message, m.sender_name, m.stage, m.created_at
       FROM case_messages m
       JOIN (
         SELECT sheet_id, case_key, MAX(id) AS max_id, COUNT(*) AS chat_count
         FROM case_messages
         GROUP BY sheet_id, case_key
       ) cnt ON m.id = cnt.max_id`
    )
    .all<{
      sheet_id: string;
      case_key: string;
      chat_count: number;
      message: string;
      sender_name: string;
      stage: string;
      created_at: string;
    }>();
  const map = new Map<
    string,
    {
      chat_count: number;
      latest_chat_message: string;
      latest_chat_sender: string;
      latest_chat_stage: string;
      latest_chat_at: string;
    }
  >();
  for (const r of results || []) {
    map.set(noteKey(r.sheet_id, r.case_key), {
      chat_count: r.chat_count,
      latest_chat_message: r.message,
      latest_chat_sender: r.sender_name,
      latest_chat_stage: r.stage,
      latest_chat_at: r.created_at,
    });
  }
  return map;
}

async function enrichCases(db: D1Database, rows: CaseRow[]) {
  const [notesMap, chatMap] = await Promise.all([loadNotesMap(db), loadChatSummaryMap(db)]);
  return rows.map((r) => {
    const k = noteKey(r.sheet_id, r.case_key);
    return toApiCase(r, notesMap.get(k), chatMap.get(k));
  });
}

function filterEnrichedCases(
  cases: ReturnType<typeof toApiCase>[],
  opts: {
    q?: string;
    status?: string;
    investigator?: string;
    age_bucket?: string;
    month?: string;
    only_unsent?: boolean;
    only_over_5m?: boolean;
    only_over_419?: boolean;
    only_due_soon_419?: boolean;
  }
) {
  const qLow = (opts.q || "").trim().toLowerCase();
  return cases.filter((c) => {
    if (opts.status && c.status !== opts.status) return false;
    if (opts.investigator && c.investigator !== opts.investigator) return false;
    if (opts.age_bucket && c.age_bucket !== opts.age_bucket) return false;
    if (opts.month && c.received_month_key !== opts.month) return false;
    if (opts.only_unsent && !c.is_unsent) return false;
    if (opts.only_over_5m && !c.over_5_months) return false;
    if (opts.only_over_419 && !c.over_419) return false;
    if (opts.only_due_soon_419 && !c.due_soon_419) return false;
    if (qLow) {
      const hay =
        `${c.case_key} ${c.investigator} ${c.charge} ${c.status} ${c.send_no} ${c.remarks} ${c.followup_note} ${c.followup_status} ${c.latest_chat_message} ${c.latest_chat_stage}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });
}

// ==================== ADMIN AUTH ====================
app.post("/api/admin/login", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { pin?: string };
  const { pin } = getAdminPin(c.env);
  if ((body.pin || "").trim() !== pin) {
    return c.json({ detail: "รหัสผ่านแอดมินไม่ถูกต้อง" }, 401);
  }
  const token = await createAdminToken(c.env);
  return c.json({ ok: true, token, expires_in_hours: 12 });
});

app.get("/api/admin/status", async (c) => {
  const ok = await verifyAdminToken(c.env, c.req.header("X-Admin-Token"));
  const { fromEnv } = getAdminPin(c.env);
  return c.json({ is_admin: ok, pin_from_env: fromEnv });
});

// ==================== DATA VERSION & SHEETS ====================
app.get("/api/data-version", async (c) => {
  const [syncMeta, msgCountRow, manifest] = await Promise.all([
    getKv<{ mtime: number; file_updated_at: string; source_file: string }>(c.env.DB, "sync_meta"),
    c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM case_messages").first<{ cnt: number }>(),
    getManifest(c.env.DB),
  ]);

  let dqIssuesCount = 0;
  if (manifest) {
    dqIssuesCount = Number(manifest.dq_total || 0);
  } else {
    const dqCountRow = await c.env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM data_quality_issues WHERE year_be >= 2569"
    ).first<{ cnt: number }>();
    dqIssuesCount = dqCountRow?.cnt || 0;
  }

  return c.json({
    mtime: syncMeta?.mtime || 0,
    file_updated_at: syncMeta?.file_updated_at || "ยังไม่ได้ซิงก์ข้อมูล",
    source_file: syncMeta?.source_file || "Cloudflare D1",
    using_uploaded: false,
    recent_updates_count: msgCountRow?.cnt || 0,
    data_quality_issues: dqIssuesCount,
    storage: {
      mode: "cloudflare-d1",
      persistent_cloud: true,
      label: "Cloudflare D1 (ถาวรบน Edge)",
    },
  });
});

app.get("/api/sheets", async (c) => {
  const [sheets, syncMeta] = await Promise.all([
    getSheetsMeta(c.env.DB),
    getKv<{ file_updated_at: string; source_file: string }>(c.env.DB, "sync_meta"),
  ]);
  return c.json({
    sheets: sheets.map((s) => ({
      id: s.id,
      label: s.label,
      actual_sheet: s.actual_sheet,
      exists: Boolean(s.exists_flag),
      type: s.sheet_type,
      year_be: s.year_be,
      total_cases: s.total_cases,
      unsent_cases: s.unsent_cases,
      pending_cases: s.pending_cases,
      over_5m_cases: s.over_5m_cases,
    })),
    file_updated_at: syncMeta?.file_updated_at || "ยังไม่ได้ซิงก์ข้อมูล",
    source_file: syncMeta?.source_file || "Cloudflare D1",
  });
});

// ==================== CASES & DASHBOARD ====================
app.get("/api/cases", async (c) => {
  const sheet = c.req.query("sheet") || "รวม 69";
  const minYearBe = Number(c.req.query("min_year_be") || "0") || 0;
  const rows = await fetchCases(c.env.DB, sheet, minYearBe);
  const enriched = await enrichCases(c.env.DB, rows);
  const filtered = filterEnrichedCases(enriched, {
    q: c.req.query("q"),
    status: c.req.query("status"),
    investigator: c.req.query("investigator"),
    age_bucket: c.req.query("age_bucket"),
    month: c.req.query("month"),
    only_unsent: c.req.query("only_unsent") === "true",
    only_over_5m: c.req.query("only_over_5m") === "true",
    only_over_419: c.req.query("only_over_419") === "true",
    only_due_soon_419: c.req.query("only_due_soon_419") === "true",
  });
  return c.json({ sheet, total: filtered.length, data: filtered });
});

app.get("/api/dashboard", async (c) => {
  const sheet = c.req.query("sheet") || "รวม 69";
  const pendingScope = c.req.query("pending_scope") || "unsent";
  const minYearBe = Number(c.req.query("min_year_be") || "0") || 0;

  const [rows, invRows, msgCountRow] = await Promise.all([
    fetchCases(c.env.DB, sheet, minYearBe),
    getInvestigators(c.env.DB),
    c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM case_messages").first<{ cnt: number }>(),
  ]);

  const invMetaMap = new Map<string, { position: string; remarks: string }>();
  for (const inv of invRows) {
    invMetaMap.set(inv.name, { position: inv.position, remarks: inv.remarks });
  }

  const inScope = (r: CaseRow) => {
    if (pendingScope === "crimes") return r.status === "อยู่ระหว่างส่งอัยการ";
    if (pendingScope === "all") return Boolean(r.is_pending);
    return Boolean(r.is_unsent);
  };

  let unsent = 0,
    sending = 0,
    sent = 0,
    fined = 0,
    suspended = 0,
    over5m = 0,
    over6m = 0,
    over419 = 0,
    dueSoon419 = 0;

  const ageCounts: Record<string, number> = {
    "ไม่เกิน 30 วัน": 0,
    "1-3 เดือน": 0,
    "3-5 เดือน": 0,
    "5-6 เดือน": 0,
    "เกิน 6 เดือน": 0,
    "ไม่ระบุวันรับ": 0,
  };
  const monthsMap = new Map<string, string>();
  const byInv = new Map<string, Record<string, any>>();

  for (const r of rows) {
    if (r.is_unsent) unsent++;
    else if (r.status === "อยู่ระหว่างส่งอัยการ") sending++;
    else if (r.status === "ส่งอัยการแล้ว") sent++;
    else if (r.status === "ปรับ") fined++;
    else if (r.status === "งดการสอบสวน") suspended++;

    const scoped = inScope(r);
    if (scoped) {
      if (r.over_5_months) over5m++;
      if (r.over_6_months) over6m++;
      if (r.over_419) over419++;
      if (r.due_soon_419) dueSoon419++;
      ageCounts[r.age_bucket] = (ageCounts[r.age_bucket] || 0) + 1;
    }

    if (r.received_month_key) monthsMap.set(r.received_month_key, r.received_month_label);

    let invRow = byInv.get(r.investigator);
    if (!invRow) {
      const meta = invMetaMap.get(r.investigator) || { position: "", remarks: "" };
      invRow = {
        investigator: r.investigator,
        position: meta.position,
        remarks: meta.remarks,
        total: 0,
        unsent: 0,
        sending: 0,
        sent: 0,
        fined_suspended: 0,
        le_30d: 0,
        m1_3: 0,
        m3_5: 0,
        m5_6: 0,
        gt_6m: 0,
        over_5m: 0,
        over_419: 0,
        due_soon_419: 0,
        completion_pct: 0,
      };
      byInv.set(r.investigator, invRow);
    }
    invRow.total++;
    if (r.is_unsent) invRow.unsent++;
    else if (r.status === "อยู่ระหว่างส่งอัยการ") invRow.sending++;
    else if (r.status === "ส่งอัยการแล้ว") invRow.sent++;
    else invRow.fined_suspended++;

    if (scoped) {
      if (r.age_bucket === "ไม่เกิน 30 วัน") invRow.le_30d++;
      else if (r.age_bucket === "1-3 เดือน") invRow.m1_3++;
      else if (r.age_bucket === "3-5 เดือน") invRow.m3_5++;
      else if (r.age_bucket === "5-6 เดือน") invRow.m5_6++;
      else if (r.age_bucket === "เกิน 6 เดือน") invRow.gt_6m++;
      if (r.over_5_months) invRow.over_5m++;
      if (r.over_419) invRow.over_419++;
      if (r.due_soon_419) invRow.due_soon_419++;
    }
  }

  const investigators: Array<Record<string, any>> = Array.from(byInv.values()).map((r) => ({
    ...r,
    completion_pct: r.total ? Math.round(((r.sent + r.fined_suspended) / r.total) * 1000) / 10 : 0,
  }));
  investigators.sort((a, b) => {
    const pa = pendingScope === "crimes" ? a.sending : a.unsent;
    const pb = pendingScope === "crimes" ? b.sending : b.unsent;
    if (pb !== pa) return pb - pa;
    if (b.over_5m !== a.over_5m) return b.over_5m - a.over_5m;
    return b.total - a.total;
  });

  const available_months = Array.from(monthsMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, label]) => ({ key, label }));

  return c.json({
    sheet,
    pending_scope: pendingScope,
    summary: {
      total: rows.length,
      unsent,
      sending,
      sent,
      fined,
      suspended,
      pending_total: unsent + sending,
      over_5m: over5m,
      over_6m: over6m,
      over_419: over419,
      due_soon_419: dueSoon419,
      recent_updates_count: msgCountRow?.cnt || 0,
    },
    age_breakdown: ageCounts,
    investigators,
    available_months,
  });
});

// ==================== MONTHLY REPORT ====================
app.get("/api/monthly-report", async (c) => {
  const sheet = c.req.query("sheet") || "รวม 69";
  let month = c.req.query("month") || "";
  const rows = await fetchCases(c.env.DB, sheet);

  if (!month) {
    const months = Array.from(new Set(rows.map((r) => r.received_month_key).filter(Boolean))).sort(
      (a, b) => b.localeCompare(a)
    );
    month = months[0] || "";
  }
  const monthRows = rows.filter((r) => r.received_month_key === month);
  const monthLabel = monthRows[0]?.received_month_label || month;

  const byInv = new Map<string, any>();
  for (const r of monthRows) {
    let row = byInv.get(r.investigator);
    if (!row) {
      row = { investigator: r.investigator, total: 0, unsent: 0, sending: 0, sent: 0, other: 0, over_419: 0, over_5m: 0 };
      byInv.set(r.investigator, row);
    }
    row.total++;
    if (r.is_unsent) row.unsent++;
    else if (r.status === "อยู่ระหว่างส่งอัยการ") row.sending++;
    else if (r.status === "ส่งอัยการแล้ว") row.sent++;
    else row.other++;
    if (r.is_pending && r.over_419) row.over_419++;
    if (r.over_5_months) row.over_5m++;
  }

  const investigators = Array.from(byInv.values()).sort((a, b) => b.total - a.total || b.unsent - a.unsent);
  const enriched = await enrichCases(c.env.DB, monthRows);

  return c.json({
    sheet,
    month,
    month_label: monthLabel,
    total_cases: monthRows.length,
    unsent_cases: monthRows.filter((r) => r.is_unsent).length,
    over_419_cases: monthRows.filter((r) => r.is_pending && r.over_419).length,
    investigators,
    cases: enriched,
  });
});

// ==================== ALERTS & CRIMES FOLLOWUP ====================
app.get("/api/alerts", async (c) => {
  const sheet = c.req.query("sheet") || "ALL";
  const minDays = Math.min(720, Math.max(30, Number(c.req.query("min_days") || "150") || 150));
  const minYearBe = Number(c.req.query("min_year_be") ?? "2569");
  const [rows, contacts] = await Promise.all([
    fetchCases(c.env.DB, sheet, minYearBe),
    loadContacts(c.env.DB),
  ]);
  const enriched = await enrichCases(c.env.DB, rows);
  const grouped = new Map<string, typeof enriched>();

  for (const item of enriched) {
    if (!item.is_unsent) continue;
    if (item.duration_days !== null && item.duration_days >= minDays) {
      const list = grouped.get(item.investigator) || [];
      list.push(item);
      grouped.set(item.investigator, list);
    }
  }

  const alerts = Array.from(grouped.entries()).map(([inv, list]) => {
    list.sort((a, b) => (b.duration_days || 0) - (a.duration_days || 0));
    const ct = contacts[inv] || {};
    const lines = [
      `🔔 แจ้งเตือนสำนวนค้างสอบสวนเกิน ${Math.floor(minDays / 30)} เดือน (${list.length} คดี)`,
      `เรียน ${inv}`,
      "--------------------------------",
      ...list.slice(0, 15).map((x, idx) => `${idx + 1}. คดี ${x.case_key} | ${x.charge} (รับ ${x.received_date} • ผ่านมา ${x.duration_text})`),
    ];
    if (list.length > 15) lines.push(`... และอีก ${list.length - 15} คดี (ตรวจสอบในเว็บระบบติดตามสำนวน)`);
    lines.push("กรุณาเร่งรัดสอบสวนหรืออัปเดตเลขหนังสือส่งสำนวนในระบบ");
    return {
      investigator: inv,
      total_overdue: list.length,
      over_6m_count: list.filter((x) => x.over_6_months).length,
      unsent_count: list.length,
      max_days: list[0]?.duration_days || 0,
      max_duration_text: list[0]?.duration_text || "",
      has_contact: Boolean(ct.telegram_chat_id || ct.line_user_id),
      contact: ct,
      message: lines.join("\n"),
      cases: list,
    };
  });
  alerts.sort((a, b) => b.total_overdue - a.total_overdue || b.max_days - a.max_days);

  return c.json({
    sheet,
    min_days: minDays,
    min_year_be: minYearBe,
    total_investigators: alerts.length,
    total_overdue_cases: alerts.reduce((s, a) => s + a.total_overdue, 0),
    alerts,
  });
});

app.get("/api/crimes-followup", async (c) => {
  const sheet = c.req.query("sheet") || "ALL";
  const qLow = (c.req.query("q") || "").trim().toLowerCase();
  const invFilter = c.req.query("investigator") || "";
  const onlyUntracked = c.req.query("only_untracked") === "true";

  const [rows, contacts] = await Promise.all([
    fetchCases(c.env.DB, sheet),
    loadContacts(c.env.DB),
  ]);
  const enriched = (await enrichCases(c.env.DB, rows)).filter((x) => x.status === "อยู่ระหว่างส่งอัยการ");

  const filtered = enriched.filter((x) => {
    if (invFilter && x.investigator !== invFilter) return false;
    const tracked = Boolean(x.followup_note || x.followup_status || x.latest_chat_message || x.latest_chat_stage);
    if (onlyUntracked && tracked) return false;
    if (qLow) {
      const hay = `${x.case_key} ${x.investigator} ${x.charge} ${x.send_no} ${x.remarks} ${x.followup_note} ${x.latest_chat_message}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    return true;
  });

  const grouped = new Map<string, typeof filtered>();
  for (const item of filtered) {
    const list = grouped.get(item.investigator) || [];
    list.push(item);
    grouped.set(item.investigator, list);
  }

  const groups = Array.from(grouped.entries()).map(([inv, list]) => {
    list.sort((a, b) => (b.duration_days ?? -1) - (a.duration_days ?? -1));
    const ct = contacts[inv] || {};
    const lines = [
      `📋 ติดตามส่งเล่มสำนวนจริง (ตัด CRIMES) จำนวน ${list.length} คดี`,
      `เรียน ${inv}`,
      "--------------------------------",
      ...list.slice(0, 20).map((x, idx) => {
        const dur = x.duration_text ? ` • ผ่านมา ${x.duration_text}` : "";
        const prog = [x.latest_chat_stage, x.latest_chat_message || x.followup_note].filter(Boolean).join(": ");
        const noteTxt = prog ? ` [ติดตาม: ${prog.slice(0, 60)}]` : "";
        return `${idx + 1}. คดี ${x.case_key} (${x.sheet_id}) | ${x.charge} (รับ ${x.received_date}${dur})${noteTxt}`;
      }),
    ];
    if (list.length > 20) lines.push(`... และอีก ${list.length - 20} คดี`);
    lines.push("กรุณาส่งเล่มสำนวนตัวจริงและแจ้งเลขหนังสือส่งอัยการเพื่อปิดยอดในบัญชีสำนวน");
    const trackedCount = list.filter((x) =>
      Boolean(x.followup_note || x.followup_status || x.latest_chat_message || x.latest_chat_stage)
    ).length;
    return {
      investigator: inv,
      total_crimes: list.length,
      tracked_count: trackedCount,
      untracked_count: list.length - trackedCount,
      over_5m_count: list.filter((x) => x.over_5_months).length,
      max_days: list[0]?.duration_days || 0,
      max_duration_text: list[0]?.duration_text || "-",
      has_contact: Boolean(ct.telegram_chat_id || ct.line_user_id),
      message: lines.join("\n"),
      cases: list,
    };
  });
  groups.sort((a, b) => b.total_crimes - a.total_crimes || b.max_days - a.max_days);
  const trackedTotal = groups.reduce((s, g) => s + g.tracked_count, 0);

  return c.json({
    sheet,
    total_investigators: groups.length,
    total_cases: filtered.length,
    tracked_cases: trackedTotal,
    untracked_cases: filtered.length - trackedTotal,
    groups,
  });
});

// ==================== INVESTIGATOR ROSTER (PUBLIC, NO PHONE) ====================
app.get("/api/investigators", async (c) => {
  const sheet = c.req.query("sheet") || "ALL";
  const minYearBe = Number(c.req.query("min_year_be") ?? "2569");
  const [invList, rows] = await Promise.all([
    getInvestigators(c.env.DB),
    fetchCases(c.env.DB, sheet, minYearBe),
  ]);

  const statsMap = new Map<string, { total: number; unsent: number; sending: number; sent: number; over_5m: number; over_419: number }>();
  for (const r of rows) {
    let st = statsMap.get(r.investigator);
    if (!st) {
      st = { total: 0, unsent: 0, sending: 0, sent: 0, over_5m: 0, over_419: 0 };
      statsMap.set(r.investigator, st);
    }
    st.total++;
    if (r.is_unsent) {
      st.unsent++;
      if (r.over_5_months) st.over_5m++;
      if (r.over_419) st.over_419++;
    } else if (r.status === "อยู่ระหว่างส่งอัยการ") st.sending++;
    else if (r.status === "ส่งอัยการแล้ว") st.sent++;
  }

  const list = invList.map((inv) => {
    const st = statsMap.get(inv.name) || { total: 0, unsent: 0, sending: 0, sent: 0, over_5m: 0, over_419: 0 };
    return {
      id: inv.id,
      rank: inv.rank,
      name: inv.name,
      position: inv.position,
      remarks: inv.remarks,
      active: Boolean(inv.active),
      total_cases: st.total,
      unsent: st.unsent,
      sending: st.sending,
      sent: st.sent,
      over_5m: st.over_5m,
      over_419: st.over_419,
    };
  });

  return c.json({
    total: list.length,
    active_count: list.filter((x) => x.active).length,
    investigators: list,
  });
});

// ==================== CASE LOOKUP, CHAT & ACTIVITY ====================
app.get("/api/case-lookup", async (c) => {
  const q = (c.req.query("q") || "").trim();
  const limit = Math.min(50, Math.max(1, Number(c.req.query("limit") || "15") || 15));
  if (!q) return c.json({ q: "", total: 0, matches: [] });

  const qLow = q.toLowerCase();
  const manifest = await getManifest(c.env.DB);

  let enriched: ReturnType<typeof toApiCase>[];
  if (manifest) {
    const allRows = await fetchCases(c.env.DB, "ALL", 0);
    enriched = await enrichCases(c.env.DB, allRows);
  } else {
    const like = `%${q}%`;
    const [{ results }, chatMatchRows] = await Promise.all([
      c.env.DB.prepare(
        `SELECT * FROM cases
         WHERE case_key LIKE ? OR investigator LIKE ? OR charge LIKE ?
         ORDER BY CASE WHEN case_key = ? THEN 0 WHEN case_key LIKE ? THEN 1 ELSE 2 END, year_be DESC
         LIMIT ?`
      )
        .bind(like, like, like, q, `${q}%`, Math.max(limit * 2, 50))
        .all<CaseRow>(),
      c.env.DB.prepare(
        `SELECT DISTINCT sheet_id, case_key FROM case_messages WHERE message LIKE ? LIMIT 30`
      )
        .bind(like)
        .all<{ sheet_id: string; case_key: string }>(),
    ]);
    const combined = new Map<string, CaseRow>();
    for (const r of results || []) combined.set(noteKey(r.sheet_id, r.case_key), r);
    for (const cm of chatMatchRows.results || []) {
      const k = noteKey(cm.sheet_id, cm.case_key);
      if (!combined.has(k)) {
        const extra = await c.env.DB.prepare(
          "SELECT * FROM cases WHERE sheet_id = ? AND case_key = ? LIMIT 1"
        )
          .bind(cm.sheet_id, cm.case_key)
          .first<CaseRow>();
        if (extra) combined.set(k, extra);
      }
    }
    enriched = await enrichCases(c.env.DB, Array.from(combined.values()));
  }

  const scored: Array<{ rank: number; item: ReturnType<typeof toApiCase> }> = [];
  for (const item of enriched) {
    const ckLow = (item.case_key || "").toLowerCase();
    const invLow = (item.investigator || "").toLowerCase();
    const chgLow = (item.charge || "").toLowerCase();
    const chatLow = (item.latest_chat_message || "").toLowerCase();
    let rank = -1;
    if (ckLow === qLow) rank = 0;
    else if (ckLow.startsWith(qLow)) rank = 1;
    else if (ckLow.includes(qLow)) rank = 2;
    else if (invLow.includes(qLow) || chgLow.includes(qLow) || chatLow.includes(qLow)) rank = 3;
    if (rank >= 0) scored.push({ rank, item });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const yrDiff = (b.item.year_be || 0) - (a.item.year_be || 0);
    if (yrDiff !== 0) return yrDiff;
    const pendDiff = (b.item.is_pending ? 1 : 0) - (a.item.is_pending ? 1 : 0);
    if (pendDiff !== 0) return pendDiff;
    return (b.item.duration_days ?? -1) - (a.item.duration_days ?? -1);
  });

  const matches = scored.slice(0, limit).map((x) => x.item);
  return c.json({ q, total: matches.length, matches });
});

app.get("/api/case-chat", async (c) => {
  const sheetId = (c.req.query("sheet_id") || "").trim();
  const caseKey = (c.req.query("case_key") || "").trim();
  if (!sheetId || !caseKey) return c.json({ sheet_id: sheetId, case_key: caseKey, total: 0, messages: [] });

  const { results } = await c.env.DB.prepare(
    "SELECT * FROM case_messages WHERE sheet_id = ? AND case_key = ? ORDER BY id ASC"
  )
    .bind(sheetId, caseKey)
    .all<ChatMessageRow>();
  return c.json({ sheet_id: sheetId, case_key: caseKey, total: (results || []).length, messages: results || [] });
});

app.post("/api/case-chat", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
  const sheetId = (body.sheet_id || "").trim();
  const caseKey = (body.case_key || "").trim();
  const senderName = (body.sender_name || "").trim();
  const senderRole = (body.sender_role || "พนักงานสอบสวน").trim();
  const stage = (body.stage || "").trim();
  const message = (body.message || "").trim();

  if (!sheetId || !caseKey || !senderName || !message) {
    return c.json({ detail: "กรุณากรอกชื่อผู้ส่งและข้อความให้ครบถ้วน" }, 400);
  }
  const createdAt = fmtThDt(nowThDate(), false);
  const res = await c.env.DB.prepare(
    `INSERT INTO case_messages (sheet_id, case_key, sender_name, sender_role, stage, message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(sheetId, caseKey, senderName, senderRole, stage, message, createdAt)
    .run();

  const saved: ChatMessageRow = {
    id: Number(res.meta.last_row_id || 0),
    sheet_id: sheetId,
    case_key: caseKey,
    sender_name: senderName,
    sender_role: senderRole,
    stage,
    message,
    created_at: createdAt,
  };

  // Trigger non-blocking group notification if enabled
  const { config } = await loadNotificationConfig(c.env);
  if (config.notify_on_chat && (config.telegram_enabled || config.line_enabled)) {
    const caseMeta = await findCaseMeta(c.env.DB, sheetId, caseKey);
    const text = buildChatUpdateNotification(
      { case_key: caseKey, sheet_id: sheetId, investigator: caseMeta?.investigator, charge: caseMeta?.charge },
      saved
    );
    c.executionCtx.waitUntil(dispatchNotification(c.env, text, { target: "group", channel: "all" }));
  }

  return c.json({ status: "created", message: saved });
});

app.delete("/api/case-chat/:id", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const id = Number(c.req.param("id"));
  const res = await c.env.DB.prepare("DELETE FROM case_messages WHERE id = ?").bind(id).run();
  if (!res.meta.changes) return c.json({ detail: "ไม่พบข้อความที่ต้องการลบ" }, 404);
  return c.json({ status: "deleted", id });
});

app.get("/api/activity", async (c) => {
  const sheet = c.req.query("sheet") || "ALL";
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") || "30") || 30));
  const resolvedSheet = sheet === "ALL" ? "ALL" : await resolveSheetId(c.env.DB, sheet);
  const manifest = await getManifest(c.env.DB);

  if (manifest) {
    const msgQuery =
      resolvedSheet === "ALL"
        ? c.env.DB.prepare("SELECT * FROM case_messages ORDER BY id DESC LIMIT ?").bind(limit)
        : c.env.DB.prepare("SELECT * FROM case_messages WHERE sheet_id = ? ORDER BY id DESC LIMIT ?").bind(
            resolvedSheet,
            limit
          );
    const { results } = await msgQuery.all<ChatMessageRow>();
    const msgs = results || [];
    const sheetIds = Array.from(new Set(msgs.map((m) => m.sheet_id).filter(Boolean)));
    const caseRows = await fetchCasesForSheets(c.env.DB, sheetIds);
    const caseMap = new Map<string, CaseRow>();
    for (const r of caseRows) caseMap.set(noteKey(r.sheet_id, r.case_key), r);

    const items = msgs.map((m) => {
      const matched = caseMap.get(noteKey(m.sheet_id, m.case_key));
      return {
        id: m.id,
        sheet_id: m.sheet_id,
        case_key: m.case_key,
        investigator: matched?.investigator || "",
        charge: matched?.charge || "",
        case_status: matched?.status || "",
        sender_name: m.sender_name,
        sender_role: m.sender_role,
        stage: m.stage,
        message: m.message,
        created_at: m.created_at,
      };
    });
    return c.json({ total: items.length, items });
  }

  // Legacy SQL JOIN fallback
  const query =
    resolvedSheet === "ALL"
      ? c.env.DB.prepare(
          `SELECT m.*, c.investigator, c.charge, c.status AS case_status
           FROM case_messages m
           LEFT JOIN cases c ON c.sheet_id = m.sheet_id AND c.case_key = m.case_key
           ORDER BY m.id DESC LIMIT ?`
        ).bind(limit)
      : c.env.DB.prepare(
          `SELECT m.*, c.investigator, c.charge, c.status AS case_status
           FROM case_messages m
           LEFT JOIN cases c ON c.sheet_id = m.sheet_id AND c.case_key = m.case_key
           WHERE m.sheet_id = ?
           ORDER BY m.id DESC LIMIT ?`
        ).bind(resolvedSheet, limit);

  const { results } = await query.all<any>();
  return c.json({ total: (results || []).length, items: results || [] });
});

// ==================== FOLLOWUP NOTES ====================
app.get("/api/notes", async (c) => {
  const map = await loadNotesMap(c.env.DB);
  const notes: Record<string, FollowupNoteRow> = {};
  for (const [k, v] of map.entries()) notes[k] = v;
  return c.json({ notes });
});

app.post("/api/notes", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
  const sheetId = (body.sheet_id || "").trim();
  const caseKey = (body.case_key || "").trim();
  const note = (body.note || "").trim();
  const followupStatus = (body.followup_status || "").trim();
  const key = noteKey(sheetId, caseKey);

  if (!note && !followupStatus) {
    await c.env.DB.prepare("DELETE FROM followup_notes WHERE note_key = ?").bind(key).run();
    return c.json({ status: "deleted", key, record: null });
  }
  const updatedAt = fmtThDt(nowThDate(), false);
  await c.env.DB.prepare(
    `INSERT INTO followup_notes (note_key, sheet_id, case_key, note, followup_status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(note_key) DO UPDATE SET note = excluded.note, followup_status = excluded.followup_status, updated_at = excluded.updated_at`
  )
    .bind(key, sheetId, caseKey, note, followupStatus, updatedAt)
    .run();
  return c.json({
    status: "saved",
    key,
    record: { sheet_id: sheetId, case_key: caseKey, note, followup_status: followupStatus, updated_at: updatedAt },
  });
});

// ==================== DATA QUALITY (ADMIN) ====================
app.get("/api/data-quality", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const sheet = c.req.query("sheet") || "ALL";
  const minYearBe = Number(c.req.query("min_year_be") ?? "2569");
  const [{ issues, total }, manifest] = await Promise.all([
    getDataQualityIssues(c.env.DB, sheet, minYearBe),
    getManifest(c.env.DB),
  ]);
  const counts: Record<string, number> = {
    duplicate_case_key: 0,
    missing_received_date: 0,
    investigator_mismatch: 0,
    sent_date_without_send_no: 0,
    missing_due_419: 0,
  };
  if (sheet === "ALL" && minYearBe === 2569 && manifest?.dq_counts) {
    for (const k of Object.keys(counts)) {
      counts[k] = Number(manifest.dq_counts[k] || 0);
    }
  } else {
    for (const i of issues) {
      if (i.category in counts) counts[i.category]++;
    }
  }
  return c.json({ sheet, min_year_be: minYearBe, total_issues: total, counts, issues });
});

// ==================== NOTIFICATIONS (ADMIN) ====================
app.get("/api/notifications/config", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  return c.json(await getMaskedNotificationConfig(c.env));
});

app.post("/api/notifications/config", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  await saveNotificationConfig(c.env, body);
  return c.json(await getMaskedNotificationConfig(c.env));
});

app.get("/api/notifications/contacts", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const [invList, contacts] = await Promise.all([
    getInvestigators(c.env.DB),
    loadContacts(c.env.DB),
  ]);
  const names = new Set(invList.map((r) => r.name).filter(Boolean));
  for (const k of Object.keys(contacts)) names.add(k);
  const investigators = Array.from(names).map((name) => ({
    name,
    telegram_chat_id: contacts[name]?.telegram_chat_id || "",
    line_user_id: contacts[name]?.line_user_id || "",
  }));
  return c.json({ investigators });
});

app.post("/api/notifications/contacts", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, any>;
  const contacts = await loadContacts(c.env.DB);
  if (body.contacts && typeof body.contacts === "object") {
    for (const [inv, entry] of Object.entries<any>(body.contacts)) {
      contacts[inv] = {
        telegram_chat_id: String(entry?.telegram_chat_id || "").trim(),
        line_user_id: String(entry?.line_user_id || "").trim(),
      };
    }
  } else if (body.investigator) {
    contacts[String(body.investigator).trim()] = {
      telegram_chat_id: String(body.telegram_chat_id || "").trim(),
      line_user_id: String(body.line_user_id || "").trim(),
    };
  }
  await saveContacts(c.env.DB, contacts);
  return c.json({ status: "saved", total: Object.keys(contacts).length });
});

app.post("/api/notifications/test", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as { channel?: string };
  const text = `✅ ทดสอบการแจ้งเตือนระบบติดตามสำนวนคดี สภ.เมืองนครปฐม (Cloudflare Workers)\nเวลา: ${fmtThDt(nowThDate(), true)}`;
  return c.json(await dispatchNotification(c.env, text, { target: "group", channel: body.channel || "all" }));
});

app.post("/api/notifications/send", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
  const message = (body.message || "").trim();
  if (!message) return c.json({ detail: "ข้อความว่างเปล่า" }, 400);
  return c.json(
    await dispatchNotification(c.env, message, {
      targetInvestigator: body.investigator || "",
      target: body.target || "auto",
      channel: body.channel || "auto",
    })
  );
});

// ==================== ADMIN MANUAL SYNC (TRIGGERS GITHUB ACTIONS) ====================
app.post("/api/sync", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;

  const ghToken = (c.env.GITHUB_TOKEN || "").trim();
  const ghRepo = (c.env.GITHUB_REPO || "sereezakung001-pixel/police-case-fastapi").trim();
  if (!ghToken) {
    return c.json(
      {
        detail:
          "ยังไม่ได้ตั้งค่า GITHUB_TOKEN ใน Cloudflare Settings → Variables and Secrets (หรือสั่งซิงก์ได้ที่แท็บ GitHub Actions)",
      },
      400
    );
  }

  const res = await fetch(
    `https://api.github.com/repos/${ghRepo}/actions/workflows/sync-excel-to-cloudflare.yml/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ghToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "police-case-cloudflare/1.0",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref: "main", inputs: { force: "true" } }),
    }
  );

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    return c.json(
      { detail: `สั่ง GitHub Actions ไม่สำเร็จ (${res.status}): ${errBody.slice(0, 180)}` },
      502
    );
  }

  const manifest = await getManifest(c.env.DB);
  let totalCases = 0;
  if (manifest) {
    totalCases = Number(manifest.total_cases || 0);
  } else {
    const cntRow = await c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM cases").first<{ cnt: number }>();
    totalCases = cntRow?.cnt || 0;
  }
  return c.json({
    status: "success",
    synced_at: "กำลังซิงก์จาก Google Drive (~20 วินาที)...",
    total_cases: totalCases,
  });
});

// Helpful message if anything calls /api/upload-excel on Cloudflare Workers
app.post("/api/upload-excel", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  return c.json(
    {
      detail:
        "เวอร์ชัน Cloudflare Workers ซิงก์ข้อมูลจาก Google Drive อัตโนมัติทุก 10 นาที หรือกดปุ่ม 'ซิงก์ข้อมูลล่าสุด' (ไม่ต้องอัปโหลดไฟล์ .xlsx ผ่านหน้าเว็บ)",
    },
    400
  );
});

// ==================== ADMIN BULK DATA IMPORT (FROM sync_to_cloudflare.py) ====================
app.post("/api/admin/import-data", async (c) => {
  const denied = await requireAdmin(c);
  if (denied) return denied;
  try {
    const body = (await c.req.json().catch(() => ({}))) as any;
    const mode = body.mode || "kv_begin";

    // ---- v2 Ultra-Low-Write Chunked KV Sync (~18-24 D1 row writes per full sync!) ----
    if (mode === "kv_begin") {
      const updatedAt = fmtThDt(nowThDate(), true);
      const sheetsMeta = (body.sheets_meta || []).map((s: any, idx: number) => ({
        id: String(s.id || ""),
        label: String(s.label || s.id || ""),
        actual_sheet: s.actual_sheet ?? null,
        exists_flag: s.exists === false ? 0 : 1,
        sheet_type: String(s.type ?? s.sheet_type ?? ""),
        year_be: Number(s.year_be || 0),
        total_cases: Number(s.total_cases || 0),
        unsent_cases: Number(s.unsent_cases || 0),
        pending_cases: Number(s.pending_cases || 0),
        over_5m_cases: Number(s.over_5m_cases || 0),
        sort_order: idx,
      }));
      const investigators = (body.investigators || []).map((inv: any, idx: number) => ({
        id: String(inv.id || ""),
        rank: String(inv.rank || ""),
        first_name: String(inv.first_name || ""),
        last_name: String(inv.last_name || ""),
        name: String(inv.name || ""),
        position: String(inv.position || ""),
        remarks: String(inv.remarks || ""),
        active: inv.active === false || inv.active === 0 ? 0 : 1,
        sort_order: idx,
      }));
      const syncMeta = {
        mtime: Date.now() / 1000,
        file_updated_at: body.file_updated_at || updatedAt,
        source_file: body.source_file || "บัญชีสำนวน.xlsx (ซิงก์ขึ้น Cloudflare D1)",
      };

      const upsertSql = `INSERT INTO app_kv (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`;
      await c.env.DB.batch([
        c.env.DB.prepare(upsertSql).bind("wb::sheets_meta", JSON.stringify(sheetsMeta), updatedAt),
        c.env.DB.prepare(upsertSql).bind("wb::investigators", JSON.stringify(investigators), updatedAt),
        c.env.DB.prepare(upsertSql).bind("sync_meta", JSON.stringify(syncMeta), updatedAt),
      ]);
      return c.json({
        status: "ok",
        mode: "kv_begin",
        sheets: sheetsMeta.length,
        investigators: investigators.length,
        writes: 3,
      });
    }

    if (mode === "kv_chunk") {
      const key = String(body.key || "").trim();
      if (!key.startsWith("wb::cases::") && !key.startsWith("wb::dq_")) {
        return c.json({ detail: "invalid kv_chunk key (must start with wb::cases:: or wb::dq_)" }, 400);
      }
      const data = body.data;
      if (!Array.isArray(data)) {
        return c.json({ detail: "kv_chunk data must be an array" }, 400);
      }
      await setKv(c.env.DB, key, data);
      return c.json({ status: "ok", mode: "kv_chunk", key, count: data.length, writes: 1 });
    }

    if (mode === "kv_commit") {
      const rawManifest = body.manifest || body;
      const chunks = Array.isArray(rawManifest.chunks) ? rawManifest.chunks : [];
      const dqKeys = Array.isArray(rawManifest.dq_keys) ? rawManifest.dq_keys : [];
      const manifest: WbManifest = {
        version: 2,
        chunks: chunks.map((ch: any) => ({
          sheet_id: String(ch.sheet_id || ""),
          year_be: Number(ch.year_be || 0),
          key: String(ch.key || ""),
          count: Number(ch.count || 0),
        })),
        dq_keys: dqKeys.map((k: any) => String(k)),
        total_cases: Number(rawManifest.total_cases || 0),
        dq_total: Number(rawManifest.dq_total || 0),
        dq_counts: rawManifest.dq_counts && typeof rawManifest.dq_counts === "object" ? rawManifest.dq_counts : undefined,
        updated_at: fmtThDt(nowThDate(), true),
      };

      await setKv(c.env.DB, "wb::manifest", manifest);

      // Clean up obsolete chunk keys only if sheet layout/chunk count shrank
      const keepKeys = new Set<string>([
        ...manifest.chunks.map((ch) => ch.key),
        ...manifest.dq_keys,
      ]);
      const { results: existingRows } = await c.env.DB.prepare(
        "SELECT key FROM app_kv WHERE key LIKE 'wb::cases::%' OR key LIKE 'wb::dq_%'"
      ).all<{ key: string }>();
      const obsolete = (existingRows || [])
        .map((r) => r.key)
        .filter((k) => !keepKeys.has(k));
      if (obsolete.length) {
        const delStmts = obsolete.map((k) =>
          c.env.DB.prepare("DELETE FROM app_kv WHERE key = ?").bind(k)
        );
        await c.env.DB.batch(delStmts);
      }

      return c.json({
        status: "ok",
        mode: "kv_commit",
        total_cases: manifest.total_cases,
        chunks_count: manifest.chunks.length,
        dq_keys_count: manifest.dq_keys.length,
        deleted_obsolete: obsolete.length,
      });
    }

    // ---- Legacy SQL modes kept for backward compatibility ----
    if (mode === "begin") {
      const stmts: D1PreparedStatement[] = [
        c.env.DB.prepare("DELETE FROM cases"),
        c.env.DB.prepare("DELETE FROM sheets_meta"),
        c.env.DB.prepare("DELETE FROM investigators"),
        c.env.DB.prepare("DELETE FROM data_quality_issues"),
      ];
      (body.sheets_meta || []).forEach((s: any, idx: number) => {
        stmts.push(
          c.env.DB.prepare(
            `INSERT INTO sheets_meta (id, label, actual_sheet, exists_flag, sheet_type, year_be, total_cases, unsent_cases, pending_cases, over_5m_cases, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            s.id,
            s.label,
            s.actual_sheet || null,
            s.exists ? 1 : 0,
            s.type || "",
            s.year_be || 0,
            s.total_cases || 0,
            s.unsent_cases || 0,
            s.pending_cases || 0,
            s.over_5m_cases || 0,
            idx
          )
        );
      });
      (body.investigators || []).forEach((inv: any, idx: number) => {
        stmts.push(
          c.env.DB.prepare(
            `INSERT INTO investigators (id, rank, first_name, last_name, name, position, remarks, active, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            inv.id,
            inv.rank || "",
            inv.first_name || "",
            inv.last_name || "",
            inv.name || "",
            inv.position || "",
            inv.remarks || "",
            inv.active ? 1 : 0,
            idx
          )
        );
      });
      await c.env.DB.batch(stmts);

      await setKv(c.env.DB, "sync_meta", {
        mtime: Date.now() / 1000,
        file_updated_at: body.file_updated_at || fmtThDt(nowThDate(), true),
        source_file: body.source_file || "บัญชีสำนวน.xlsx (ซิงก์ขึ้น Cloudflare D1)",
      });

      return c.json({ status: "ok", mode: "begin" });
    }

    if (mode === "dq_chunk") {
      const dq: any[] = body.data_quality_issues || [];
      const stmts = dq.map((d) =>
        c.env.DB.prepare(
          `INSERT INTO data_quality_issues (category, category_label, severity, sheet_id, year_be, row_num, case_key, investigator, detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          d.category || "",
          d.category_label || "",
          d.severity || "low",
          d.sheet_id || "",
          d.year_be || 2569,
          d.row_num || 0,
          d.case_key || "",
          d.investigator || "",
          d.detail || ""
        )
      );
      if (stmts.length) await c.env.DB.batch(stmts);
      return c.json({ status: "ok", inserted: stmts.length });
    }

    if (mode === "cases_chunk") {
      const items: any[] = body.cases || [];
      const stmts = items.map((x) =>
        c.env.DB.prepare(
          `INSERT INTO cases (
            sheet_id, year_be, row_num, seq, case_key, case_num, case_year, investigator, investigator_raw,
            charge, incident_date, report_date, received_date, received_iso, received_month_key, received_month_label,
            suspect_status, due_419_date, extend_count, extend_until, over_419, not_over_419, days_to_419, due_soon_419,
            inv_result, send_no, sent_date, pros_result, remarks, status, is_pending, is_unsent,
            duration_days, duration_months, duration_text, age_bucket, over_5_months, over_6_months, data_quality
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          x.sheet_id || "",
          x.year_be || 0,
          x.row_num || 0,
          x.seq || "",
          x.case_key || "",
          x.case_num || "",
          x.case_year || "",
          x.investigator || "",
          x.investigator_raw || "",
          x.charge || "",
          x.incident_date || "",
          x.report_date || "",
          x.received_date || "",
          x.received_iso || "",
          x.received_month_key || "",
          x.received_month_label || "",
          x.suspect_status || "",
          x.due_419_date || "",
          x.extend_count || "",
          x.extend_until || "",
          x.over_419 ? 1 : 0,
          x.not_over_419 ? 1 : 0,
          x.days_to_419 ?? null,
          x.due_soon_419 ? 1 : 0,
          x.inv_result || "",
          x.send_no || "",
          x.sent_date || "",
          x.pros_result || "",
          x.remarks || "",
          x.status || "",
          x.is_pending ? 1 : 0,
          x.is_unsent ? 1 : 0,
          x.duration_days ?? null,
          x.duration_months ?? null,
          x.duration_text || "",
          x.age_bucket || "",
          x.over_5_months ? 1 : 0,
          x.over_6_months ? 1 : 0,
          x.data_quality || ""
        )
      );
      if (stmts.length) await c.env.DB.batch(stmts);
      return c.json({ status: "ok", inserted: stmts.length });
    }

    return c.json({ detail: "unknown mode" }, 400);
  } catch (err) {
    return c.json({ detail: `import-data error: ${String(err)}` }, 500);
  }
});

// ==================== CSV EXPORT ====================
app.get("/api/export", async (c) => {
  const sheet = c.req.query("sheet") || "รวม 69";
  const rows = await fetchCases(c.env.DB, sheet);
  const enriched = await enrichCases(c.env.DB, rows);
  const filtered = filterEnrichedCases(enriched, {
    q: c.req.query("q"),
    status: c.req.query("status"),
    investigator: c.req.query("investigator"),
    age_bucket: c.req.query("age_bucket"),
    month: c.req.query("month"),
    only_unsent: c.req.query("only_unsent") === "true",
    only_over_5m: c.req.query("only_over_5m") === "true",
    only_over_419: c.req.query("only_over_419") === "true",
    only_due_soon_419: c.req.query("only_due_soon_419") === "true",
  });

  const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = [
    "ชีท", "ลำดับ", "เลขคดี", "ชื่อ พงส. ผู้รับผิดชอบ", "ข้อหา",
    "ว/ด/ป เกิดเหตุ", "ว/ด/ป รับแจ้งเหตุ", "ว/ด/ป รับคำร้องทุกข์",
    "ผู้ต้องหา", "ครบกำหนด 419/56", "ขยายเวลา", "ถึงวันที่",
    "ผลชั้นสอบสวน", "เลขหนังสือส่งสำนวน", "ว/ด/ป ส่ง", "สถานะสำนวน",
    "ผ่านมากี่วัน (สูตร 360 วัน)", "จำนวนวัน", "หมายเหตุ",
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const x of filtered) {
    lines.push(
      [
        x.sheet_id, x.seq, x.case_key, x.investigator, x.charge,
        x.incident_date, x.report_date, x.received_date,
        x.suspect_status, x.due_419_date, x.extend_count, x.extend_until,
        x.inv_result, x.send_no, x.sent_date, x.status,
        x.duration_text, x.duration_days ?? "", x.remarks,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  const filename = `cases_${sheet.replace(/\s+/g, "_")}.csv`;
  const encoded = encodeURIComponent(filename);
  return new Response("\ufeff" + lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="cases_export.csv"; filename*=UTF-8''${encoded}`,
    },
  });
});

// Serve frontend HTML, CSS, and JS directly with no-cache headers
app.get("/", (c) =>
  c.html(indexHtml, 200, {
    "Cache-Control": "no-cache, no-store, must-revalidate",
    Pragma: "no-cache",
    Expires: "0",
  })
);

app.get("/static/styles.css", (c) =>
  new Response(stylesCss, {
    status: 200,
    headers: {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "no-cache, no-store, must-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    },
  })
);

app.get("/static/app.js", (c) =>
  new Response(appJs, {
    status: 200,
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-cache, no-store, must-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    },
  })
);

// ==================== CLOUDFLARE CRON TRIGGER (MORNING DIGEST) ====================
async function maybeRunDailyDigest(env: Env): Promise<void> {
  const { config } = await loadNotificationConfig(env);
  if (!config.digest_enabled) return;
  if (!config.telegram_enabled && !config.line_enabled) return;

  const now = nowThDate();
  const dayOfWeek = now.getUTCDay(); // 0=Sun, 6=Sat
  if (config.digest_weekdays_only && (dayOfWeek === 0 || dayOfWeek === 6)) return;

  const today = todayIsoTh(now);
  if (config.last_digest_date === today) return;

  const targetTime = config.digest_time || "08:30";
  if (hhmmTh(now) < targetTime) return;

  const msg = await buildDailyDigestMessage(env.DB, 2569);
  const res = await dispatchNotification(env, msg, { target: "group", channel: "all" });
  if (res.status === "ok" || res.status === "partial") {
    await saveNotificationConfig(env, { last_digest_date: today });
  }
}

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(maybeRunDailyDigest(env));
  },
};
