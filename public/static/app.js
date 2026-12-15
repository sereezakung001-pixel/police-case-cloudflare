'use strict';

/* ==================== GLOBAL STATE ==================== */
let sheetsMeta = [];
let allInvestigators = [];
let currentView = 'dashboard';
let currentExcelSheet = 'รวม 69';
let excelCases = [];
let excelLoadSeq = 0;
let currentPage = 1;
const PAGE_SIZE = 100;
let sortCol = '';
let sortAsc = false;

let dashData = null;
let dashPendingScope = 'unsent';
let statusChart = null;
let ageChart = null;

let searchTimer = null;
let crimesSearchTimer = null;
let quickSearchTimer = null;

let crimesGroupsCache = [];
let alertsCache = [];
let activeNoteTarget = null;

// Data Quality state
let dqData = null;
let dqCategoryFilter = 'ALL';

// Notification Contacts state
let notifContactsCache = [];

// Auto-Refresh state
let autoRefreshEnabled = true;
let autoRefreshTimer = null;
let lastDataVersion = { mtime: null, recent_updates_count: null, using_uploaded: false };

// Case cache keyed by `${sheet_id}::${case_key}`
const caseCache = new Map();

// Drawer state
let activeDrawerCase = null;
let activeDrawerMessages = [];
let selectedChatStage = '';

// Quick Search state
let quickSearchMatches = [];
let quickSearchActiveIndex = -1;

// Portal state
let portalCases = [];
let portalFilter = 'all';

// Investigator Roster state
let rosterData = [];
const rosterByName = new Map();
let rosterPositionFilter = 'ALL';

// Admin PIN mode state
let adminToken = '';
let isAdminMode = false;

const LS_SENDER_NAME = 'police_chat_sender_name';
const LS_SENDER_ROLE = 'police_chat_sender_role';
const LS_PORTAL_INV = 'police_portal_investigator';
const LS_AUTO_REFRESH = 'police_auto_refresh_enabled';
const LS_FONT_SCALE = 'police_font_scale';
const LS_UI_THEME = 'police_ui_theme';
const SS_ADMIN_TOKEN = 'police_admin_token';
const PORTAL_ALERTS_MIN_YEAR_BE = 2569;

/* ==================== UTILITIES ==================== */
function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function caseCacheKey(sheetId, caseKey) {
  return `${String(sheetId || '').trim()}::${String(caseKey || '').trim()}`;
}

function rememberCase(c) {
  if (!c || !c.case_key) return;
  const k = caseCacheKey(c.sheet_id, c.case_key);
  const existing = caseCache.get(k);
  caseCache.set(k, existing ? { ...existing, ...c } : { ...c });
}

function rememberCases(list) {
  if (!Array.isArray(list)) return;
  for (const c of list) rememberCase(c);
}

function findCachedCase(sheetId, caseKey) {
  if (sheetId) {
    const exact = caseCache.get(caseCacheKey(sheetId, caseKey));
    if (exact) return exact;
  }
  const cleanKey = String(caseKey || '').trim();
  for (const c of caseCache.values()) {
    if (String(c.case_key || '').trim() === cleanKey) {
      if (!sheetId || c.sheet_id === sheetId) return c;
    }
  }
  return null;
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  const typeCls = type === 'success' ? 'toast-success' : (type === 'error' ? 'toast-error' : '');
  const icon = type === 'success'
    ? 'bi-check-circle-fill'
    : (type === 'error' ? 'bi-exclamation-circle-fill' : 'bi-info-circle-fill');
  el.className = `toast-item ${typeCls}`;
  el.innerHTML = `<i class="bi ${icon}"></i><span>${escHtml(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, 2800);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

function fmtNumOrDash(val, cls = '') {
  const n = Number(val || 0);
  if (!n) return '<span class="num-zero">–</span>';
  return cls ? `<span class="${cls}">${n.toLocaleString()}</span>` : n.toLocaleString();
}

function statusBadge(status) {
  if (status === 'อยู่ระหว่างสอบสวน') {
    return '<span class="badge-status status-unsent">ยังไม่ส่ง (ว่าง)</span>';
  }
  if (status === 'อยู่ระหว่างส่งอัยการ') {
    return '<span class="badge-status status-crimes">(ตัด CRIMES)</span>';
  }
  if (status === 'ส่งอัยการแล้ว') {
    return '<span class="badge-status status-sent">ส่งอัยการแล้ว</span>';
  }
  if (status === 'ปรับ') {
    return '<span class="badge-status status-fined">ปรับ</span>';
  }
  return `<span class="badge-status status-suspended">${escHtml(status || 'งดการสอบสวน')}</span>`;
}

function roleBadgeHtml(role) {
  const r = String(role || '');
  if (r.includes('ผู้บังคับบัญชา') || r.includes('ผกก')) {
    return '<span class="role-badge role-badge-cmd">ผกก./ผบช.</span>';
  }
  if (r.includes('แอดมิน') || r.includes('ธุรการ')) {
    return '<span class="role-badge role-badge-admin">แอดมิน</span>';
  }
  return '<span class="role-badge role-badge-inv">พงส.</span>';
}

function roleBubbleClass(role) {
  const r = String(role || '');
  if (r.includes('ผู้บังคับบัญชา') || r.includes('ผกก')) return 'role-commander';
  if (r.includes('แอดมิน') || r.includes('ธุรการ')) return 'role-admin';
  return 'role-investigator';
}

function stagePillHtml(stage) {
  if (!stage) return '';
  let cls = 'stage-pill';
  if (stage.includes('ส่งเล่มจริง')) cls += ' stage-sent';
  else if (stage.includes('ติดปัญหา') || stage.includes('ขยายเวลา')) cls += ' stage-problem';
  else if (stage.includes('นัดส่ง')) cls += ' stage-schedule';
  return `<span class="${cls}">${escHtml(stage)}</span>`;
}

function due419BadgeHtml(c) {
  if (!c || !c.is_pending) return '';
  if (c.over_419) {
    const overdueTxt = (typeof c.days_to_419 === 'number' && c.days_to_419 < 0)
      ? `เกิน 419 (${Math.abs(c.days_to_419)} วัน)`
      : 'เกิน 419/56';
    return `<span class="badge-overdue-419">${escHtml(overdueTxt)}</span>`;
  }
  if (c.due_soon_419 && typeof c.days_to_419 === 'number') {
    const lbl = c.days_to_419 === 0 ? 'ครบ 419 วันนี้!' : `ใกล้ครบ 419 (เหลือ ${c.days_to_419} วัน)`;
    return `<span class="badge-due-soon">${escHtml(lbl)}</span>`;
  }
  return '';
}

function truncateText(text, maxLen = 70) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + '…';
}

/* ==================== INITIALIZATION ==================== */
async function init() {
  restoreThemePref();
  restoreFontScalePref();
  setupQuickSearchEvents();
  setupComposerEvents();
  setupKeyboardEvents();
  setupUploadEvents();
  setupAdminEvents();
  restoreComposerPrefs();
  restoreAutoRefreshPref();

  await restoreAdminSession();
  await loadSheetsMeta();
  await Promise.all([
    loadAllInvestigators(),
    loadInvestigatorRoster(),
    loadDashboard(),
    loadAlertsCount(),
    loadCrimesCount(),
    pollDataVersion(true),
  ]);

  await handleDeepLinkParams();
}

async function handleDeepLinkParams() {
  const params = new URLSearchParams(window.location.search);
  const urlInv = (params.get('inv') || '').trim();
  const urlCase = (params.get('case') || '').trim();
  const urlSheet = (params.get('sheet') || '').trim();
  const urlAdmin = (params.get('admin') || '').trim();

  if (urlInv) {
    const sel = document.getElementById('portal-inv-select');
    if (sel) {
      ensureOptionExists(sel, urlInv);
      sel.value = urlInv;
      try { localStorage.setItem(LS_PORTAL_INV, urlInv); } catch (_) {}
    }
    switchView('portal');
  }

  if (urlCase) {
    await openCaseDrawer(urlSheet, urlCase);
  }

  if (urlAdmin === '1' && !isAdminMode) {
    openAdminLoginModal();
  }
}

function ensureOptionExists(selectEl, value) {
  if (!value) return;
  const exists = Array.from(selectEl.options).some(o => o.value === value);
  if (!exists) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = value;
    selectEl.appendChild(opt);
  }
}

async function loadSheetsMeta() {
  const res = await fetch('/api/sheets');
  const json = await res.json();
  sheetsMeta = json.sheets || [];

  document.getElementById('sync-status').innerText =
    `อัปเดตไฟล์ล่าสุด: ${json.file_updated_at || '-'} | พร้อมใช้งาน`;
  document.getElementById('source-badge').innerHTML =
    `<i class="bi bi-file-earmark-excel text-warning me-1"></i>ต้นฉบับ: ${escHtml(json.source_file || '-')} (อ่านอย่างเดียว)`;

  const gSel = document.getElementById('global-sheet-select');
  const mrSel = document.getElementById('mr-sheet');
  const crSel = document.getElementById('cr-sheet');
  const prevG = gSel.value;
  const prevMr = mrSel.value;
  const prevCr = crSel.value;

  const existingSheets = sheetsMeta.filter(s => s.exists);
  const existingOpts = existingSheets
    .map(s => `<option value="${escHtml(s.id)}">${escHtml(s.label)} (${Number(s.total_cases || 0)} คดี)</option>`)
    .join('');

  gSel.innerHTML = existingOpts + '<option value="ALL">รวมทุกชีท (อาญา+จราจร)</option>';
  mrSel.innerHTML = existingOpts + '<option value="ALL">รวมทุกชีท</option>';
  crSel.innerHTML = '<option value="ALL">รวมทุกชีท</option>' + existingOpts;

  if (prevG && Array.from(gSel.options).some(o => o.value === prevG)) gSel.value = prevG;
  if (prevMr && Array.from(mrSel.options).some(o => o.value === prevMr)) mrSel.value = prevMr;
  if (prevCr && Array.from(crSel.options).some(o => o.value === prevCr)) crSel.value = prevCr;

  if (!existingSheets.some(s => s.id === currentExcelSheet) && existingSheets.length > 0) {
    currentExcelSheet = existingSheets[0].id;
  }

  renderExcelTabs();
}

async function loadAllInvestigators() {
  try {
    const active69Sheets = sheetsMeta.filter(
      s => s.exists && Number(s.year_be || 0) >= PORTAL_ALERTS_MIN_YEAR_BE
    );
    const targetSheetIds = active69Sheets.length > 0 ? active69Sheets.map(s => s.id) : ['ALL'];
    const responses = await Promise.all(
      targetSheetIds.map(id => fetch(`/api/dashboard?sheet=${encodeURIComponent(id)}&pending_scope=all`).then(r => r.json()))
    );
    const invs = [];
    for (const json of responses) {
      for (const x of (json.investigators || [])) {
        if (x.investigator) invs.push(x.investigator);
      }
    }
    allInvestigators = Array.from(new Set(invs)).sort((a, b) => a.localeCompare(b, 'th'));

    const dl = document.getElementById('investigator-datalist');
    if (dl) {
      dl.innerHTML = allInvestigators.map(name => `<option value="${escHtml(name)}"></option>`).join('');
    }

    const portalSel = document.getElementById('portal-inv-select');
    if (portalSel) {
      const savedInv = portalSel.value || (localStorage.getItem(LS_PORTAL_INV) || '');
      portalSel.innerHTML = '<option value="">-- กรุณาเลือกชื่อ พงส. --</option>' +
        allInvestigators.map(name => `<option value="${escHtml(name)}">${escHtml(name)}</option>`).join('');
      if (savedInv) {
        ensureOptionExists(portalSel, savedInv);
        portalSel.value = savedInv;
      }
    }
  } catch (err) {
    console.error('loadAllInvestigators error:', err);
  }
}

/* ==================== NAVIGATION ==================== */
function switchView(view, skipLoad = false) {
  currentView = view;
  document.querySelectorAll('#main-tabs .nav-link').forEach(el => {
    el.classList.toggle('active', el.dataset.view === view);
  });
  ['dashboard', 'portal', 'roster', 'excel', 'monthly', 'alerts', 'crimes'].forEach(v => {
    const sec = document.getElementById(`view-${v}`);
    if (sec) sec.classList.toggle('d-none', v !== view);
  });
  const gWrap = document.getElementById('global-sheet-selector-wrap');
  if (gWrap) gWrap.classList.toggle('d-none', view !== 'dashboard');

  if (skipLoad) return;

  if (view === 'dashboard') {
    loadDashboard();
  } else if (view === 'portal') {
    loadPortalCases();
  } else if (view === 'roster') {
    loadInvestigatorRoster();
  } else if (view === 'excel') {
    if (excelCases.length === 0) {
      selectExcelSheet(currentExcelSheet);
    } else {
      loadExcelCases();
    }
  } else if (view === 'monthly') {
    loadMonthlyReport(true);
  } else if (view === 'alerts') {
    loadAlerts();
  } else if (view === 'crimes') {
    loadCrimesFollowup();
  }
}

/* ==================== QUICK CASE SEARCH ==================== */
function setupQuickSearchEvents() {
  const input = document.getElementById('quick-search-input');
  const clearBtn = document.getElementById('quick-search-clear');
  const wrap = document.getElementById('quick-search-wrap');
  const dd = document.getElementById('quick-search-dropdown');
  if (!input || !dd) return;

  input.addEventListener('focus', () => {
    wrap.classList.add('focused');
    if (input.value.trim().length > 0 && quickSearchMatches.length > 0) {
      dd.classList.remove('d-none');
    }
  });

  input.addEventListener('blur', () => {
    wrap.classList.remove('focused');
  });

  input.addEventListener('input', () => {
    const val = input.value.trim();
    wrap.classList.toggle('has-value', val.length > 0);
    clearBtn.classList.toggle('d-none', val.length === 0);
    clearTimeout(quickSearchTimer);
    if (!val) {
      quickSearchMatches = [];
      quickSearchActiveIndex = -1;
      dd.classList.add('d-none');
      dd.innerHTML = '';
      return;
    }
    quickSearchTimer = setTimeout(() => runQuickSearch(val), 180);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      if (quickSearchMatches.length > 0) {
        e.preventDefault();
        quickSearchActiveIndex = (quickSearchActiveIndex + 1) % quickSearchMatches.length;
        highlightQuickSearchItem();
      }
    } else if (e.key === 'ArrowUp') {
      if (quickSearchMatches.length > 0) {
        e.preventDefault();
        quickSearchActiveIndex = (quickSearchActiveIndex - 1 + quickSearchMatches.length) % quickSearchMatches.length;
        highlightQuickSearchItem();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (quickSearchMatches.length > 0) {
        const idx = quickSearchActiveIndex >= 0 ? quickSearchActiveIndex : 0;
        const target = quickSearchMatches[idx];
        if (target) selectQuickSearchMatch(target);
      } else if (input.value.trim()) {
        runQuickSearch(input.value.trim(), true);
      }
    } else if (e.key === 'Escape') {
      dd.classList.add('d-none');
      input.blur();
    }
  });

  clearBtn.addEventListener('click', () => {
    input.value = '';
    wrap.classList.remove('has-value');
    clearBtn.classList.add('d-none');
    quickSearchMatches = [];
    quickSearchActiveIndex = -1;
    dd.classList.add('d-none');
    input.focus();
  });

  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) {
      dd.classList.add('d-none');
    }
  });

  dd.addEventListener('click', (e) => {
    const item = e.target.closest('.qs-item');
    if (!item) return;
    const idx = Number(item.dataset.idx);
    const target = quickSearchMatches[idx];
    if (target) selectQuickSearchMatch(target);
  });
}

async function runQuickSearch(query, openFirstIfFound = false) {
  const dd = document.getElementById('quick-search-dropdown');
  try {
    const res = await fetch(`/api/case-lookup?q=${encodeURIComponent(query)}&limit=15`);
    const json = await res.json();
    quickSearchMatches = json.matches || [];
    rememberCases(quickSearchMatches);
    quickSearchActiveIndex = quickSearchMatches.length > 0 ? 0 : -1;

    if (openFirstIfFound && quickSearchMatches.length > 0) {
      selectQuickSearchMatch(quickSearchMatches[0]);
      return;
    }

    if (quickSearchMatches.length === 0) {
      dd.innerHTML = `<div class="qs-empty"><i class="bi bi-search me-1"></i>ไม่พบเลขคดีหรือคำค้น "${escHtml(query)}"</div>`;
      dd.classList.remove('d-none');
      return;
    }

    dd.innerHTML = quickSearchMatches.map((c, idx) => {
      const chatPill = (c.chat_count || 0) > 0
        ? `<span class="badge bg-primary-subtle text-primary rounded-pill"><i class="bi bi-chat-dots-fill me-1"></i>${Number(c.chat_count)}</span>`
        : '';
      const d419 = due419BadgeHtml(c);
      return `
        <div class="qs-item ${idx === 0 ? 'active' : ''}" data-idx="${idx}">
          <div class="d-flex justify-content-between align-items-center gap-2">
            <div class="d-flex align-items-center flex-wrap gap-1">
              <span class="fw-bold text-primary">${escHtml(c.case_key)}</span>
              <span class="badge bg-light text-dark border">${escHtml(c.sheet_id)}</span>
              ${statusBadge(c.status)}
            </div>
            <div class="d-flex align-items-center gap-1">
              ${chatPill}
              ${d419}
            </div>
          </div>
          <div class="small text-dark fw-semibold mt-1">${escHtml(c.investigator || '-')}</div>
          <div class="small text-muted">${escHtml(truncateText(c.charge || '-', 85))}</div>
        </div>
      `;
    }).join('');
    dd.classList.remove('d-none');
  } catch (err) {
    console.error('Quick search error:', err);
  }
}

function highlightQuickSearchItem() {
  const dd = document.getElementById('quick-search-dropdown');
  dd.querySelectorAll('.qs-item').forEach((el, i) => {
    el.classList.toggle('active', i === quickSearchActiveIndex);
    if (i === quickSearchActiveIndex) el.scrollIntoView({ block: 'nearest' });
  });
}

function selectQuickSearchMatch(c) {
  const dd = document.getElementById('quick-search-dropdown');
  dd.classList.add('d-none');
  openCaseDrawer(c.sheet_id, c.case_key, c);
}

/* ==================== DASHBOARD ==================== */
function setDashScope(scope) {
  dashPendingScope = scope;
  document.querySelectorAll('#dash-scope-group button').forEach(btn => {
    const active = btn.dataset.scope === scope;
    btn.className = 'btn ' + (
      active
        ? (scope === 'crimes' ? 'badge-crimes' : (scope === 'all' ? 'btn-dark' : 'btn-danger'))
        : 'btn-outline-secondary'
    );
  });
  loadDashboard();
}

function jumpToOver5m() {
  if (dashPendingScope === 'crimes') {
    jumpToExcel({ status: 'อยู่ระหว่างส่งอัยการ', only_over_5m: true });
  } else if (dashPendingScope === 'unsent') {
    jumpToExcel({ only_unsent: true, only_over_5m: true });
  } else {
    jumpToExcel({ only_over_5m: true });
  }
}

function jumpToDueSoon419() {
  if (dashPendingScope === 'crimes') {
    jumpToExcel({ status: 'อยู่ระหว่างส่งอัยการ', only_due_soon_419: true });
  } else if (dashPendingScope === 'unsent') {
    jumpToExcel({ only_unsent: true, only_due_soon_419: true });
  } else {
    jumpToExcel({ only_due_soon_419: true });
  }
}

function jumpToCrimes(investigator) {
  const gSheet = document.getElementById('global-sheet-select').value;
  document.getElementById('cr-sheet').value = gSheet || 'ALL';
  document.getElementById('cr-q').value = investigator || '';
  document.getElementById('cr-untracked').checked = false;
  switchView('crimes');
}

function onGlobalSheetChange() {
  loadDashboard();
}

async function loadDashboard() {
  const sheet = document.getElementById('global-sheet-select').value;
  const [dashRes] = await Promise.all([
    fetch(`/api/dashboard?sheet=${encodeURIComponent(sheet)}&pending_scope=${encodeURIComponent(dashPendingScope)}`),
    loadDashboardActivity(),
  ]);
  dashData = await dashRes.json();
  const s = dashData.summary || {};

  document.getElementById('kpi-total').innerText = Number(s.total || 0).toLocaleString();
  document.getElementById('kpi-unsent').innerText = Number(s.unsent || 0).toLocaleString();
  document.getElementById('kpi-sending').innerText = Number(s.sending || 0).toLocaleString();
  document.getElementById('kpi-sent').innerText = Number(s.sent || 0).toLocaleString();
  document.getElementById('kpi-other-sub').innerText =
    `ปรับ: ${Number(s.fined || 0)} | งดสอบสวน: ${Number(s.suspended || 0)}`;
  document.getElementById('kpi-due-soon').innerText = Number(s.due_soon_419 || 0).toLocaleString();
  document.getElementById('kpi-over5m').innerText = Number(s.over_5m || 0).toLocaleString();

  const scopeTag = dashPendingScope === 'crimes'
    ? '(ตัด CRIMES)'
    : (dashPendingScope === 'all' ? '(รวม 2 กลุ่ม)' : '(สอบสวน)');
  document.getElementById('kpi-over6m-sub').innerText =
    `เกิน 6 ด.: ${Number(s.over_6m || 0)} | เกิน 419: ${Number(s.over_419 || 0)} ${scopeTag}`;
  document.getElementById('kpi-due-soon-sub').innerText =
    `แชตอัปเดตทั้งหมด: ${Number(s.recent_updates_count || 0)} รายการ`;

  renderCharts(s, dashData.age_breakdown || {});
  renderDashInvTable();
}

async function loadDashboardActivity() {
  const listEl = document.getElementById('dash-activity-list');
  const countEl = document.getElementById('dash-activity-count');
  if (!listEl) return;

  const sheet = document.getElementById('global-sheet-select')?.value || 'ALL';
  try {
    const res = await fetch(`/api/activity?sheet=${encodeURIComponent(sheet)}&limit=15`);
    const json = await res.json();
    const items = json.items || [];
    if (countEl) countEl.innerText = Number(json.total || items.length);

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="p-4 text-center text-muted small">
          <i class="bi bi-chat-square-text fs-3 d-block mb-1 opacity-50"></i>
          ยังไม่มีข้อความอัปเดตความคืบหน้าในชุดข้อมูลนี้<br/>
          ลองค้นหาเลขคดีด้านบนหรือเปิดพอร์ทัล พงส. เพื่อเริ่มบันทึกความคืบหน้า
        </div>`;
      return;
    }

    listEl.innerHTML = items.map(it => `
      <div class="activity-item" data-sheet="${escHtml(it.sheet_id)}" data-case="${escHtml(it.case_key)}">
        <div class="d-flex justify-content-between align-items-center gap-1 mb-1">
          <div class="d-flex align-items-center flex-wrap gap-1">
            <span class="fw-bold text-primary">${escHtml(it.case_key)}</span>
            <span class="badge bg-light text-dark border" style="font-size:10.5px;">${escHtml(it.sheet_id)}</span>
            ${it.stage ? stagePillHtml(it.stage) : ''}
          </div>
          <span class="text-muted" style="font-size:11px; white-space:nowrap;">${escHtml(it.created_at || '')}</span>
        </div>
        <div class="activity-msg-snippet">${escHtml(it.message || '')}</div>
        <div class="d-flex justify-content-between align-items-center mt-1" style="font-size:11.5px;">
          <span class="text-muted">
            ${roleBadgeHtml(it.sender_role)}
            <strong class="text-dark ms-1">${escHtml(it.sender_name || '-')}</strong>
          </span>
          ${it.case_status ? statusBadge(it.case_status) : ''}
        </div>
      </div>
    `).join('');
  } catch (err) {
    console.error('loadDashboardActivity error:', err);
    listEl.innerHTML = '<div class="p-3 text-center text-danger small">ไม่สามารถโหลดรายการความเคลื่อนไหวได้</div>';
  }
}

function renderCharts(s, age) {
  const isDark = document.documentElement.classList.contains('dark');
  const textColor = isDark ? '#e2e8f0' : '#0f172a';
  const subTextColor = isDark ? '#94a3b8' : '#475569';
  const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.08)';
  const cardBorder = isDark ? '#0f172a' : '#ffffff';
  const tooltipBg = isDark ? 'rgba(15, 23, 42, 0.96)' : 'rgba(15, 23, 42, 0.92)';

  const chartFont = { family: "'IBM Plex Sans Thai', 'Inter', sans-serif", size: 13, weight: 500 };
  const ctx1 = document.getElementById('chart-status');
  if (statusChart) statusChart.destroy();
  statusChart = new Chart(ctx1, {
    type: 'doughnut',
    data: {
      labels: ['ยังไม่ส่ง (ว่าง)', '(ตัด CRIMES)', 'ส่งอัยการแล้ว', 'ปรับ', 'งดการสอบสวน'],
      datasets: [{
        data: [s.unsent || 0, s.sending || 0, s.sent || 0, s.fined || 0, s.suspended || 0],
        backgroundColor: ['#e11d48', '#7c3aed', '#059669', '#0891b2', '#64748b'],
        borderWidth: 3,
        borderColor: cardBorder,
        hoverOffset: 8,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '64%',
      plugins: {
        legend: {
          position: 'right',
          labels: {
            usePointStyle: true,
            pointStyle: 'circle',
            boxWidth: 9,
            boxHeight: 9,
            padding: 14,
            color: textColor,
            font: chartFont,
          },
        },
        tooltip: {
          backgroundColor: tooltipBg,
          padding: 10,
          cornerRadius: 10,
          titleFont: { family: "'IBM Plex Sans Thai', sans-serif", size: 13, weight: 'bold' },
          bodyFont: { family: "'IBM Plex Sans Thai', sans-serif", size: 13 },
        },
      },
    },
  });

  const ctx2 = document.getElementById('chart-age');
  if (ageChart) ageChart.destroy();
  const ageLabels = ['ไม่เกิน 30 วัน', '1-3 เดือน', '3-5 เดือน', '5-6 เดือน', 'เกิน 6 เดือน'];
  ageChart = new Chart(ctx2, {
    type: 'bar',
    data: {
      labels: ['≤30 วัน', '1–3 ด.', '3–5 ด.', '5–6 ด.', '>6 ด.'],
      datasets: [{
        label: 'จำนวนสำนวนค้าง (คดี)',
        data: ageLabels.map(k => age[k] || 0),
        backgroundColor: ['#0ea5e9', '#3b82f6', '#f59e0b', '#f97316', '#e11d48'],
        borderRadius: 8,
        borderSkipped: false,
        maxBarThickness: 42,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: tooltipBg,
          padding: 10,
          cornerRadius: 10,
          titleFont: { family: "'IBM Plex Sans Thai', sans-serif", size: 13, weight: 'bold' },
          bodyFont: { family: "'IBM Plex Sans Thai', sans-serif", size: 13 },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          border: { display: false },
          grid: { color: gridColor },
          ticks: { precision: 0, color: subTextColor, font: chartFont },
        },
        x: {
          border: { display: false },
          grid: { display: false },
          ticks: { color: textColor, font: chartFont },
        },
      },
    },
  });
}

function renderDashInvTable() {
  if (!dashData) return;
  const q = (document.getElementById('dash-inv-search').value || '').toLowerCase();
  const rows = (dashData.investigators || []).filter(r => {
    const hay = `${r.investigator || ''} ${r.position || ''} ${r.remarks || ''}`.toLowerCase();
    return hay.includes(q);
  });
  const tbody = document.getElementById('dash-inv-tbody');
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="14" class="text-center py-4 text-muted">ไม่พบรายชื่อพนักงานสอบสวน</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map((r, i) => {
    const pct = typeof r.completion_pct === 'number'
      ? r.completion_pct
      : (r.total ? Math.round(((r.sent + (r.fined_suspended || 0)) / r.total) * 1000) / 10 : 0);
    const barColor = pct >= 80 ? '#059669' : (pct >= 50 ? '#2563eb' : '#d97706');
    const dueSoon = Number(r.due_soon_419 || 0);
    const rosterMeta = rosterByName.get(r.investigator) || {};
    const pos = r.position || rosterMeta.position || '';
    const rem = r.remarks || rosterMeta.remarks || '';
    const metaSub = (pos || rem)
      ? `<div class="d-flex align-items-center flex-wrap gap-1 mt-1">
           ${pos ? `<span class="inv-pos-sub">${escHtml(pos)}</span>` : ''}
           ${rem ? `<span class="badge-inv-remark">${escHtml(rem)}</span>` : ''}
         </div>`
      : '';

    return `
      <tr class="inv-row-click" data-inv="${escHtml(r.investigator)}">
        <td class="col-num text-muted">${i + 1}</td>
        <td class="col-text col-sticky">
          <div class="fw-semibold" style="color: var(--cf-forest-dark);">${escHtml(r.investigator)}</div>
          ${metaSub}
        </td>
        <td class="col-num fw-bold">${fmtNumOrDash(r.total)}</td>
        <td class="col-num">${fmtNumOrDash(r.unsent, 'fw-bold text-danger')}</td>
        <td class="col-num js-crimes-cell"
            data-inv="${escHtml(r.investigator)}"
            title="คลิกเพื่อติดตามส่งจริง (ตัด CRIMES) ของ พงส. ท่านนี้">
          ${r.sending ? `<span class="badge badge-crimes">${Number(r.sending)}</span>` : '<span class="num-zero">–</span>'}
        </td>
        <td class="col-num">${fmtNumOrDash(r.sent, 'text-success fw-semibold')}</td>
        <td class="col-num">
          <div class="completion-wrap">
            <div class="completion-track">
              <div class="completion-fill" style="width:${Math.min(100, Math.max(0, pct))}%; background:${barColor};"></div>
            </div>
            <span class="completion-pct-label" style="color:${barColor};">${pct.toFixed(0)}%</span>
          </div>
        </td>
        <td class="col-num">${fmtNumOrDash(r.le_30d)}</td>
        <td class="col-num">${fmtNumOrDash(r.m1_3)}</td>
        <td class="col-num">${fmtNumOrDash(r.m3_5)}</td>
        <td class="col-num">${fmtNumOrDash(r.m5_6, 'fw-bold text-amber')}</td>
        <td class="col-num">${fmtNumOrDash(r.gt_6m, 'fw-bold text-danger')}</td>
        <td class="col-num">${dueSoon ? `<span class="badge-due-soon">${dueSoon}</span>` : '<span class="num-zero">–</span>'}</td>
        <td class="col-num">${r.over_419 ? `<span class="badge-overdue-419">${Number(r.over_419)}</span>` : '<span class="num-zero">–</span>'}</td>
      </tr>
    `;
  }).join('');
}

/* ==================== INVESTIGATOR PORTAL ==================== */
function renderPortalInvMeta(invName) {
  const metaEl = document.getElementById('portal-inv-meta');
  if (!metaEl) return;
  const info = invName ? rosterByName.get(invName) : null;
  if (!info || (!info.position && !info.remarks)) {
    metaEl.classList.add('d-none');
    metaEl.innerHTML = '';
    return;
  }
  const parts = [];
  if (info.position) {
    parts.push(`<span class="badge bg-light text-dark fw-semibold"><i class="bi bi-briefcase-fill text-primary me-1"></i>${escHtml(info.position)}</span>`);
  }
  if (info.remarks) {
    parts.push(`<span class="badge-inv-remark badge-inv-remark-hero"><i class="bi bi-bookmark-star-fill me-1"></i>${escHtml(info.remarks)}</span>`);
  }
  metaEl.innerHTML = parts.join('');
  metaEl.classList.remove('d-none');
}

function onPortalInvChange() {
  const inv = document.getElementById('portal-inv-select').value;
  try {
    if (inv) localStorage.setItem(LS_PORTAL_INV, inv);
    else localStorage.removeItem(LS_PORTAL_INV);
  } catch (_) {}
  renderPortalInvMeta(inv);
  loadPortalCases();
}

function setPortalFilter(filter) {
  portalFilter = filter;
  document.querySelectorAll('#portal-filter-pills .portal-filter-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.pfilter === filter);
  });
  renderPortalCards();
}

async function copyPortalPersonalLink() {
  const inv = document.getElementById('portal-inv-select').value;
  if (!inv) {
    showToast('กรุณาเลือกชื่อพนักงานสอบสวนก่อนคัดลอกลิงก์', 'error');
    return;
  }
  const url = `${window.location.origin}${window.location.pathname}?inv=${encodeURIComponent(inv)}`;
  const ok = await copyText(url);
  if (ok) showToast(`คัดลอกลิงก์ส่วนตัวของ ${inv} แล้ว`, 'success');
  else showToast('ไม่สามารถคัดลอกลิงก์ได้', 'error');
}

function portalUrgencyScore(c) {
  let score = 0;
  if (c.over_419) score += 100000;
  if (c.over_6_months) score += 50000;
  if (c.due_soon_419) {
    const days = typeof c.days_to_419 === 'number' ? c.days_to_419 : 15;
    score += 30000 + (15 - days) * 100;
  }
  if (c.over_5_months) score += 10000;
  score += Number(c.duration_days || 0);
  return score;
}

async function loadPortalCases() {
  const inv = document.getElementById('portal-inv-select').value;
  const controls = document.getElementById('portal-controls');
  const container = document.getElementById('portal-cards-container');
  renderPortalInvMeta(inv);

  if (!inv) {
    controls.classList.add('d-none');
    container.innerHTML = `
      <div class="col-12">
        <div class="surface-card p-5 text-center text-muted">
          <i class="bi bi-person-check fs-1 text-primary opacity-50 d-block mb-2"></i>
          <h6 class="fw-bold text-dark">กรุณาเลือกชื่อพนักงานสอบสวนด้านบน</h6>
          <p class="small mb-0">ระบบจะจำชื่อที่เลือกไว้ในเครื่องนี้ให้อัตโนมัติ หรือใช้ลิงก์ส่วนตัวของ พงส. เพื่อเปิดหน้านี้ได้ทันที</p>
        </div>
      </div>`;
    return;
  }

  controls.classList.remove('d-none');
  container.innerHTML = '<div class="col-12"><div class="surface-card p-4 text-center text-muted">กำลังโหลดรายการคดีค้างของ ' + escHtml(inv) + '...</div></div>';

  try {
    const res = await fetch(`/api/cases?sheet=ALL&min_year_be=2569&investigator=${encodeURIComponent(inv)}`);
    const json = await res.json();
    const allForInv = json.data || [];
    rememberCases(allForInv);

    // Only pending cases: อยู่ระหว่างสอบสวน and อยู่ระหว่างส่งอัยการ (ตัด CRIMES)
    portalCases = allForInv
      .filter(c => c.is_pending || c.status === 'อยู่ระหว่างสอบสวน' || c.status === 'อยู่ระหว่างส่งอัยการ')
      .sort((a, b) => portalUrgencyScore(b) - portalUrgencyScore(a));

    updatePortalCounts();
    renderPortalCards();
  } catch (err) {
    console.error('loadPortalCases error:', err);
    container.innerHTML = '<div class="col-12"><div class="alert alert-danger">ไม่สามารถโหลดรายการคดีได้ กรุณาลองใหม่</div></div>';
  }
}

function updatePortalCounts() {
  const unsent = portalCases.filter(c => c.is_unsent || c.status === 'อยู่ระหว่างสอบสวน').length;
  const crimes = portalCases.filter(c => c.status === 'อยู่ระหว่างส่งอัยการ').length;
  const urgent = portalCases.filter(c => c.over_419 || c.due_soon_419 || c.over_5_months).length;

  document.getElementById('pf-count-all').innerText = portalCases.length;
  document.getElementById('pf-count-unsent').innerText = unsent;
  document.getElementById('pf-count-crimes').innerText = crimes;
  document.getElementById('pf-count-urgent').innerText = urgent;
}

function renderPortalCards() {
  const container = document.getElementById('portal-cards-container');
  const q = (document.getElementById('portal-search').value || '').trim().toLowerCase();

  let list = portalCases;
  if (portalFilter === 'unsent') {
    list = list.filter(c => c.is_unsent || c.status === 'อยู่ระหว่างสอบสวน');
  } else if (portalFilter === 'crimes') {
    list = list.filter(c => c.status === 'อยู่ระหว่างส่งอัยการ');
  } else if (portalFilter === 'urgent') {
    list = list.filter(c => c.over_419 || c.due_soon_419 || c.over_5_months);
  }

  if (q) {
    list = list.filter(c => {
      const hay = `${c.case_key} ${c.charge} ${c.sheet_id} ${c.latest_chat_message || ''} ${c.latest_chat_stage || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div class="col-12">
        <div class="surface-card p-5 text-center text-success">
          <i class="bi bi-check-circle-fill fs-1 d-block mb-2"></i>
          <h6 class="fw-bold">ไม่พบสำนวนค้างตามตัวกรองที่เลือก</h6>
          <p class="small text-muted mb-0">ยอดเยี่ยม! ไม่มีคดีค้างในกลุ่มนี้</p>
        </div>
      </div>`;
    return;
  }

  container.innerHTML = list.map(c => {
    let urgencyCls = 'urgent-normal';
    if (c.over_419 || c.over_6_months) urgencyCls = 'urgent-red';
    else if (c.due_soon_419 || c.over_5_months) urgencyCls = 'urgent-amber';
    else if (c.status === 'อยู่ระหว่างส่งอัยการ') urgencyCls = 'urgent-purple';

    const chatCount = Number(c.chat_count || 0);
    let latestBox = '';
    if (c.latest_chat_message) {
      latestBox = `
        <div class="portal-chat-snippet mt-2">
          <div class="d-flex justify-content-between align-items-center gap-1 mb-1">
            <div class="d-flex align-items-center flex-wrap gap-1">
              ${c.latest_chat_stage ? stagePillHtml(c.latest_chat_stage) : '<span class="badge bg-primary-subtle text-primary">อัปเดตล่าสุด</span>'}
              <span class="small fw-semibold text-dark">${escHtml(c.latest_chat_sender || '')}</span>
            </div>
            <span class="text-muted" style="font-size:11px;">${escHtml(c.latest_chat_at || '')}</span>
          </div>
          <div class="text-dark small">${escHtml(truncateText(c.latest_chat_message, 120))}</div>
        </div>`;
    } else if (c.followup_note || c.followup_status) {
      latestBox = `
        <div class="portal-chat-snippet mt-2">
          <span class="badge bg-info text-dark me-1">${escHtml(c.followup_status || 'โน้ตติดตาม')}</span>
          <span class="small text-dark">${escHtml(truncateText(c.followup_note || '', 110))}</span>
        </div>`;
    } else {
      latestBox = `
        <div class="portal-chat-snippet mt-2 text-muted small fst-italic">
          <i class="bi bi-chat-dots me-1"></i>ยังไม่มีบันทึกความคืบหน้า — กดปุ่มด้านล่างเพื่ออัปเดตสถานะให้ธุรการทราบ
        </div>`;
    }

    return `
      <div class="col-md-6 col-xl-4">
        <div class="portal-case-card ${urgencyCls} p-3">
          <div class="d-flex justify-content-between align-items-start gap-2 mb-2">
            <div>
              <div class="d-flex align-items-center flex-wrap gap-1">
                <span class="fs-6 fw-bold text-primary">${escHtml(c.case_key)}</span>
                <span class="badge bg-light text-dark border">${escHtml(c.sheet_id)}</span>
                ${statusBadge(c.status)}
              </div>
            </div>
            <div class="text-end">
              ${due419BadgeHtml(c)}
              ${c.over_6_months ? '<span class="badge bg-danger ms-1">เกิน 6 ด.</span>' : (c.over_5_months ? '<span class="badge bg-warning text-dark ms-1">เกิน 5 ด.</span>' : '')}
            </div>
          </div>

          <div class="fw-semibold text-dark mb-2" style="font-size:13.5px;">${escHtml(c.charge || '-')}</div>

          <div class="row g-1 small text-muted mb-1">
            <div class="col-6"><i class="bi bi-calendar-event me-1"></i>รับคำร้อง: <strong class="text-dark">${escHtml(c.received_date || '-')}</strong></div>
            <div class="col-6"><i class="bi bi-hourglass-split me-1"></i>ผ่านมา: <strong class="${c.over_6_months ? 'text-danger' : (c.over_5_months ? 'text-warning-emphasis' : 'text-dark')}">${escHtml(c.duration_text || '-')}</strong></div>
            <div class="col-12"><i class="bi bi-alarm me-1"></i>ครบกำหนด 419/56: <strong class="${c.over_419 ? 'text-danger' : (c.due_soon_419 ? 'text-amber' : 'text-dark')}">${escHtml(c.due_419_date || '-')}</strong></div>
          </div>

          ${latestBox}

          <div class="mt-auto pt-3 d-flex gap-2">
            <button type="button" class="btn btn-primary btn-sm flex-grow-1 fw-bold js-open-chat"
              data-sheet="${escHtml(c.sheet_id)}" data-case="${escHtml(c.case_key)}">
              <i class="bi bi-chat-dots-fill me-1"></i>อัปเดตความคืบหน้า / แชต
              ${chatCount > 0 ? `<span class="badge bg-light text-primary rounded-pill ms-1">${chatCount}</span>` : ''}
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

/* ==================== EXCEL TABLE VIEW ==================== */
function renderExcelTabs() {
  const bar = document.getElementById('excel-tabs-bar');
  if (!bar) return;
  bar.innerHTML = sheetsMeta.map(s => {
    const activeCls = s.id === currentExcelSheet ? 'active' : '';
    const missCls = s.exists ? '' : 'missing-sheet';
    const badge = s.exists
      ? `<span class="badge ${s.unsent_cases > 0 ? 'bg-danger' : 'bg-secondary'} rounded-pill">${Number(s.total_cases || 0)}</span>`
      : '<span class="badge bg-light text-muted border">รอปีถัดไป</span>';
    return `
      <div class="excel-tab ${activeCls} ${missCls}" data-sheet-tab="${escHtml(s.id)}">
        <i class="bi bi-file-earmark-spreadsheet text-success"></i>
        <span>${escHtml(s.label)}</span>
        ${badge}
      </div>
    `;
  }).join('');
}

function jumpToExcel(filters) {
  const gSheet = document.getElementById('global-sheet-select').value;
  if (gSheet && gSheet !== 'ALL') {
    currentExcelSheet = gSheet;
  }
  resetExcelFilters(false);
  if (filters.investigator) document.getElementById('fx-inv').dataset.pending = filters.investigator;
  if (filters.status) document.getElementById('fx-status').value = filters.status;
  if (filters.only_unsent) document.getElementById('fx-unsent').checked = true;
  if (filters.only_over_5m) document.getElementById('fx-over5m').checked = true;
  if (filters.only_due_soon_419) document.getElementById('fx-due419').checked = true;
  switchView('excel', true);
  selectExcelSheet(currentExcelSheet);
}

async function selectExcelSheet(sheetId) {
  currentExcelSheet = sheetId;
  renderExcelTabs();
  document.getElementById('excel-active-label').innerText = sheetId;

  const meta = sheetsMeta.find(s => s.id === sheetId);
  const missingBanner = document.getElementById('excel-missing-banner');
  const scrollBox = document.getElementById('excel-scroll-box');
  if (meta && !meta.exists) {
    document.getElementById('missing-sheet-name').innerText = sheetId;
    missingBanner.classList.remove('d-none');
    scrollBox.classList.add('d-none');
    document.getElementById('excel-row-count').innerText = '(0 รายการ)';
    return;
  }
  missingBanner.classList.add('d-none');
  scrollBox.classList.remove('d-none');

  const dashRes = await fetch(`/api/dashboard?sheet=${encodeURIComponent(sheetId)}`);
  const dJson = await dashRes.json();
  const invSel = document.getElementById('fx-inv');
  const pendingInv = invSel.dataset.pending || invSel.value || '';
  invSel.dataset.pending = '';
  invSel.innerHTML = '<option value="">-- ทั้งหมด --</option>' +
    (dJson.investigators || []).map(x =>
      `<option value="${escHtml(x.investigator)}">${escHtml(x.investigator)} (${Number(x.unsent || 0)} ค้าง)</option>`
    ).join('');
  if (pendingInv) invSel.value = pendingInv;

  await loadExcelCases();
}

function debouncedLoadCases() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadExcelCases, 220);
}

function buildExcelParams() {
  return new URLSearchParams({
    sheet: currentExcelSheet,
    q: document.getElementById('fx-q').value,
    investigator: document.getElementById('fx-inv').value,
    status: document.getElementById('fx-status').value,
    age_bucket: document.getElementById('fx-age').value,
    only_unsent: document.getElementById('fx-unsent').checked,
    only_over_5m: document.getElementById('fx-over5m').checked,
    only_due_soon_419: document.getElementById('fx-due419').checked,
  });
}

async function loadExcelCases() {
  const reqSeq = ++excelLoadSeq;
  const params = buildExcelParams();
  const res = await fetch(`/api/cases?${params.toString()}`);
  const json = await res.json();
  if (reqSeq !== excelLoadSeq) return;
  excelCases = json.data || [];
  rememberCases(excelCases);
  currentPage = 1;
  renderExcelTable();
}

function resetExcelFilters(reload = true) {
  document.getElementById('fx-q').value = '';
  document.getElementById('fx-inv').value = '';
  document.getElementById('fx-status').value = '';
  document.getElementById('fx-age').value = '';
  document.getElementById('fx-unsent').checked = false;
  document.getElementById('fx-over5m').checked = false;
  document.getElementById('fx-due419').checked = false;
  if (reload) loadExcelCases();
}

function sortExcel(col) {
  if (sortCol === col) sortAsc = !sortAsc;
  else { sortCol = col; sortAsc = true; }
  excelCases.sort((a, b) => {
    const va = a[col] ?? '';
    const vb = b[col] ?? '';
    if (typeof va === 'number' && typeof vb === 'number') return sortAsc ? va - vb : vb - va;
    return sortAsc ? String(va).localeCompare(String(vb), 'th') : String(vb).localeCompare(String(va), 'th');
  });
  currentPage = 1;
  renderExcelTable();
}

function changePage(delta) {
  const totalPages = Math.max(1, Math.ceil(excelCases.length / PAGE_SIZE));
  currentPage = Math.min(totalPages, Math.max(1, currentPage + delta));
  renderExcelTable();
  document.getElementById('excel-scroll-box').scrollTop = 0;
}

function progressAndChatCellHtml(c) {
  const chatCount = Number(c.chat_count || 0);
  const chatBtnCls = chatCount > 0 ? 'btn btn-chat-trigger has-chat' : 'btn btn-outline-primary btn-chat-trigger';
  const chatBtnTxt = chatCount > 0 ? `💬 ${chatCount}` : '💬 แชต';

  let chatSnippet = '';
  if (c.latest_chat_message) {
    chatSnippet = `
      <div class="chat-preview-inline">
        ${c.latest_chat_stage ? `<div class="mb-1">${stagePillHtml(c.latest_chat_stage)}</div>` : ''}
        <div>${escHtml(truncateText(c.latest_chat_message, 65))}</div>
        <div class="text-muted" style="font-size:10.5px;">${escHtml(c.latest_chat_sender || '')} ${c.latest_chat_at ? '• ' + escHtml(c.latest_chat_at) : ''}</div>
      </div>`;
  }

  let noteSnippet = '';
  if (c.followup_status || c.followup_note) {
    const st = c.followup_status ? `<span class="badge bg-info text-dark me-1">${escHtml(c.followup_status)}</span>` : '';
    const nt = c.followup_note ? `<span class="small text-dark">${escHtml(truncateText(c.followup_note, 55))}</span>` : '';
    noteSnippet = `<div class="small">${st}${nt}</div>`;
  }

  const hasNote = Boolean(c.followup_status || c.followup_note);
  const noteBtnLbl = hasNote ? 'โน้ต' : '+โน้ต';
  const noteBtnCls = hasNote ? 'btn-outline-secondary' : 'btn-outline-dark';

  return `
    <div class="d-flex flex-column gap-1">
      ${chatSnippet}
      ${noteSnippet}
      <div class="d-flex flex-wrap gap-1">
        <button type="button" class="${chatBtnCls} js-open-chat"
          data-sheet="${escHtml(c.sheet_id)}" data-case="${escHtml(c.case_key)}">
          ${chatBtnTxt}
        </button>
        <button type="button" class="btn ${noteBtnCls} py-0 px-2 js-open-note" style="font-size:11px;"
          data-sheet="${escHtml(c.sheet_id)}" data-case="${escHtml(c.case_key)}">
          <i class="bi bi-pencil-square me-1"></i>${noteBtnLbl}
        </button>
      </div>
    </div>
  `;
}

function renderExcelTable() {
  const total = excelCases.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const start = (currentPage - 1) * PAGE_SIZE;
  const slice = excelCases.slice(start, start + PAGE_SIZE);

  document.getElementById('excel-row-count').innerText = `(${total.toLocaleString()} รายการ)`;
  document.getElementById('excel-page-info').innerText = `หน้า ${currentPage}/${totalPages}`;

  const tbody = document.getElementById('excel-tbody');
  if (slice.length === 0) {
    tbody.innerHTML = '<tr><td colspan="17" class="text-center py-5 text-muted">ไม่พบข้อมูลสำนวนตามเงื่อนไขที่เลือก</td></tr>';
    return;
  }

  tbody.innerHTML = slice.map((c, idx) => {
    const rowCls = c.over_6_months ? 'row-over-6m' : (c.over_5_months ? 'row-over-5m' : '');
    const durBadge = c.duration_text
      ? `<span class="fw-bold ${c.over_6_months ? 'text-danger' : (c.over_5_months ? 'text-warning-emphasis' : 'text-dark')}">${escHtml(c.duration_text)}</span>`
      : '<span class="text-muted">-</span>';
    const sendNoCell = c.send_no
      ? `<span class="fw-semibold">${escHtml(c.send_no)}</span>`
      : '<span class="text-danger fst-italic">(ว่าง)</span>';
    const due419Extras = due419BadgeHtml(c);
    const chatCount = Number(c.chat_count || 0);

    return `
      <tr class="${rowCls}">
        <td class="col-num text-muted">${start + idx + 1}</td>
        <td class="col-text col-case-sticky">
          <div class="case-key-cell">
            <a href="javascript:void(0)" class="case-key-link js-open-chat"
               data-sheet="${escHtml(c.sheet_id)}" data-case="${escHtml(c.case_key)}">
              ${escHtml(c.case_key)}
            </a>
            <button type="button" class="btn-chat-mini ${chatCount > 0 ? 'has-chat' : ''} js-open-chat"
               data-sheet="${escHtml(c.sheet_id)}" data-case="${escHtml(c.case_key)}"
               title="เปิดแชตความคืบหน้าคดี ${escHtml(c.case_key)}">
              <i class="bi bi-chat-dots"></i><span>แชต${chatCount > 0 ? ` (${chatCount})` : ''}</span>
            </button>
          </div>
        </td>
        <td class="col-text fw-semibold">${escHtml(c.investigator)}</td>
        <td class="col-text cell-wrap">${escHtml(c.charge)}</td>
        <td class="col-date">${escHtml(c.incident_date || '–')}</td>
        <td class="col-date">${escHtml(c.report_date || '–')}</td>
        <td class="col-date">${escHtml(c.received_date || '–')}</td>
        <td class="col-text">${escHtml(c.suspect_status || '–')}</td>
        <td class="col-date">${escHtml(c.due_419_date || '–')} ${due419Extras}</td>
        <td class="col-text">${c.extend_count ? `ครั้งที่ ${escHtml(c.extend_count)} (${escHtml(c.extend_until || '')})` : '<span class="num-zero">–</span>'}</td>
        <td class="col-text">${escHtml(c.inv_result || '–')}</td>
        <td class="col-text">${sendNoCell}</td>
        <td class="col-date">${escHtml(c.sent_date || '–')}</td>
        <td class="col-text">${statusBadge(c.status)}</td>
        <td class="col-num">${durBadge}</td>
        <td class="col-text cell-wrap text-muted">${escHtml(c.remarks || '')}</td>
        <td class="col-text cell-wrap">${progressAndChatCellHtml(c)}</td>
      </tr>
    `;
  }).join('');
}

function exportCsv() {
  const params = buildExcelParams();
  window.location.href = `/api/export?${params.toString()}`;
}

/* ==================== MONTHLY REPORT ==================== */
async function loadMonthlyReport(refreshMonths) {
  const sheet = document.getElementById('mr-sheet').value;
  const monthSel = document.getElementById('mr-month');
  if (refreshMonths) {
    const dRes = await fetch(`/api/dashboard?sheet=${encodeURIComponent(sheet)}`);
    const dJson = await dRes.json();
    const months = dJson.available_months || [];
    monthSel.innerHTML = months.map(m =>
      `<option value="${escHtml(m.key)}">${escHtml(m.label)} (${escHtml(m.key)})</option>`
    ).join('');
  }
  const month = monthSel.value;
  const res = await fetch(`/api/monthly-report?sheet=${encodeURIComponent(sheet)}&month=${encodeURIComponent(month)}`);
  const json = await res.json();
  rememberCases(json.cases || []);

  document.getElementById('mr-total').innerText = Number(json.total_cases || 0);
  document.getElementById('mr-unsent').innerText = Number(json.unsent_cases || 0);
  document.getElementById('mr-over419').innerText = Number(json.over_419_cases || 0);
  document.getElementById('mr-label-1').innerText = json.month_label || '-';
  document.getElementById('mr-label-2').innerText = json.month_label || '-';

  document.getElementById('mr-inv-tbody').innerHTML = (json.investigators || []).map(r => `
    <tr>
      <td class="col-text fw-semibold">${escHtml(r.investigator)}</td>
      <td class="col-num fw-bold">${fmtNumOrDash(r.total)}</td>
      <td class="col-num">${fmtNumOrDash(r.unsent, 'text-danger fw-bold')}</td>
      <td class="col-num">${fmtNumOrDash(r.sent, 'text-success')}</td>
      <td class="col-num">${r.over_419 ? `<span class="badge-overdue-419">${Number(r.over_419)}</span>` : '<span class="num-zero">–</span>'}</td>
    </tr>
  `).join('') || '<tr><td colspan="5" class="text-center py-3 text-muted">ไม่มีข้อมูลในเดือนนี้</td></tr>';

  document.getElementById('mr-cases-tbody').innerHTML = (json.cases || []).map(c => `
    <tr>
      <td class="col-text col-sticky">
        <a href="javascript:void(0)" class="case-key-link js-open-chat"
           data-sheet="${escHtml(c.sheet_id)}" data-case="${escHtml(c.case_key)}">
          ${escHtml(c.case_key)}
        </a>
      </td>
      <td class="col-text">${escHtml(c.investigator)}</td>
      <td class="col-text col-wrap">${escHtml(c.charge)}</td>
      <td class="col-date">${escHtml(c.received_date || '–')}</td>
      <td class="col-num fw-semibold">${escHtml(c.duration_text || '–')}</td>
      <td class="col-text">${statusBadge(c.status)}</td>
    </tr>
  `).join('') || '<tr><td colspan="6" class="text-center py-3 text-muted">ไม่มีรายการคดี</td></tr>';
}

/* ==================== ALERTS (> 5 MONTHS) ==================== */
async function loadAlertsCount() {
  const res = await fetch('/api/alerts?sheet=ALL&min_year_be=2569&min_days=150');
  const json = await res.json();
  document.getElementById('nav-alert-badge').innerText = Number(json.total_overdue_cases || 0);
}

async function loadAlerts() {
  const minDays = document.getElementById('alert-min-days').value;
  const res = await fetch(`/api/alerts?sheet=ALL&min_year_be=2569&min_days=${encodeURIComponent(minDays)}`);
  const json = await res.json();
  document.getElementById('nav-alert-badge').innerText = Number(json.total_overdue_cases || 0);

  const container = document.getElementById('alerts-container');
  alertsCache = json.alerts || [];
  if (alertsCache.length === 0) {
    container.innerHTML = '<div class="col-12"><div class="alert alert-success">ไม่พบสำนวนค้างเกินเกณฑ์ที่กำหนด</div></div>';
    return;
  }

  container.innerHTML = alertsCache.map((a, idx) => `
    <div class="col-lg-6">
      <div class="surface-card h-100 overflow-hidden">
        <div class="px-3 py-2 bg-white border-bottom d-flex justify-content-between align-items-center gap-2">
          <div>
            <span class="fw-bold text-primary fs-6">${escHtml(a.investigator)}</span>
            <div class="small text-muted">สูงสุด: ${escHtml(a.max_duration_text || '-')} | ยังไม่ส่ง: ${Number(a.unsent_count || 0)} คดี</div>
          </div>
          <span class="badge bg-danger fs-6 flex-shrink-0">${Number(a.total_overdue || 0)} คดี</span>
        </div>
        <div class="p-3">
          <div class="alert-msg-box mb-2" id="alert-msg-${idx}">${escHtml(a.message)}</div>
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2">
            <span class="small ${a.has_contact ? 'text-success fw-semibold' : 'text-muted'}">
              <i class="bi bi-chat-dots me-1"></i>${a.has_contact ? 'ผูก LINE/Telegram แล้ว' : 'ยังไม่ผูก Chat ID (ตั้งค่าได้ที่ปุ่ม ตั้งค่าแจ้งเตือน)'}
            </span>
            <div class="alert-actions">
              <button type="button" class="btn btn-sm btn-outline-primary btn-nowrap js-copy-alert" data-idx="${idx}">
                <i class="bi bi-clipboard me-1"></i>คัดลอกข้อความส่งแชท
              </button>
              <button type="button" class="btn btn-sm btn-primary btn-nowrap admin-only js-push-alert" data-idx="${idx}">
                <i class="bi bi-send-fill me-1"></i>ส่งเข้าแชตทันที
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `).join('');
}

async function copyAlertMsg(idx) {
  const el = document.getElementById(`alert-msg-${idx}`);
  if (!el) return;
  const ok = await copyText(el.innerText);
  if (ok) showToast('คัดลอกข้อความแจ้งเตือนแล้ว สามารถวางส่งในแชท LINE ได้ทันที', 'success');
  else showToast('ไม่สามารถคัดลอกข้อความได้', 'error');
}

/* ==================== CRIMES FOLLOW-UP ==================== */
async function loadCrimesCount() {
  const res = await fetch('/api/crimes-followup?sheet=ALL');
  const json = await res.json();
  document.getElementById('nav-crimes-badge').innerText = Number(json.total_cases || 0);
}

function debouncedLoadCrimes() {
  clearTimeout(crimesSearchTimer);
  crimesSearchTimer = setTimeout(loadCrimesFollowup, 220);
}

async function loadCrimesFollowup() {
  const params = new URLSearchParams({
    sheet: document.getElementById('cr-sheet').value || 'ALL',
    q: document.getElementById('cr-q').value || '',
    only_untracked: document.getElementById('cr-untracked').checked,
  });
  const res = await fetch(`/api/crimes-followup?${params.toString()}`);
  const json = await res.json();
  crimesGroupsCache = json.groups || [];
  for (const g of crimesGroupsCache) rememberCases(g.cases || []);

  document.getElementById('cr-total-count').innerText = Number(json.total_cases || 0).toLocaleString();
  document.getElementById('cr-tracked-count').innerText = Number(json.tracked_cases || 0).toLocaleString();
  if ((document.getElementById('cr-sheet').value || 'ALL') === 'ALL' && !document.getElementById('cr-q').value && !document.getElementById('cr-untracked').checked) {
    document.getElementById('nav-crimes-badge').innerText = Number(json.total_cases || 0);
  }

  const container = document.getElementById('crimes-container');
  if (!crimesGroupsCache.length) {
    container.innerHTML = '<div class="col-12"><div class="alert alert-success">ไม่พบสำนวนสถานะ (ตัด CRIMES) ตามเงื่อนไขที่เลือก</div></div>';
    return;
  }

  container.innerHTML = crimesGroupsCache.map((g, idx) => `
    <div class="col-12">
      <div class="surface-card overflow-hidden">
        <div class="px-3 py-2 bg-white border-bottom d-flex flex-wrap justify-content-between align-items-center gap-2">
          <div class="d-flex align-items-center gap-2 flex-wrap">
            <span class="fw-bold text-crimes fs-6"><i class="bi bi-person-badge me-1"></i>${escHtml(g.investigator)}</span>
            <span class="badge badge-crimes">${Number(g.total_crimes || 0)} คดี</span>
            <span class="badge bg-success-subtle text-success border border-success-subtle">จดติดตามแล้ว ${Number(g.tracked_count || 0)}</span>
            ${g.untracked_count ? `<span class="badge bg-warning-subtle text-dark border border-warning-subtle">ยังไม่ติดตาม ${Number(g.untracked_count)}</span>` : ''}
            <span class="small text-muted">ค้างนานสุด: ${escHtml(g.max_duration_text || '-')}</span>
          </div>
          <div class="alert-actions">
            <button type="button" class="btn btn-sm btn-outline-primary btn-nowrap js-copy-crimes" data-idx="${idx}">
              <i class="bi bi-clipboard me-1"></i>คัดลอกข้อความทวงส่งจริง (${Number(g.total_crimes || 0)} คดี)
            </button>
            <button type="button" class="btn btn-sm btn-primary btn-nowrap admin-only js-push-crimes" data-idx="${idx}">
              <i class="bi bi-send-fill me-1"></i>ส่งเข้าแชตทันที
            </button>
          </div>
        </div>
        <div class="cf-table-wrap">
          <table class="cf-table">
            <colgroup>
              <col style="width: 45px;" />
              <col style="width: 112px;" />
              <col style="width: 88px;" />
              <col style="width: auto;" />
              <col style="width: 108px;" />
              <col style="width: 112px;" />
              <col style="width: 300px;" />
            </colgroup>
            <thead>
              <tr>
                <th class="col-num">#</th>
                <th class="col-text col-sticky">เลขคดี</th>
                <th class="col-text">ชีท</th>
                <th class="col-text">ข้อหา</th>
                <th class="col-date">รับคำร้องทุกข์</th>
                <th class="col-num">ผ่านมา</th>
                <th class="col-text">แชตความคืบหน้า &amp; โน้ตติดตาม</th>
              </tr>
            </thead>
            <tbody>
              ${(g.cases || []).map((c, ci) => `
                <tr>
                  <td class="col-num text-muted">${ci + 1}</td>
                  <td class="col-text col-sticky">
                    <a href="javascript:void(0)" class="case-key-link js-open-chat"
                       data-sheet="${escHtml(c.sheet_id)}" data-case="${escHtml(c.case_key)}">
                      ${escHtml(c.case_key)}
                    </a>
                  </td>
                  <td class="col-text"><span class="badge bg-light text-dark border">${escHtml(c.sheet_id)}</span></td>
                  <td class="col-text col-wrap">${escHtml(c.charge)}</td>
                  <td class="col-date">${escHtml(c.received_date || '–')}</td>
                  <td class="col-num fw-semibold ${c.over_6_months ? 'text-danger' : (c.over_5_months ? 'text-amber' : '')}">${escHtml(c.duration_text || '–')}</td>
                  <td class="col-text col-wrap">${progressAndChatCellHtml(c)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `).join('');
}

async function copyCrimesMsg(idx) {
  const g = crimesGroupsCache[idx];
  if (!g) return;
  const ok = await copyText(g.message || '');
  if (ok) showToast(`คัดลอกข้อความติดตามส่งเล่มสำนวนจริงของ ${g.investigator} แล้ว`, 'success');
  else showToast('ไม่สามารถคัดลอกข้อความได้', 'error');
}

/* ==================== CASE DETAIL & PROGRESS CHAT DRAWER ==================== */
function setupComposerEvents() {
  const chipsWrap = document.getElementById('chat-stage-chips');
  if (chipsWrap) {
    chipsWrap.addEventListener('click', (e) => {
      const btn = e.target.closest('.stage-chip');
      if (!btn) return;
      const st = btn.dataset.stage || '';
      selectedChatStage = selectedChatStage === st ? '' : st;
      updateStageChipsUI();
    });
  }

  const msgInput = document.getElementById('chat-message-input');
  if (msgInput) {
    msgInput.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        submitCaseChat();
      }
    });
  }

  const senderInput = document.getElementById('chat-sender-name');
  const roleSelect = document.getElementById('chat-sender-role');
  if (senderInput) {
    senderInput.addEventListener('change', saveComposerPrefs);
  }
  if (roleSelect) {
    roleSelect.addEventListener('change', saveComposerPrefs);
  }
}

function setupKeyboardEvents() {
  document.addEventListener('keydown', (e) => {
    // Command-K / Ctrl+K or '/' focuses Quick Case Search
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey)) {
      const qs = document.getElementById('quick-search-input');
      if (qs) {
        e.preventDefault();
        qs.focus();
        qs.select();
        return;
      }
    }

    if (e.key === 'Escape') {
      const adminModal = document.getElementById('admin-login-modal');
      if (adminModal && !adminModal.classList.contains('d-none')) {
        closeAdminLoginModal();
        return;
      }
      const noteModal = document.getElementById('note-modal');
      if (noteModal && !noteModal.classList.contains('d-none')) {
        closeNoteModal();
        return;
      }
      const uploadModal = document.getElementById('upload-modal');
      if (uploadModal && !uploadModal.classList.contains('d-none')) {
        closeUploadModal();
        return;
      }
      const dqModal = document.getElementById('dq-modal');
      if (dqModal && !dqModal.classList.contains('d-none')) {
        closeDataQualityModal();
        return;
      }
      const notifModal = document.getElementById('notif-modal');
      if (notifModal && !notifModal.classList.contains('d-none')) {
        closeNotifModal();
        return;
      }
      const drawer = document.getElementById('case-drawer');
      if (drawer && drawer.classList.contains('open')) {
        closeCaseDrawer();
      }
    }
  });
}

function restoreComposerPrefs() {
  try {
    const savedName = localStorage.getItem(LS_SENDER_NAME) || '';
    const savedRole = localStorage.getItem(LS_SENDER_ROLE) || 'พนักงานสอบสวน';
    const nameEl = document.getElementById('chat-sender-name');
    const roleEl = document.getElementById('chat-sender-role');
    if (nameEl && savedName) nameEl.value = savedName;
    if (roleEl && savedRole) roleEl.value = savedRole;
  } catch (_) {}
}

function saveComposerPrefs() {
  try {
    const nameEl = document.getElementById('chat-sender-name');
    const roleEl = document.getElementById('chat-sender-role');
    if (nameEl && nameEl.value.trim()) localStorage.setItem(LS_SENDER_NAME, nameEl.value.trim());
    if (roleEl && roleEl.value) localStorage.setItem(LS_SENDER_ROLE, roleEl.value);
  } catch (_) {}
}

function updateStageChipsUI() {
  document.querySelectorAll('#chat-stage-chips .stage-chip').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.stage === selectedChatStage);
  });
}

async function openCaseDrawer(sheetId, caseKey, caseObj = null) {
  let target = caseObj || findCachedCase(sheetId, caseKey);

  if (!target && caseKey) {
    try {
      const res = await fetch(`/api/case-lookup?q=${encodeURIComponent(caseKey)}&limit=15`);
      const json = await res.json();
      const matches = json.matches || [];
      rememberCases(matches);
      target = matches.find(m =>
        m.case_key === caseKey && (!sheetId || m.sheet_id === sheetId)
      ) || matches.find(m => m.case_key === caseKey) || matches[0] || null;
    } catch (err) {
      console.error('openCaseDrawer lookup error:', err);
    }
  }

  if (!target) {
    target = {
      sheet_id: sheetId || 'รวม 69',
      case_key: caseKey || '-',
      investigator: '-',
      charge: '-',
      status: '',
      received_date: '-',
      due_419_date: '-',
      duration_text: '-',
    };
  }

  rememberCase(target);
  activeDrawerCase = target;

  // Prefill sender name from portal selection if empty
  const senderEl = document.getElementById('chat-sender-name');
  if (senderEl && !senderEl.value.trim()) {
    const portalInv = document.getElementById('portal-inv-select')?.value || '';
    if (portalInv) senderEl.value = portalInv;
  }

  renderDrawerHeaderAndSummary(target);

  document.getElementById('case-drawer-backdrop').classList.add('open');
  const drawer = document.getElementById('case-drawer');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');

  await refreshActiveCaseChat();
}

function closeCaseDrawer() {
  document.getElementById('case-drawer-backdrop').classList.remove('open');
  const drawer = document.getElementById('case-drawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  activeDrawerCase = null;
}

function renderDrawerHeaderAndSummary(c) {
  document.getElementById('drawer-case-key').innerText = `คดี ${c.case_key || '-'}`;
  document.getElementById('dr-sheet-badge').innerText = c.sheet_id || '-';
  document.getElementById('dr-status-badge').innerHTML = c.status ? statusBadge(c.status) : '';
  document.getElementById('dr-subtitle').innerText =
    `พงส. ผู้รับผิดชอบ: ${c.investigator || '-'}`;

  let due419Extra = due419BadgeHtml(c);
  if (!due419Extra && c.is_pending && typeof c.days_to_419 === 'number') {
    due419Extra = `<span class="badge bg-light text-dark border ms-1">เหลือ ${c.days_to_419} วัน</span>`;
  }

  const sendNoText = c.send_no ? escHtml(c.send_no) : '<span class="text-danger fst-italic">(ว่าง)</span>';
  const followupLine = (c.followup_status || c.followup_note)
    ? `<div class="summary-grid-full pt-1 border-top">
         <span class="summary-field-label">โน้ตติดตาม (ธุรการ)</span>
         <span class="summary-field-val">
           ${c.followup_status ? `<span class="badge bg-info text-dark me-1">${escHtml(c.followup_status)}</span>` : ''}
           ${escHtml(c.followup_note || '')}
         </span>
       </div>`
    : '';

  document.getElementById('drawer-summary-grid').innerHTML = `
    <div>
      <span class="summary-field-label">เลขคดี / ชีท</span>
      <span class="summary-field-val text-primary">${escHtml(c.case_key || '-')} (${escHtml(c.sheet_id || '-')})</span>
    </div>
    <div>
      <span class="summary-field-label">พงส. ผู้รับผิดชอบ</span>
      <span class="summary-field-val">${escHtml(c.investigator || '-')}</span>
    </div>
    <div class="summary-grid-full">
      <span class="summary-field-label">ข้อหา</span>
      <span class="summary-field-val">${escHtml(c.charge || '-')}</span>
    </div>
    <div>
      <span class="summary-field-label">รับคำร้องทุกข์</span>
      <span class="summary-field-val">${escHtml(c.received_date || '-')}</span>
    </div>
    <div>
      <span class="summary-field-label">ผ่านมา (สูตร 360 วัน)</span>
      <span class="summary-field-val ${c.over_6_months ? 'text-danger' : (c.over_5_months ? 'text-warning-emphasis' : '')}">${escHtml(c.duration_text || '-')}</span>
    </div>
    <div class="summary-grid-full">
      <span class="summary-field-label">ครบกำหนด 419/56</span>
      <span class="summary-field-val">${escHtml(c.due_419_date || '-')} ${due419Extra}</span>
    </div>
    <div>
      <span class="summary-field-label">เลขหนังสือส่งสำนวน</span>
      <span class="summary-field-val">${sendNoText}</span>
    </div>
    <div>
      <span class="summary-field-label">สถานะ</span>
      <span class="summary-field-val">${c.status ? statusBadge(c.status) : '-'}</span>
    </div>
    ${followupLine}
  `;
}

async function copyActiveCaseLink() {
  if (!activeDrawerCase) return;
  const url = `${window.location.origin}${window.location.pathname}?case=${encodeURIComponent(activeDrawerCase.case_key)}&sheet=${encodeURIComponent(activeDrawerCase.sheet_id)}`;
  const ok = await copyText(url);
  if (ok) showToast(`คัดลอกลิงก์อัปเดตคดี ${activeDrawerCase.case_key} แล้ว ส่งให้ พงส. ทาง LINE ได้ทันที`, 'success');
  else showToast('ไม่สามารถคัดลอกลิงก์ได้', 'error');
}

function openNoteFromDrawer() {
  if (!activeDrawerCase) return;
  openNoteModalByRef(activeDrawerCase.sheet_id, activeDrawerCase.case_key);
}

async function refreshActiveCaseChat() {
  if (!activeDrawerCase) return;
  const listEl = document.getElementById('drawer-chat-list');
  const countEl = document.getElementById('dr-chat-count');
  listEl.innerHTML = '<div class="text-center text-muted py-4 small">กำลังโหลดข้อความ...</div>';

  try {
    const params = new URLSearchParams({
      sheet_id: activeDrawerCase.sheet_id,
      case_key: activeDrawerCase.case_key,
    });
    const res = await fetch(`/api/case-chat?${params.toString()}`);
    const json = await res.json();
    activeDrawerMessages = json.messages || [];
    countEl.innerText = Number(json.total ?? activeDrawerMessages.length);
    renderDrawerChatMessages();
  } catch (err) {
    console.error('refreshActiveCaseChat error:', err);
    listEl.innerHTML = '<div class="text-center text-danger py-4 small">ไม่สามารถโหลดข้อความได้ กรุณาลองใหม่</div>';
  }
}

function renderDrawerChatMessages() {
  const listEl = document.getElementById('drawer-chat-list');
  if (!activeDrawerMessages.length) {
    listEl.innerHTML = `
      <div class="text-center text-muted py-5">
        <i class="bi bi-chat-square-dots fs-1 opacity-50 d-block mb-2"></i>
        <div class="fw-semibold text-dark">ยังไม่มีบันทึกความคืบหน้าสำหรับคดีนี้</div>
        <div class="small">พงส. หรือธุรการสามารถเลือกขั้นความคืบหน้าและพิมพ์อัปเดตด้านล่างได้ทันที</div>
      </div>`;
    return;
  }

  listEl.innerHTML = activeDrawerMessages.map(m => `
    <div class="chat-bubble ${roleBubbleClass(m.sender_role)}">
      <div class="d-flex justify-content-between align-items-start gap-2">
        <div class="d-flex align-items-center flex-wrap gap-1">
          <strong class="text-dark" style="font-size:13px;">${escHtml(m.sender_name)}</strong>
          ${roleBadgeHtml(m.sender_role)}
          ${m.stage ? stagePillHtml(m.stage) : ''}
        </div>
        <div class="d-flex align-items-center gap-2 flex-shrink-0">
          <span class="text-muted" style="font-size:11px;">${escHtml(m.created_at || '')}</span>
          <button type="button" class="btn btn-link btn-sm text-danger p-0 admin-only js-delete-chat"
            data-msg-id="${Number(m.id)}" title="ลบข้อความนี้">
            <i class="bi bi-trash"></i>
          </button>
        </div>
      </div>
      <div class="chat-body-text">${escHtml(m.message)}</div>
    </div>
  `).join('');

  listEl.scrollTop = listEl.scrollHeight;
}

async function submitCaseChat() {
  if (!activeDrawerCase) return;
  const senderName = (document.getElementById('chat-sender-name').value || '').trim();
  const senderRole = document.getElementById('chat-sender-role').value || 'พนักงานสอบสวน';
  const message = (document.getElementById('chat-message-input').value || '').trim();

  if (!senderName) {
    showToast('กรุณาระบุชื่อผู้ส่ง / พงส.', 'error');
    document.getElementById('chat-sender-name').focus();
    return;
  }
  if (!message) {
    showToast('กรุณาพิมพ์ข้อความความคืบหน้าก่อนส่ง', 'error');
    document.getElementById('chat-message-input').focus();
    return;
  }

  saveComposerPrefs();
  const sendBtn = document.getElementById('chat-send-btn');
  sendBtn.disabled = true;

  try {
    const res = await fetch('/api/case-chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sheet_id: activeDrawerCase.sheet_id,
        case_key: activeDrawerCase.case_key,
        sender_name: senderName,
        sender_role: senderRole,
        stage: selectedChatStage,
        message: message,
      }),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || 'ไม่สามารถส่งข้อความได้');
    }

    document.getElementById('chat-message-input').value = '';
    selectedChatStage = '';
    updateStageChipsUI();

    showToast('บันทึกความคืบหน้าเรียบร้อยแล้ว', 'success');
    await refreshActiveCaseChat();
    await refreshVisibleViewsAfterChatChange();
  } catch (err) {
    showToast(err.message || 'เกิดข้อผิดพลาดในการส่งข้อความ', 'error');
  } finally {
    sendBtn.disabled = false;
  }
}

async function deleteCaseChatMessage(msgId) {
  if (!confirm('ยืนยันลบข้อความความคืบหน้านี้หรือไม่?')) return;
  try {
    const res = await fetch(`/api/case-chat/${encodeURIComponent(msgId)}`, {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    if (handleAdminUnauthorized(res)) return;
    if (!res.ok) throw new Error('ลบข้อความไม่สำเร็จ');
    showToast('ลบข้อความแล้ว', 'success');
    await refreshActiveCaseChat();
    await refreshVisibleViewsAfterChatChange();
  } catch (err) {
    showToast(err.message || 'ไม่สามารถลบข้อความได้', 'error');
  }
}

async function refreshVisibleViewsAfterChatChange() {
  // Always refresh dashboard activity if loaded, plus whichever view is currently active
  const tasks = [];
  if (currentView === 'dashboard') {
    tasks.push(loadDashboard());
  } else {
    tasks.push(loadDashboardActivity());
  }
  if (currentView === 'portal') tasks.push(loadPortalCases());
  if (currentView === 'excel') tasks.push(loadExcelCases());
  if (currentView === 'crimes') tasks.push(loadCrimesFollowup());
  await Promise.all(tasks);
}

/* ==================== FOLLOW-UP NOTE MODAL ==================== */
function openNoteModalByRef(sheetId, caseKey) {
  const target = findCachedCase(sheetId, caseKey);
  if (!target) return;
  activeNoteTarget = target;
  document.getElementById('nm-case-key').innerText = target.case_key;
  document.getElementById('nm-sheet').innerText = target.sheet_id;
  document.getElementById('nm-inv').innerText = target.investigator || '-';
  document.getElementById('nm-charge').innerText = target.charge || '-';
  document.getElementById('nm-status').value = target.followup_status || '';
  document.getElementById('nm-note').value = target.followup_note || '';
  document.getElementById('note-modal').classList.remove('d-none');
}

function closeNoteModal() {
  document.getElementById('note-modal').classList.add('d-none');
  activeNoteTarget = null;
}

async function clearNoteInModal() {
  document.getElementById('nm-status').value = '';
  document.getElementById('nm-note').value = '';
  await saveNoteFromModal();
}

async function saveNoteFromModal() {
  if (!activeNoteTarget) return;
  const btn = document.getElementById('nm-save-btn');
  btn.disabled = true;
  try {
    const newStatus = document.getElementById('nm-status').value;
    const newNote = document.getElementById('nm-note').value;
    const res = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sheet_id: activeNoteTarget.sheet_id,
        case_key: activeNoteTarget.case_key,
        followup_status: newStatus,
        note: newNote,
      }),
    });
    if (!res.ok) throw new Error('save failed');

    // Update cached case and drawer summary if open for same case
    activeNoteTarget.followup_status = newStatus.trim();
    activeNoteTarget.followup_note = newNote.trim();
    rememberCase(activeNoteTarget);
    if (
      activeDrawerCase &&
      activeDrawerCase.sheet_id === activeNoteTarget.sheet_id &&
      activeDrawerCase.case_key === activeNoteTarget.case_key
    ) {
      activeDrawerCase.followup_status = activeNoteTarget.followup_status;
      activeDrawerCase.followup_note = activeNoteTarget.followup_note;
      renderDrawerHeaderAndSummary(activeDrawerCase);
    }

    closeNoteModal();
    showToast('บันทึกโน้ตติดตามเรียบร้อยแล้ว', 'success');
    if (currentView === 'crimes') await loadCrimesFollowup();
    else if (currentView === 'excel') await loadExcelCases();
    else if (currentView === 'portal') await loadPortalCases();
  } catch (_) {
    showToast('ไม่สามารถบันทึกโน้ตได้ กรุณาลองใหม่อีกครั้ง', 'error');
  } finally {
    btn.disabled = false;
  }
}

/* ==================== SYNC ==================== */
async function syncNow() {
  const btn = document.getElementById('btn-sync');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>กำลังซิงก์...';
  try {
    const res = await fetch('/api/sync', {
      method: 'POST',
      headers: adminHeaders(),
    });
    if (handleAdminUnauthorized(res)) return;
    if (!res.ok) throw new Error('sync failed');
    const json = await res.json();
    await loadSheetsMeta();
    await Promise.all([loadAllInvestigators(), loadInvestigatorRoster(), loadDashboard(), loadAlertsCount(), loadCrimesCount(), pollDataVersion(true)]);
    if (currentView === 'excel') await selectExcelSheet(currentExcelSheet);
    if (currentView === 'portal') await loadPortalCases();
    if (currentView === 'alerts') await loadAlerts();
    if (currentView === 'crimes') await loadCrimesFollowup();
    if (currentView === 'monthly') await loadMonthlyReport(true);
    showToast(`อัปเดตข้อมูลสำเร็จ (${json.synced_at || '-'}) รวม ${Number(json.total_cases || 0).toLocaleString()} คดี`, 'success');
  } catch (_) {
    showToast('เกิดข้อผิดพลาดในการซิงก์ข้อมูลจาก Google Drive', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i class="bi bi-arrow-repeat me-1"></i>ซิงก์ข้อมูลล่าสุด';
  }
}

/* ==================== THEME SWITCHER (LIGHT / DARK) ==================== */
function setTheme(mode, rerenderCharts = true) {
  const isDark = mode === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  try { localStorage.setItem(LS_UI_THEME, isDark ? 'dark' : 'light'); } catch (_) {}

  const iconEl = document.getElementById('theme-toggle-icon');
  const labelEl = document.getElementById('theme-toggle-label');
  if (iconEl) {
    iconEl.className = isDark ? 'bi bi-sun-fill' : 'bi bi-moon-stars-fill';
  }
  if (labelEl) {
    labelEl.innerText = isDark ? 'โหมดสว่าง' : 'โหมดมืด';
  }

  if (rerenderCharts && dashData) {
    renderCharts(dashData.summary || {}, dashData.age_breakdown || {});
  }
}

function toggleTheme() {
  const isDark = document.documentElement.classList.contains('dark');
  setTheme(isDark ? 'light' : 'dark', true);
}

function restoreThemePref() {
  let saved = 'light';
  try {
    saved = localStorage.getItem(LS_UI_THEME) || 'light';
  } catch (_) {}
  setTheme(saved, false);
}

/* ==================== SENIOR-FRIENDLY FONT SIZE SWITCHER ==================== */
function setFontScale(scale) {
  const clean = (scale === 'lg' || scale === 'xl') ? scale : 'md';
  const root = document.documentElement;
  root.classList.toggle('font-lg', clean === 'lg');
  root.classList.toggle('font-xl', clean === 'xl');
  try { localStorage.setItem(LS_FONT_SCALE, clean); } catch (_) {}
  document.querySelectorAll('#font-size-switcher .btn-font-scale').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.fscale === clean);
  });
}

function restoreFontScalePref() {
  let saved = 'md';
  try {
    saved = localStorage.getItem(LS_FONT_SCALE) || 'md';
  } catch (_) {}
  setFontScale(saved);
}

/* ==================== AUTO-REFRESH (15s) & DATA VERSION ==================== */
function restoreAutoRefreshPref() {
  try {
    const saved = localStorage.getItem(LS_AUTO_REFRESH);
    autoRefreshEnabled = saved === null ? true : saved === '1';
  } catch (_) {
    autoRefreshEnabled = true;
  }
  updateAutoRefreshUI();
  restartAutoRefreshTimer();
}

function updateAutoRefreshUI() {
  const btn = document.getElementById('btn-auto-refresh');
  const lbl = document.getElementById('ar-label');
  if (!btn || !lbl) return;
  btn.classList.toggle('is-off', !autoRefreshEnabled);
  lbl.innerText = autoRefreshEnabled ? 'Auto-Refresh (15 วิ): เปิด' : 'Auto-Refresh (15 วิ): ปิด';
}

function restartAutoRefreshTimer() {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
  if (autoRefreshEnabled) {
    autoRefreshTimer = setInterval(() => {
      if (!document.hidden) pollDataVersion(false);
    }, 15000);
  }
}

function toggleAutoRefresh() {
  autoRefreshEnabled = !autoRefreshEnabled;
  try { localStorage.setItem(LS_AUTO_REFRESH, autoRefreshEnabled ? '1' : '0'); } catch (_) {}
  updateAutoRefreshUI();
  restartAutoRefreshTimer();
  showToast(
    autoRefreshEnabled ? 'เปิด Auto-Refresh แล้ว (ตรวจอัปเดตทุก 15 วินาที)' : 'ปิด Auto-Refresh ชั่วคราว',
    'info'
  );
  if (autoRefreshEnabled) pollDataVersion(false);
}

function updateSourceAndDqBadges(ver) {
  const dqBadge = document.getElementById('dq-badge-count');
  if (dqBadge && typeof ver.data_quality_issues === 'number') {
    dqBadge.innerText = Number(ver.data_quality_issues);
    dqBadge.classList.toggle('d-none', ver.data_quality_issues <= 0);
  }

  const sourceBadge = document.getElementById('source-badge');
  if (sourceBadge && ver.source_file) {
    sourceBadge.classList.toggle('source-uploaded', Boolean(ver.using_uploaded));
    sourceBadge.innerHTML = ver.using_uploaded
      ? `<i class="bi bi-cloud-upload-fill text-warning me-1"></i>อัปโหลด: ${escHtml(ver.source_file)}`
      : `<i class="bi bi-file-earmark-excel text-warning me-1"></i>ต้นฉบับ: ${escHtml(ver.source_file)} (อ่านอย่างเดียว)`;
  }

  const overrideBanner = document.getElementById('upload-override-banner');
  if (overrideBanner) {
    overrideBanner.classList.toggle('d-none', !ver.using_uploaded);
  }
}

async function refreshAllActiveDataSilent() {
  await loadSheetsMeta();
  const tasks = [loadAllInvestigators(), loadInvestigatorRoster(), loadAlertsCount(), loadCrimesCount()];
  if (currentView === 'dashboard') tasks.push(loadDashboard());
  else if (currentView === 'portal') tasks.push(loadPortalCases());
  else if (currentView === 'excel') tasks.push(selectExcelSheet(currentExcelSheet));
  else if (currentView === 'monthly') tasks.push(loadMonthlyReport(true));
  else if (currentView === 'alerts') tasks.push(loadAlerts());
  else if (currentView === 'crimes') tasks.push(loadCrimesFollowup());
  if (activeDrawerCase) tasks.push(refreshActiveCaseChat());
  await Promise.all(tasks);
}

async function pollDataVersion(isInitial = false) {
  try {
    const res = await fetch('/api/data-version');
    if (!res.ok) return;
    const ver = await res.json();
    updateSourceAndDqBadges(ver);

    const changed =
      !isInitial &&
      lastDataVersion.mtime !== null &&
      (ver.mtime !== lastDataVersion.mtime ||
        ver.recent_updates_count !== lastDataVersion.recent_updates_count);

    lastDataVersion = {
      mtime: ver.mtime,
      recent_updates_count: ver.recent_updates_count,
      using_uploaded: Boolean(ver.using_uploaded),
    };

    if (changed) {
      await refreshAllActiveDataSilent();
      showToast('พบข้อมูลอัปเดตใหม่ รีเฟรชแล้ว', 'success');
    }
  } catch (err) {
    console.error('pollDataVersion error:', err);
  }
}

/* ==================== EXCEL UPLOAD MODAL ==================== */
function openUploadModal() {
  const modal = document.getElementById('upload-modal');
  const statusBox = document.getElementById('upload-status-box');
  if (statusBox) {
    statusBox.classList.add('d-none');
    statusBox.innerHTML = '';
  }
  const overrideBanner = document.getElementById('upload-override-banner');
  if (overrideBanner) {
    overrideBanner.classList.toggle('d-none', !lastDataVersion.using_uploaded);
  }
  if (modal) modal.classList.remove('d-none');
}

function closeUploadModal() {
  const modal = document.getElementById('upload-modal');
  if (modal) modal.classList.add('d-none');
}

function setupUploadEvents() {
  const zone = document.getElementById('upload-dropzone');
  const fileInput = document.getElementById('upload-file-input');
  if (!zone || !fileInput) return;

  zone.addEventListener('click', (e) => {
    if (e.target.tagName !== 'BUTTON' && !e.target.closest('button')) {
      fileInput.click();
    }
  });

  ['dragenter', 'dragover'].forEach(evt => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach(evt => {
    zone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      zone.classList.remove('dragover');
    });
  });

  zone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadExcelFile(file);
  });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) uploadExcelFile(file);
    fileInput.value = '';
  });
}

async function uploadExcelFile(file) {
  const statusBox = document.getElementById('upload-status-box');
  if (!file) return;

  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    statusBox.classList.remove('d-none');
    statusBox.innerHTML = '<div class="alert alert-danger small mb-0"><i class="bi bi-x-circle-fill me-1"></i>กรุณาเลือกไฟล์นามสกุล <strong>.xlsx</strong> เท่านั้น</div>';
    return;
  }
  if (file.size > 50 * 1024 * 1024) {
    statusBox.classList.remove('d-none');
    statusBox.innerHTML = '<div class="alert alert-danger small mb-0"><i class="bi bi-x-circle-fill me-1"></i>ไฟล์มีขนาดเกิน 50 MB</div>';
    return;
  }

  statusBox.classList.remove('d-none');
  statusBox.innerHTML = `
    <div class="alert alert-info small mb-0 d-flex align-items-center gap-2">
      <span class="spinner-border spinner-border-sm"></span>
      <span>กำลังอัปโหลดและตรวจสอบไฟล์ <strong>${escHtml(file.name)}</strong> (${(file.size / (1024 * 1024)).toFixed(2)} MB)...</span>
    </div>`;

  try {
    const res = await fetch('/api/upload-excel', {
      method: 'POST',
      headers: adminHeaders({
        'Content-Type': 'application/octet-stream',
        'X-Filename': encodeURIComponent(file.name),
      }),
      body: file,
    });
    if (handleAdminUnauthorized(res)) return;
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.detail || 'ไฟล์ Excel ไม่ถูกต้องหรือไม่สามารถอ่านได้');
    }

    statusBox.innerHTML = `
      <div class="alert alert-success small mb-0">
        <div class="fw-bold mb-1"><i class="bi bi-check-circle-fill me-1"></i>อัปโหลดไฟล์สำเร็จ!</div>
        <div>ไฟล์: <strong>${escHtml(json.filename || file.name)}</strong> (${escHtml(json.uploaded_at || '')})</div>
        <div>พบทั้งหมด <strong>${Number(json.sheets_count || 0)}</strong> ชีท | รวม <strong>${Number(json.total_cases || 0).toLocaleString()}</strong> คดี</div>
        <div class="text-muted mt-1">หากต้องการกลับไปใช้ไฟล์จาก Google Drive ให้กดปุ่ม "ซิงก์ข้อมูลล่าสุด" บนแถบด้านบน</div>
      </div>`;

    await refreshAllActiveDataSilent();
    await pollDataVersion(true);
    showToast(`อัปโหลดไฟล์ ${json.filename || file.name} สำเร็จ (${Number(json.total_cases || 0).toLocaleString()} คดี)`, 'success');
  } catch (err) {
    statusBox.innerHTML = `
      <div class="alert alert-danger small mb-0">
        <i class="bi bi-exclamation-triangle-fill me-1"></i>${escHtml(err.message || 'อัปโหลดไม่สำเร็จ')}
      </div>`;
    showToast(err.message || 'อัปโหลดไฟล์ไม่สำเร็จ', 'error');
  }
}

/* ==================== DATA QUALITY SCANNER MODAL ==================== */
const DQ_CATEGORY_META = [
  { key: 'ALL', label: 'ทั้งหมด' },
  { key: 'duplicate_case_key', label: 'เลขคดีซ้ำ' },
  { key: 'missing_received_date', label: 'ขาดวันรับคำร้องทุกข์' },
  { key: 'investigator_mismatch', label: 'ชื่อ พงส. ไม่ตรงมาตรฐาน' },
  { key: 'sent_date_without_send_no', label: 'มีวันส่งแต่ว่างเลขส่ง' },
  { key: 'missing_due_419', label: 'ไม่มีกำหนด 419/56' },
];

function openDataQualityModal() {
  dqCategoryFilter = 'ALL';
  const modal = document.getElementById('dq-modal');
  if (modal) modal.classList.remove('d-none');
  loadDataQuality();
}

function closeDataQualityModal() {
  const modal = document.getElementById('dq-modal');
  if (modal) modal.classList.add('d-none');
}

async function loadDataQuality() {
  const summaryEl = document.getElementById('dq-summary-text');
  const tbody = document.getElementById('dq-tbody');
  if (summaryEl) summaryEl.innerText = 'กำลังสแกนคุณภาพข้อมูลชีทปี 69 ขึ้นไป...';
  if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="text-center py-4 text-muted">กำลังตรวจสอบ...</td></tr>';

  try {
    const res = await fetch(`/api/data-quality?sheet=ALL&min_year_be=${PORTAL_ALERTS_MIN_YEAR_BE}`, {
      headers: adminHeaders(),
    });
    if (handleAdminUnauthorized(res)) return;
    if (!res.ok) throw new Error('load failed');
    const json = await res.json();
    dqData = json;

    const total = Number(json.total_issues || 0);
    if (summaryEl) {
      summaryEl.innerText = total > 0
        ? `พบจุดที่ควรตรวจสอบทั้งหมด ${total.toLocaleString()} รายการ (ชีทปี 69 ขึ้นไป)`
        : 'ยอดเยี่ยม! ไม่พบข้อผิดพลาดด้านคุณภาพข้อมูลในชีทปี 69 ขึ้นไป';
    }
    const dqBadge = document.getElementById('dq-badge-count');
    if (dqBadge) {
      dqBadge.innerText = total;
      dqBadge.classList.toggle('d-none', total <= 0);
    }

    renderDataQualityPills();
    renderDataQualityTable();
  } catch (err) {
    console.error('loadDataQuality error:', err);
    if (summaryEl) summaryEl.innerText = 'ไม่สามารถตรวจสอบข้อมูลได้';
    if (tbody) tbody.innerHTML = '<tr><td colspan="8" class="text-center py-4 text-danger">เกิดข้อผิดพลาดในการโหลดผลตรวจข้อมูล</td></tr>';
  }
}

function renderDataQualityPills() {
  const wrap = document.getElementById('dq-filter-pills');
  if (!wrap || !dqData) return;
  const counts = dqData.counts || {};
  const total = Number(dqData.total_issues || 0);

  wrap.innerHTML = DQ_CATEGORY_META.map(cat => {
    const cnt = cat.key === 'ALL' ? total : Number(counts[cat.key] || 0);
    const activeCls = dqCategoryFilter === cat.key ? 'active' : '';
    return `
      <button type="button" class="dq-filter-pill ${activeCls} js-dq-cat" data-dq-cat="${escHtml(cat.key)}">
        ${escHtml(cat.label)}
        <span class="badge ${dqCategoryFilter === cat.key ? 'bg-light text-dark' : 'bg-secondary-subtle text-dark'} rounded-pill ms-1">${cnt}</span>
      </button>
    `;
  }).join('');
}

function dqSeverityBadge(sev) {
  if (sev === 'high') return '<span class="badge dq-sev-high">สูง</span>';
  if (sev === 'medium') return '<span class="badge dq-sev-medium">ปานกลาง</span>';
  return '<span class="badge dq-sev-low">ทั่วไป</span>';
}

function renderDataQualityTable() {
  const tbody = document.getElementById('dq-tbody');
  if (!tbody || !dqData) return;
  const issues = (dqData.issues || []).filter(it =>
    dqCategoryFilter === 'ALL' || it.category === dqCategoryFilter
  );

  if (issues.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="text-center py-4 text-success fw-semibold"><i class="bi bi-check-circle-fill me-1"></i>ไม่พบรายการปัญหาในหมวดที่เลือก</td></tr>';
    return;
  }

  tbody.innerHTML = issues.map(it => `
    <tr>
      <td class="col-text">${dqSeverityBadge(it.severity)}</td>
      <td class="col-text small fw-semibold">${escHtml(it.category_label || it.category)}</td>
      <td class="col-text"><span class="badge bg-light text-dark border">${escHtml(it.sheet_id || '–')}</span></td>
      <td class="col-num fw-semibold text-muted">${it.row_num ? Number(it.row_num) : '–'}</td>
      <td class="col-text fw-bold" style="color: var(--cf-forest-dark);">${escHtml(it.case_key || '–')}</td>
      <td class="col-text small">${escHtml(it.investigator || '–')}</td>
      <td class="col-text col-wrap small text-dark">${escHtml(it.detail || '–')}</td>
      <td class="col-num">
        ${it.case_key ? `
          <button type="button" class="btn btn-outline-secondary btn-sm py-0 px-2 js-dq-open-chat"
            data-sheet="${escHtml(it.sheet_id || '')}" data-case="${escHtml(it.case_key || '')}">
            <i class="bi bi-chat-dots me-1"></i>แชต
          </button>` : '<span class="num-zero">–</span>'}
      </td>
    </tr>
  `).join('');
}

/* ==================== NOTIFICATION SETTINGS MODAL ==================== */
function openNotifModal(initialTab = 'channels') {
  const modal = document.getElementById('notif-modal');
  const testRes = document.getElementById('notif-test-result');
  if (testRes) {
    testRes.classList.add('d-none');
    testRes.innerHTML = '';
  }
  switchNotifTab(initialTab);
  if (modal) modal.classList.remove('d-none');
  loadNotifConfig();
  loadNotifContacts();
}

function closeNotifModal() {
  const modal = document.getElementById('notif-modal');
  if (modal) modal.classList.add('d-none');
}

function switchNotifTab(tab) {
  document.querySelectorAll('#notif-subtabs .modal-subtab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.ntab === tab);
  });
  document.getElementById('notif-tab-channels').classList.toggle('d-none', tab !== 'channels');
  document.getElementById('notif-tab-contacts').classList.toggle('d-none', tab !== 'contacts');
}

async function loadNotifConfig() {
  try {
    const res = await fetch('/api/notifications/config', { headers: adminHeaders() });
    if (handleAdminUnauthorized(res)) return;
    if (!res.ok) throw new Error('load failed');
    const cfg = await res.json();

    document.getElementById('nc-tg-enabled').checked = Boolean(cfg.telegram_enabled);
    document.getElementById('nc-tg-group').value = cfg.telegram_group_chat_id || '';
    document.getElementById('nc-tg-token').value = '';
    document.getElementById('nc-tg-clear').checked = false;
    const tgBadge = document.getElementById('nc-tg-token-badge');
    if (tgBadge) {
      if (cfg.telegram_bot_token_set) {
        tgBadge.className = 'badge bg-success-subtle text-success border border-success-subtle ms-1';
        tgBadge.innerText = `ตั้งค่าแล้ว (${cfg.telegram_bot_token_masked || '***'})`;
      } else {
        tgBadge.className = 'badge bg-light text-muted border ms-1';
        tgBadge.innerText = 'ยังไม่ตั้งค่า';
      }
    }

    document.getElementById('nc-line-enabled').checked = Boolean(cfg.line_enabled);
    document.getElementById('nc-line-group').value = cfg.line_group_id || '';
    document.getElementById('nc-line-token').value = '';
    document.getElementById('nc-line-clear').checked = false;
    const lineBadge = document.getElementById('nc-line-token-badge');
    if (lineBadge) {
      if (cfg.line_channel_access_token_set) {
        lineBadge.className = 'badge bg-success-subtle text-success border border-success-subtle ms-1';
        lineBadge.innerText = `ตั้งค่าแล้ว (${cfg.line_channel_access_token_masked || '***'})`;
      } else {
        lineBadge.className = 'badge bg-light text-muted border ms-1';
        lineBadge.innerText = 'ยังไม่ตั้งค่า';
      }
    }

    document.getElementById('nc-notify-chat').checked = cfg.notify_on_chat !== false;
    document.getElementById('nc-digest-enabled').checked = Boolean(cfg.digest_enabled);
    document.getElementById('nc-digest-time').value = cfg.digest_time || '08:30';
    document.getElementById('nc-digest-weekdays').checked = cfg.digest_weekdays_only !== false;

    const lastDigestEl = document.getElementById('nc-last-digest-info');
    if (lastDigestEl) {
      lastDigestEl.innerText = cfg.last_digest_date
        ? `ส่งสรุปตอนเช้าล่าสุดเมื่อวันที่: ${cfg.last_digest_date}`
        : 'ยังไม่เคยส่งสรุปตอนเช้าอัตโนมัติ';
    }

    renderNotifStorageBanner(cfg.storage, cfg.env_overrides);
  } catch (err) {
    console.error('loadNotifConfig error:', err);
    showToast('ไม่สามารถโหลดการตั้งค่าแจ้งเตือนได้', 'error');
  }
}

function renderNotifStorageBanner(storage, envOverrides) {
  const banner = document.getElementById('notif-storage-banner');
  if (!banner) return;
  if (!storage && (!Array.isArray(envOverrides) || envOverrides.length === 0)) {
    banner.classList.add('d-none');
    return;
  }

  const info = storage || {};
  const isCloud = Boolean(info.persistent_cloud || info.mode === 'postgresql');
  const label = info.label || (isCloud ? 'Cloud PostgreSQL (ถาวร)' : 'SQLite ในเครื่อง (local)');
  const fallbackErr = info.fallback_error ? String(info.fallback_error) : '';
  const envList = Array.isArray(envOverrides) ? envOverrides.filter(Boolean) : [];

  banner.className = `alert ${isCloud ? 'alert-success' : 'alert-warning'} py-2 px-3 small mb-3`;

  const mainLine = isCloud
    ? `<div><i class="bi bi-cloud-check-fill me-1"></i><strong>ฐานข้อมูล: ${escHtml(label)}</strong> — แชตคดี, โน้ตติดตาม, การตั้งค่าแจ้งเตือน และ Chat ID พงส. ถูกบันทึกถาวรบน Cloud</div>`
    : `<div><i class="bi bi-hdd-fill me-1"></i><strong>ฐานข้อมูล: ${escHtml(label)}</strong> — ข้อมูลเก็บในเครื่อง (หากรันบน Render Free แนะนำตั้งค่า Environment Variable <code>DATABASE_URL</code> เพื่อบันทึกถาวรไม่หายเมื่อรีสตาร์ต)</div>`;

  const fallbackLine = fallbackErr
    ? `<div class="text-danger mt-1"><i class="bi bi-exclamation-triangle-fill me-1"></i>เชื่อมต่อ PostgreSQL ไม่สำเร็จ (สลับมาใช้ SQLite ชั่วคราว): ${escHtml(fallbackErr)}</div>`
    : '';

  const envLine = envList.length > 0
    ? `<div class="mt-1"><i class="bi bi-sliders me-1"></i><strong>ค่าที่โหลดจาก Environment Variables:</strong> ${envList.map(k => `<span class="badge bg-dark bg-opacity-75 me-1">${escHtml(k)}</span>`).join('')}</div>`
    : '';

  banner.innerHTML = mainLine + fallbackLine + envLine;
}

async function saveNotifConfig(silent = false) {
  const btn = document.getElementById('btn-save-notif-config');
  if (btn) btn.disabled = true;

  const payload = {
    telegram_enabled: document.getElementById('nc-tg-enabled').checked,
    telegram_bot_token: document.getElementById('nc-tg-token').value.trim(),
    clear_telegram_token: document.getElementById('nc-tg-clear').checked,
    telegram_group_chat_id: document.getElementById('nc-tg-group').value.trim(),
    line_enabled: document.getElementById('nc-line-enabled').checked,
    line_channel_access_token: document.getElementById('nc-line-token').value.trim(),
    clear_line_token: document.getElementById('nc-line-clear').checked,
    line_group_id: document.getElementById('nc-line-group').value.trim(),
    notify_on_chat: document.getElementById('nc-notify-chat').checked,
    digest_enabled: document.getElementById('nc-digest-enabled').checked,
    digest_time: document.getElementById('nc-digest-time').value || '08:30',
    digest_weekdays_only: document.getElementById('nc-digest-weekdays').checked,
  };

  try {
    const res = await fetch('/api/notifications/config', {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    if (handleAdminUnauthorized(res)) return false;
    if (!res.ok) throw new Error('บันทึกการตั้งค่าไม่สำเร็จ');
    await loadNotifConfig();
    if (!silent) showToast('บันทึกการตั้งค่าแจ้งเตือนเรียบร้อยแล้ว', 'success');
    return true;
  } catch (err) {
    showToast(err.message || 'ไม่สามารถบันทึกการตั้งค่าได้', 'error');
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function testNotificationChannel(channel) {
  const resBox = document.getElementById('notif-test-result');
  resBox.classList.remove('d-none');
  resBox.innerHTML = '<div class="alert alert-info small py-2 mb-0"><span class="spinner-border spinner-border-sm me-1"></span>กำลังบันทึกและทดสอบส่งข้อความ...</div>';

  // Save current form values first so newly pasted tokens/chat IDs are tested immediately
  const savedOk = await saveNotifConfig(true);
  if (!savedOk) return;

  try {
    const res = await fetch('/api/notifications/test', {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ channel }),
    });
    if (handleAdminUnauthorized(res)) return;
    const json = await res.json();
    const results = json.results || [];
    const alertCls = json.status === 'ok'
      ? 'alert-success'
      : (json.status === 'partial' ? 'alert-warning' : 'alert-danger');

    if (results.length === 0) {
      resBox.innerHTML = `<div class="alert ${alertCls} small py-2 mb-0">ไม่พบช่องทางที่เปิดใช้งาน กรุณาเปิดสวิตช์และกรอก Token + Chat ID</div>`;
    } else {
      resBox.innerHTML = `
        <div class="alert ${alertCls} small py-2 mb-0">
          ${results.map(r => `
            <div class="d-flex align-items-start gap-1">
              <i class="bi ${r.ok ? 'bi-check-circle-fill text-success' : 'bi-x-circle-fill text-danger'} mt-1"></i>
              <span><strong>${escHtml(r.channel || '')}</strong> (${escHtml(r.target_label || '-')}): ${escHtml(r.detail || '')}</span>
            </div>
          `).join('')}
        </div>`;
    }
  } catch (err) {
    resBox.innerHTML = `<div class="alert alert-danger small py-2 mb-0">ทดสอบส่งไม่สำเร็จ: ${escHtml(err.message || 'เกิดข้อผิดพลาด')}</div>`;
  }
}

async function loadNotifContacts() {
  try {
    const res = await fetch('/api/notifications/contacts', { headers: adminHeaders() });
    if (handleAdminUnauthorized(res)) return;
    if (!res.ok) throw new Error('load contacts failed');
    const json = await res.json();
    notifContactsCache = (json.investigators || []).map(x => ({
      name: x.name || '',
      telegram_chat_id: x.telegram_chat_id || '',
      line_user_id: x.line_user_id || '',
    }));
    renderNotifContactsTable();
  } catch (err) {
    console.error('loadNotifContacts error:', err);
  }
}

function renderNotifContactsTable() {
  const tbody = document.getElementById('nc-contacts-tbody');
  if (!tbody) return;
  const q = (document.getElementById('nc-contacts-search')?.value || '').trim().toLowerCase();
  const rows = notifContactsCache
    .map((item, idx) => ({ item, idx }))
    .filter(x => !q || x.item.name.toLowerCase().includes(q));

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" class="text-center py-3 text-muted small">ไม่พบรายชื่อ พงส.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map(({ item, idx }) => `
    <tr>
      <td class="fw-semibold small">${escHtml(item.name)}</td>
      <td>
        <input type="text" class="form-control form-control-sm js-contact-field"
          data-idx="${idx}" data-field="telegram_chat_id"
          value="${escHtml(item.telegram_chat_id)}" placeholder="Telegram Chat ID" />
      </td>
      <td>
        <input type="text" class="form-control form-control-sm js-contact-field"
          data-idx="${idx}" data-field="line_user_id"
          value="${escHtml(item.line_user_id)}" placeholder="LINE User ID (U...)" />
      </td>
    </tr>
  `).join('');
}

async function saveNotifContacts() {
  const btn = document.getElementById('btn-save-contacts');
  if (btn) btn.disabled = true;

  const contactsMap = {};
  for (const item of notifContactsCache) {
    if (!item.name) continue;
    contactsMap[item.name] = {
      telegram_chat_id: String(item.telegram_chat_id || '').trim(),
      line_user_id: String(item.line_user_id || '').trim(),
    };
  }

  try {
    const res = await fetch('/api/notifications/contacts', {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ contacts: contactsMap }),
    });
    if (handleAdminUnauthorized(res)) return;
    if (!res.ok) throw new Error('บันทึก Chat ID ไม่สำเร็จ');
    showToast('บันทึก Chat ID ราย พงส. เรียบร้อยแล้ว', 'success');
    if (currentView === 'alerts') await loadAlerts();
  } catch (err) {
    showToast(err.message || 'ไม่สามารถบันทึก Chat ID ได้', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ==================== DIRECT PUSH NOTIFICATIONS ==================== */
async function pushDirectNotification(investigator, message, triggerBtn) {
  if (!message) return;
  const origHtml = triggerBtn ? triggerBtn.innerHTML : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>กำลังส่ง...';
  }

  try {
    const res = await fetch('/api/notifications/send', {
      method: 'POST',
      headers: adminHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        message: message,
        investigator: investigator || '',
        target: 'auto',
        channel: 'auto',
      }),
    });
    if (handleAdminUnauthorized(res)) return;
    const json = await res.json().catch(() => ({}));
    const results = json.results || [];
    const summary = results.map(r => `${r.channel}: ${r.ok ? 'สำเร็จ' : r.detail}`).join(' | ');

    if (json.status === 'ok') {
      showToast(`ส่งแจ้งเตือน ${investigator} แล้ว (${summary || 'สำเร็จ'})`, 'success');
    } else if (json.status === 'partial') {
      showToast(`ส่งสำเร็จบางช่องทาง: ${summary}`, 'info');
    } else {
      const detail = summary || json.detail || 'ยังไม่ได้เปิดใช้งาน Telegram หรือ LINE OA';
      showToast(`ส่งไม่สำเร็จ: ${detail} (กด "ตั้งค่าแจ้งเตือน" ด้านบน)`, 'error');
    }
  } catch (_) {
    showToast('ไม่สามารถเชื่อมต่อระบบส่งแจ้งเตือนได้', 'error');
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.innerHTML = origHtml;
    }
  }
}

/* ==================== ADMIN PIN AUTHENTICATION ==================== */
function adminHeaders(extra = {}) {
  const h = { ...extra };
  if (adminToken) h['X-Admin-Token'] = adminToken;
  return h;
}

function setAdminMode(enabled, token = '') {
  isAdminMode = Boolean(enabled && token);
  adminToken = isAdminMode ? token : '';
  document.body.classList.toggle('is-admin', isAdminMode);
  try {
    if (isAdminMode) sessionStorage.setItem(SS_ADMIN_TOKEN, adminToken);
    else sessionStorage.removeItem(SS_ADMIN_TOKEN);
  } catch (_) {}
}

function handleAdminUnauthorized(res) {
  if (res && res.status === 401) {
    setAdminMode(false);
    closeUploadModal();
    closeDataQualityModal();
    closeNotifModal();
    showToast('เซสชันแอดมินหมดอายุหรือไม่มีสิทธิ์ กรุณาเข้าสู่ระบบแอดมินใหม่', 'error');
    openAdminLoginModal();
    return true;
  }
  return false;
}

async function restoreAdminSession() {
  let saved = '';
  try {
    saved = sessionStorage.getItem(SS_ADMIN_TOKEN) || '';
  } catch (_) {}
  if (!saved) {
    setAdminMode(false);
    return;
  }
  try {
    const res = await fetch('/api/admin/status', {
      headers: { 'X-Admin-Token': saved },
    });
    if (!res.ok) {
      setAdminMode(false);
      return;
    }
    const json = await res.json();
    if (json && json.is_admin) {
      setAdminMode(true, saved);
    } else {
      setAdminMode(false);
    }
  } catch (_) {
    setAdminMode(false);
  }
}

function setupAdminEvents() {
  const trigger = document.getElementById('brand-admin-trigger');
  if (trigger) {
    trigger.addEventListener('dblclick', () => {
      if (isAdminMode) {
        showToast('คุณอยู่ในโหมดแอดมินแล้ว (กด "ออกจากแอดมิน" บนแถบด้านบนเพื่อออก)', 'info');
      } else {
        openAdminLoginModal();
      }
    });
  }

  const pinInput = document.getElementById('admin-pin-input');
  if (pinInput) {
    pinInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitAdminLogin();
      }
    });
  }
}

function openAdminLoginModal() {
  const modal = document.getElementById('admin-login-modal');
  const pinInput = document.getElementById('admin-pin-input');
  const errEl = document.getElementById('admin-login-error');
  if (errEl) {
    errEl.classList.add('d-none');
    errEl.innerText = '';
  }
  if (pinInput) pinInput.value = '';
  if (modal) modal.classList.remove('d-none');
  if (pinInput) setTimeout(() => pinInput.focus(), 40);
}

function closeAdminLoginModal() {
  const modal = document.getElementById('admin-login-modal');
  if (modal) modal.classList.add('d-none');
}

async function submitAdminLogin() {
  const pinInput = document.getElementById('admin-pin-input');
  const errEl = document.getElementById('admin-login-error');
  const btn = document.getElementById('btn-admin-login-submit');
  const pin = (pinInput?.value || '').trim();

  if (!pin) {
    if (errEl) {
      errEl.innerText = 'กรุณากรอกรหัส PIN แอดมิน';
      errEl.classList.remove('d-none');
    }
    if (pinInput) pinInput.focus();
    return;
  }

  if (btn) btn.disabled = true;
  if (errEl) errEl.classList.add('d-none');

  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.token) {
      throw new Error(json.detail || 'รหัสผ่านแอดมินไม่ถูกต้อง');
    }

    setAdminMode(true, json.token);
    closeAdminLoginModal();
    showToast('เข้าสู่ระบบแอดมินแล้ว', 'success');
    await pollDataVersion(true);
  } catch (err) {
    if (errEl) {
      errEl.innerText = err.message || 'รหัสผ่านแอดมินไม่ถูกต้อง';
      errEl.classList.remove('d-none');
    }
    if (pinInput) {
      pinInput.select();
      pinInput.focus();
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function logoutAdmin() {
  setAdminMode(false);
  closeUploadModal();
  closeDataQualityModal();
  closeNotifModal();
  showToast('ออกจากโหมดแอดมินแล้ว', 'info');
}

/* ==================== INVESTIGATOR ROSTER VIEW ==================== */
async function loadInvestigatorRoster() {
  try {
    const res = await fetch(`/api/investigators?sheet=ALL&min_year_be=${PORTAL_ALERTS_MIN_YEAR_BE}`);
    if (!res.ok) return;
    const json = await res.json();
    rosterData = json.investigators || [];
    rosterByName.clear();
    for (const item of rosterData) {
      if (item.name) rosterByName.set(item.name, item);
    }

    const totalEl = document.getElementById('roster-total-count');
    const activeEl = document.getElementById('roster-active-count');
    if (totalEl) totalEl.innerText = Number(json.total ?? rosterData.length);
    if (activeEl) activeEl.innerText = Number(json.active_count ?? rosterData.length);

    renderRosterPills();
    renderRosterTable();

    // Refresh portal meta pill & dashboard table if already loaded
    const currentPortalInv = document.getElementById('portal-inv-select')?.value || '';
    if (currentPortalInv) renderPortalInvMeta(currentPortalInv);
    if (dashData) renderDashInvTable();
  } catch (err) {
    console.error('loadInvestigatorRoster error:', err);
  }
}

function renderRosterPills() {
  const wrap = document.getElementById('roster-pos-pills');
  if (!wrap) return;
  const standardOrder = ['รอง ผกก.(สอบสวน)ฯ', 'สว.(สอบสวน)ฯ', 'รอง สว.(สอบสวน)'];
  const counts = new Map();
  for (const r of rosterData) {
    const p = (r.position || '').trim();
    if (!p) continue;
    counts.set(p, (counts.get(p) || 0) + 1);
  }
  const extraPositions = Array.from(counts.keys()).filter(p => !standardOrder.includes(p));
  const orderedPositions = [
    ...standardOrder.filter(p => counts.has(p)),
    ...extraPositions,
  ];

  const pills = [{ key: 'ALL', label: 'ทั้งหมด', count: rosterData.length }].concat(
    orderedPositions.map(p => ({ key: p, label: p, count: counts.get(p) || 0 }))
  );

  wrap.innerHTML = pills.map(p => {
    const active = rosterPositionFilter === p.key;
    return `
      <button type="button" class="dq-filter-pill ${active ? 'active' : ''} js-roster-pos" data-pos="${escHtml(p.key)}">
        ${escHtml(p.label)}
        <span class="badge ${active ? 'bg-light text-dark' : 'bg-secondary-subtle text-dark'} rounded-pill ms-1">${p.count}</span>
      </button>
    `;
  }).join('');
}

function renderRosterTable() {
  const tbody = document.getElementById('roster-tbody');
  if (!tbody) return;
  const q = (document.getElementById('roster-search')?.value || '').trim().toLowerCase();

  const rows = rosterData.filter(r => {
    if (rosterPositionFilter !== 'ALL' && (r.position || '').trim() !== rosterPositionFilter) {
      return false;
    }
    if (q) {
      const hay = `${r.name || ''} ${r.position || ''} ${r.remarks || ''} ${r.id || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="text-center py-4 text-muted">ไม่พบรายชื่อพนักงานสอบสวนตามเงื่อนไขที่เลือก</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map((r, idx) => `
    <tr>
      <td class="col-num text-muted fw-semibold">${idx + 1}</td>
      <td class="col-text col-sticky">
        <div class="fw-semibold" style="color: var(--cf-forest-dark);">${escHtml(r.name || '–')}</div>
        ${r.active === false ? '<span class="badge bg-secondary-subtle text-secondary">ไม่ปฏิบัติหน้าที่</span>' : ''}
      </td>
      <td class="col-text small fw-semibold text-dark">${escHtml(r.position || '–')}</td>
      <td class="col-text">${r.remarks ? `<span class="badge-inv-remark">${escHtml(r.remarks)}</span>` : '<span class="num-zero">–</span>'}</td>
      <td class="col-num fw-bold">${fmtNumOrDash(r.total_cases)}</td>
      <td class="col-num">${fmtNumOrDash(r.unsent, 'fw-bold text-danger')}</td>
      <td class="col-num">
        ${r.sending ? `<span class="badge badge-crimes">${Number(r.sending)}</span>` : '<span class="num-zero">–</span>'}
      </td>
      <td class="col-num">${fmtNumOrDash(r.over_5m, 'fw-bold text-amber')}</td>
      <td class="col-num">
        <button type="button" class="btn btn-sm btn-outline-secondary btn-nowrap py-0 px-2 js-open-portal-inv"
          data-inv="${escHtml(r.name || '')}">
          <i class="bi bi-person-workspace me-1"></i>ดูคดี / อัปเดต
        </button>
      </td>
    </tr>
  `).join('');
}

function openPortalForInvestigator(invName) {
  if (!invName) return;
  const sel = document.getElementById('portal-inv-select');
  if (sel) {
    ensureOptionExists(sel, invName);
    sel.value = invName;
    try { localStorage.setItem(LS_PORTAL_INV, invName); } catch (_) {}
  }
  switchView('portal');
}

/* ==================== GLOBAL DELEGATED INPUT & CLICK HANDLERS ==================== */
document.addEventListener('input', (e) => {
  const contactInput = e.target.closest('.js-contact-field');
  if (contactInput) {
    const idx = Number(contactInput.dataset.idx);
    const field = contactInput.dataset.field;
    if (notifContactsCache[idx] && field) {
      notifContactsCache[idx][field] = contactInput.value;
    }
  }
});

document.addEventListener('click', (e) => {
  // Roster position filter pill
  const rosterPosBtn = e.target.closest('.js-roster-pos');
  if (rosterPosBtn) {
    rosterPositionFilter = rosterPosBtn.dataset.pos || 'ALL';
    renderRosterPills();
    renderRosterTable();
    return;
  }

  // Roster row -> Open Investigator Portal directly
  const rosterPortalBtn = e.target.closest('.js-open-portal-inv');
  if (rosterPortalBtn) {
    e.preventDefault();
    openPortalForInvestigator(rosterPortalBtn.dataset.inv || '');
    return;
  }

  // Data Quality category filter pill
  const dqCatBtn = e.target.closest('.js-dq-cat');
  if (dqCatBtn) {
    dqCategoryFilter = dqCatBtn.dataset.dqCat || 'ALL';
    renderDataQualityPills();
    renderDataQualityTable();
    return;
  }

  // Data Quality row -> Open Case Chat Drawer
  const dqChatBtn = e.target.closest('.js-dq-open-chat');
  if (dqChatBtn) {
    e.preventDefault();
    closeDataQualityModal();
    openCaseDrawer(dqChatBtn.dataset.sheet || '', dqChatBtn.dataset.case || '');
    return;
  }

  // Open Case Chat Drawer
  const chatTrigger = e.target.closest('.js-open-chat');
  if (chatTrigger) {
    e.preventDefault();
    e.stopPropagation();
    openCaseDrawer(chatTrigger.dataset.sheet || '', chatTrigger.dataset.case || '');
    return;
  }

  // Open Note Modal
  const noteTrigger = e.target.closest('.js-open-note');
  if (noteTrigger) {
    e.preventDefault();
    e.stopPropagation();
    openNoteModalByRef(noteTrigger.dataset.sheet || '', noteTrigger.dataset.case || '');
    return;
  }

  // Delete Chat Message
  const delBtn = e.target.closest('.js-delete-chat');
  if (delBtn) {
    e.preventDefault();
    e.stopPropagation();
    const id = Number(delBtn.dataset.msgId);
    if (id) deleteCaseChatMessage(id);
    return;
  }

  // Activity Feed item click -> Open Case Chat Drawer
  const actItem = e.target.closest('.activity-item');
  if (actItem) {
    openCaseDrawer(actItem.dataset.sheet || '', actItem.dataset.case || '');
    return;
  }

  // Dashboard Investigator Table -> CRIMES cell click
  const crimesCell = e.target.closest('.js-crimes-cell');
  if (crimesCell) {
    e.stopPropagation();
    jumpToCrimes(crimesCell.dataset.inv || '');
    return;
  }

  // Dashboard Investigator Table -> Row click
  const invRow = e.target.closest('tr.inv-row-click');
  if (invRow) {
    jumpToExcel({ investigator: invRow.dataset.inv || '' });
    return;
  }

  // Excel Sheet Tab click
  const sheetTab = e.target.closest('.excel-tab');
  if (sheetTab && sheetTab.dataset.sheetTab) {
    selectExcelSheet(sheetTab.dataset.sheetTab);
    return;
  }

  // Copy Alert Message
  const copyAlertBtn = e.target.closest('.js-copy-alert');
  if (copyAlertBtn) {
    copyAlertMsg(Number(copyAlertBtn.dataset.idx));
    return;
  }

  // Direct Push Alert Message
  const pushAlertBtn = e.target.closest('.js-push-alert');
  if (pushAlertBtn) {
    const a = alertsCache[Number(pushAlertBtn.dataset.idx)];
    if (a) pushDirectNotification(a.investigator, a.message, pushAlertBtn);
    return;
  }

  // Copy CRIMES Message
  const copyCrimesBtn = e.target.closest('.js-copy-crimes');
  if (copyCrimesBtn) {
    copyCrimesMsg(Number(copyCrimesBtn.dataset.idx));
    return;
  }

  // Direct Push CRIMES Message
  const pushCrimesBtn = e.target.closest('.js-push-crimes');
  if (pushCrimesBtn) {
    const g = crimesGroupsCache[Number(pushCrimesBtn.dataset.idx)];
    if (g) pushDirectNotification(g.investigator, g.message, pushCrimesBtn);
  }
});

/* ==================== BOOT ==================== */
init();
