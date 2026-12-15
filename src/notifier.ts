import type { ContactEntry, Env, NotificationConfig } from "./types";
import { fetchCases, fmtThDateOnly, getKv, getManifest, setKv } from "./helpers";

const DEFAULT_CONFIG: NotificationConfig = {
  telegram_enabled: false,
  telegram_bot_token: "",
  telegram_group_chat_id: "",
  line_enabled: false,
  line_channel_access_token: "",
  line_group_id: "",
  notify_on_chat: true,
  digest_enabled: false,
  digest_time: "08:30",
  digest_weekdays_only: true,
  last_digest_date: "",
};

function parseBoolEnv(val?: string): boolean | null {
  if (!val) return null;
  const low = val.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(low)) return true;
  if (["0", "false", "no", "off"].includes(low)) return false;
  return null;
}

export function maskSecret(secret: string): string {
  const s = (secret || "").trim();
  if (!s) return "";
  if (s.length <= 8) return "***";
  return `${s.slice(0, 4)}***${s.slice(-4)}`;
}

export async function loadNotificationConfig(
  env: Env
): Promise<{ config: NotificationConfig; envOverrides: string[] }> {
  const saved = (await getKv<Partial<NotificationConfig>>(env.DB, "notification_config")) || {};
  const cfg: NotificationConfig = { ...DEFAULT_CONFIG, ...saved };
  const envOverrides: string[] = [];

  if (!cfg.telegram_bot_token && env.TELEGRAM_BOT_TOKEN?.trim()) {
    cfg.telegram_bot_token = env.TELEGRAM_BOT_TOKEN.trim();
    envOverrides.push("TELEGRAM_BOT_TOKEN");
  }
  if (!cfg.telegram_group_chat_id && env.TELEGRAM_GROUP_CHAT_ID?.trim()) {
    cfg.telegram_group_chat_id = env.TELEGRAM_GROUP_CHAT_ID.trim();
    envOverrides.push("TELEGRAM_GROUP_CHAT_ID");
  }
  const tgEnabledEnv = parseBoolEnv(env.TELEGRAM_ENABLED);
  if (tgEnabledEnv !== null && saved.telegram_enabled === undefined) {
    cfg.telegram_enabled = tgEnabledEnv;
    envOverrides.push("TELEGRAM_ENABLED");
  } else if (
    saved.telegram_enabled === undefined &&
    cfg.telegram_bot_token &&
    cfg.telegram_group_chat_id
  ) {
    cfg.telegram_enabled = true;
  }

  if (!cfg.line_channel_access_token && env.LINE_CHANNEL_ACCESS_TOKEN?.trim()) {
    cfg.line_channel_access_token = env.LINE_CHANNEL_ACCESS_TOKEN.trim();
    envOverrides.push("LINE_CHANNEL_ACCESS_TOKEN");
  }
  if (!cfg.line_group_id && env.LINE_GROUP_ID?.trim()) {
    cfg.line_group_id = env.LINE_GROUP_ID.trim();
    envOverrides.push("LINE_GROUP_ID");
  }
  const lineEnabledEnv = parseBoolEnv(env.LINE_ENABLED);
  if (lineEnabledEnv !== null && saved.line_enabled === undefined) {
    cfg.line_enabled = lineEnabledEnv;
    envOverrides.push("LINE_ENABLED");
  } else if (
    saved.line_enabled === undefined &&
    cfg.line_channel_access_token &&
    cfg.line_group_id
  ) {
    cfg.line_enabled = true;
  }

  const notifyChatEnv = parseBoolEnv(env.NOTIFY_ON_CHAT);
  if (notifyChatEnv !== null && saved.notify_on_chat === undefined) {
    cfg.notify_on_chat = notifyChatEnv;
    envOverrides.push("NOTIFY_ON_CHAT");
  }
  const digestEnabledEnv = parseBoolEnv(env.DIGEST_ENABLED);
  if (digestEnabledEnv !== null && saved.digest_enabled === undefined) {
    cfg.digest_enabled = digestEnabledEnv;
    envOverrides.push("DIGEST_ENABLED");
  }
  if (!saved.digest_time && env.DIGEST_TIME?.trim()) {
    cfg.digest_time = env.DIGEST_TIME.trim();
    envOverrides.push("DIGEST_TIME");
  }
  const weekdaysEnv = parseBoolEnv(env.DIGEST_WEEKDAYS_ONLY);
  if (weekdaysEnv !== null && saved.digest_weekdays_only === undefined) {
    cfg.digest_weekdays_only = weekdaysEnv;
    envOverrides.push("DIGEST_WEEKDAYS_ONLY");
  }

  return { config: cfg, envOverrides };
}

export async function getMaskedNotificationConfig(env: Env) {
  const { config, envOverrides } = await loadNotificationConfig(env);
  return {
    telegram_enabled: config.telegram_enabled,
    telegram_bot_token_masked: maskSecret(config.telegram_bot_token),
    telegram_bot_token_set: Boolean(config.telegram_bot_token),
    telegram_group_chat_id: config.telegram_group_chat_id,
    line_enabled: config.line_enabled,
    line_channel_access_token_masked: maskSecret(config.line_channel_access_token),
    line_channel_access_token_set: Boolean(config.line_channel_access_token),
    line_group_id: config.line_group_id,
    notify_on_chat: config.notify_on_chat,
    digest_enabled: config.digest_enabled,
    digest_time: config.digest_time,
    digest_weekdays_only: config.digest_weekdays_only,
    last_digest_date: config.last_digest_date,
    env_overrides: envOverrides,
    storage: {
      mode: "cloudflare-d1",
      persistent_cloud: true,
      label: "Cloudflare D1 (ถาวรบน Edge)",
    },
  };
}

export async function saveNotificationConfig(
  env: Env,
  incoming: Record<string, unknown>
): Promise<NotificationConfig> {
  const { config: cur } = await loadNotificationConfig(env);
  const next: NotificationConfig = { ...cur };

  if (typeof incoming.telegram_enabled === "boolean") next.telegram_enabled = incoming.telegram_enabled;
  if (typeof incoming.telegram_group_chat_id === "string")
    next.telegram_group_chat_id = incoming.telegram_group_chat_id.trim();
  if (incoming.clear_telegram_token === true) {
    next.telegram_bot_token = "";
  } else if (
    typeof incoming.telegram_bot_token === "string" &&
    incoming.telegram_bot_token.trim() &&
    !incoming.telegram_bot_token.includes("***")
  ) {
    next.telegram_bot_token = incoming.telegram_bot_token.trim();
  }

  if (typeof incoming.line_enabled === "boolean") next.line_enabled = incoming.line_enabled;
  if (typeof incoming.line_group_id === "string") next.line_group_id = incoming.line_group_id.trim();
  if (incoming.clear_line_token === true) {
    next.line_channel_access_token = "";
  } else if (
    typeof incoming.line_channel_access_token === "string" &&
    incoming.line_channel_access_token.trim() &&
    !incoming.line_channel_access_token.includes("***")
  ) {
    next.line_channel_access_token = incoming.line_channel_access_token.trim();
  }

  if (typeof incoming.notify_on_chat === "boolean") next.notify_on_chat = incoming.notify_on_chat;
  if (typeof incoming.digest_enabled === "boolean") next.digest_enabled = incoming.digest_enabled;
  if (typeof incoming.digest_time === "string" && incoming.digest_time.trim())
    next.digest_time = incoming.digest_time.trim();
  if (typeof incoming.digest_weekdays_only === "boolean")
    next.digest_weekdays_only = incoming.digest_weekdays_only;
  if (typeof incoming.last_digest_date === "string") next.last_digest_date = incoming.last_digest_date;

  await setKv(env.DB, "notification_config", next);
  return next;
}

export async function loadContacts(db: D1Database): Promise<Record<string, ContactEntry>> {
  return (await getKv<Record<string, ContactEntry>>(db, "investigator_contacts")) || {};
}

export async function saveContacts(
  db: D1Database,
  contacts: Record<string, ContactEntry>
): Promise<void> {
  await setKv(db, "investigator_contacts", contacts);
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string
): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (res.ok && data.ok !== false) {
      return { ok: true, detail: "ส่งข้อความเข้า Telegram สำเร็จ" };
    }
    return { ok: false, detail: `Telegram ตอบกลับผิดพลาด (${res.status}): ${data.description || "unknown"}` };
  } catch (err) {
    return { ok: false, detail: `เชื่อมต่อ Telegram ไม่สำเร็จ: ${String(err)}` };
  }
}

export async function sendLineMessage(
  token: string,
  toId: string,
  text: string
): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        to: toId,
        messages: [{ type: "text", text: text.slice(0, 4900) }],
      }),
    });
    if (res.ok) return { ok: true, detail: "ส่งข้อความเข้า LINE OA สำเร็จ" };
    const body = await res.text().catch(() => "");
    return { ok: false, detail: `LINE ตอบกลับผิดพลาด (${res.status}): ${body.slice(0, 180)}` };
  } catch (err) {
    return { ok: false, detail: `เชื่อมต่อ LINE OA ไม่สำเร็จ: ${String(err)}` };
  }
}

export async function dispatchNotification(
  env: Env,
  text: string,
  opts: { targetInvestigator?: string; target?: string; channel?: string } = {}
) {
  const { config } = await loadNotificationConfig(env);
  const contacts = await loadContacts(env.DB);
  const target = opts.target || "auto";
  const channel = opts.channel || "auto";
  const invContact = opts.targetInvestigator ? contacts[opts.targetInvestigator] : undefined;

  const results: Array<{ channel: string; target_label: string; ok: boolean; detail: string }> = [];

  const wantTg = channel === "auto" || channel === "all" || channel === "telegram";
  const wantLine = channel === "auto" || channel === "all" || channel === "line";

  if (wantTg && (config.telegram_enabled || channel === "telegram") && config.telegram_bot_token) {
    const tgTarget =
      target === "investigator" || (target === "auto" && invContact?.telegram_chat_id)
        ? invContact?.telegram_chat_id || ""
        : config.telegram_group_chat_id;
    const label =
      tgTarget && tgTarget === invContact?.telegram_chat_id
        ? `Telegram (${opts.targetInvestigator})`
        : "Telegram กลุ่มกลาง";
    if (tgTarget) {
      const r = await sendTelegramMessage(config.telegram_bot_token, tgTarget, text);
      results.push({ channel: "telegram", target_label: label, ...r });
    }
  }

  if (wantLine && (config.line_enabled || channel === "line") && config.line_channel_access_token) {
    const lineTarget =
      target === "investigator" || (target === "auto" && invContact?.line_user_id)
        ? invContact?.line_user_id || ""
        : config.line_group_id;
    const label =
      lineTarget && lineTarget === invContact?.line_user_id
        ? `LINE (${opts.targetInvestigator})`
        : "LINE กลุ่มกลาง";
    if (lineTarget) {
      const r = await sendLineMessage(config.line_channel_access_token, lineTarget, text);
      results.push({ channel: "line", target_label: label, ...r });
    }
  }

  if (results.length === 0) {
    return {
      status: "error",
      results: [
        {
          channel: "none",
          target_label: "-",
          ok: false,
          detail: "ยังไม่ได้เปิดใช้งานหรือกรอก Token/Chat ID ในหน้าตั้งค่าแจ้งเตือน",
        },
      ],
    };
  }

  const okCount = results.filter((r) => r.ok).length;
  return {
    status: okCount === results.length ? "ok" : okCount > 0 ? "partial" : "error",
    results,
  };
}

export function buildChatUpdateNotification(
  caseMeta: { case_key: string; sheet_id: string; investigator?: string; charge?: string },
  msg: { sender_name: string; sender_role: string; stage: string; message: string; created_at: string }
): string {
  const stageLine = msg.stage ? `\nขั้นตอน: ${msg.stage}` : "";
  return [
    `💬 อัปเดตความคืบหน้าคดี ${caseMeta.case_key} (${caseMeta.sheet_id})`,
    caseMeta.charge ? `ข้อหา: ${caseMeta.charge}` : "",
    `ผู้แจ้ง: ${msg.sender_name} (${msg.sender_role})${stageLine}`,
    `ข้อความ: ${msg.message}`,
    `เวลา: ${msg.created_at}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function buildDailyDigestMessage(db: D1Database, minYearBe = 2569): Promise<string> {
  let total = 0;
  let unsent = 0;
  let crimes = 0;
  let over5m = 0;
  let over6m = 0;
  let over419 = 0;
  let dueSoon = 0;

  const manifest = await getManifest(db);
  if (manifest) {
    const cases = await fetchCases(db, "ALL", minYearBe);
    total = cases.length;
    for (const c of cases) {
      if (c.is_unsent) {
        unsent++;
        if (c.over_5_months) over5m++;
        if (c.over_6_months) over6m++;
        if (c.over_419) over419++;
        if (c.due_soon_419) dueSoon++;
      } else if (c.status === "อยู่ระหว่างส่งอัยการ") {
        crimes++;
      }
    }
  } else {
    const row = await db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN is_unsent = 1 THEN 1 ELSE 0 END) AS unsent,
          SUM(CASE WHEN status = 'อยู่ระหว่างส่งอัยการ' THEN 1 ELSE 0 END) AS crimes,
          SUM(CASE WHEN is_unsent = 1 AND over_5_months = 1 THEN 1 ELSE 0 END) AS over_5m,
          SUM(CASE WHEN is_unsent = 1 AND over_6_months = 1 THEN 1 ELSE 0 END) AS over_6m,
          SUM(CASE WHEN is_unsent = 1 AND over_419 = 1 THEN 1 ELSE 0 END) AS over_419,
          SUM(CASE WHEN is_unsent = 1 AND due_soon_419 = 1 THEN 1 ELSE 0 END) AS due_soon
         FROM cases WHERE year_be >= ?`
      )
      .bind(minYearBe)
      .first<Record<string, number>>();
    total = row?.total || 0;
    unsent = row?.unsent || 0;
    crimes = row?.crimes || 0;
    over5m = row?.over_5m || 0;
    over6m = row?.over_6m || 0;
    over419 = row?.over_419 || 0;
    dueSoon = row?.due_soon || 0;
  }

  return [
    `📊 สรุปสำนวนคดีประจำวัน (${fmtThDateOnly()})`,
    `ขอบเขต: ชีทปี ${minYearBe % 100} ขึ้นไป`,
    `--------------------------------`,
    `• คดีทั้งหมด: ${total.toLocaleString()} คดี`,
    `• อยู่ระหว่างสอบสวน (ว่าง): ${unsent.toLocaleString()} คดี`,
    `• (ตัด CRIMES) รอส่งเล่มจริง: ${crimes.toLocaleString()} คดี`,
    `• ค้างเกิน 5 เดือน: ${over5m.toLocaleString()} คดี (เกิน 6 ด.: ${over6m.toLocaleString()})`,
    `• เกินกำหนด 419/56: ${over419.toLocaleString()} คดี | ใกล้ครบ ≤15 วัน: ${dueSoon.toLocaleString()} คดี`,
  ].join("\n");
}
