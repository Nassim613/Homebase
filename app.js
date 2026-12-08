// ---------- App state ----------
let currentTab = 'finance';
let currentView = 'main'; // main | add | categories | reports
let editingCategory = null;
let duplicateSource = null;
let carSplitDraft = [];
let isHandlingPopState = false; // true only while route() is running as a result of the back button

const $main = document.getElementById('mainContent');
const $fab = document.getElementById('fab');

function fmtMoney(n) {
  const v = Number(n) || 0;
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDate(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function fmtDateYear(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
function fmtDateFull(d) {
  return new Date(d + 'T00:00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}
function monthKey(d) { return d.slice(0, 7); }
function esc(s) { return (s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }

const CATEGORY_COLOR_PALETTE = ['#E3A94E', '#7C9473', '#C97B84', '#2A78D6', '#8A6BC9', '#D4783F', '#4A9D8F', '#B5568C'];
function categoryColor(catId) {
  if (!catId) return CATEGORY_COLOR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < catId.length; i++) hash = (hash * 31 + catId.charCodeAt(i)) | 0;
  return CATEGORY_COLOR_PALETTE[Math.abs(hash) % CATEGORY_COLOR_PALETTE.length];
}
// Store logos can hold either a real uploaded photo (base64 data: URL), a real
// resolved link (https://...), or a leftover raw path from the original spreadsheet
// import (e.g. "-Payee Logo/xyz.png") that was never a working link. Only the first
// two should ever be rendered as an <img> — the third just shows as a broken image.
function payeeLogoUrl(payee) {
  const candidates = [payee.logoLink, payee.logo];
  for (const c of candidates) {
    if (c && (c.startsWith('http://') || c.startsWith('https://') || c.startsWith('data:'))) return c;
  }
  return null;
}

// Deleted records are kept locally as tombstones (deleted:true) rather than actually
// removed, so the delete itself can sync — otherwise a pull from another device would
// just bring a "deleted" record right back. These helpers are what every display screen
// should use instead of DB.getAll directly, so deleted items never show up in lists,
// totals, or reports. Sync code intentionally does NOT use these — it needs to see
// everything, deleted or not, for the tombstone itself to propagate.
async function getActiveEntries() { return (await DB.getAll('entries')).filter((r) => !r.deleted); }
async function getActiveWeightEntries() { return (await DB.getAll('weightEntries')).filter((r) => !r.deleted); }
async function getActiveRecurring() { return (await DB.getAll('recurring')).filter((r) => !r.deleted); }
async function getActiveGarageCosts() { return (await DB.getAll('garageCosts')).filter((r) => !r.deleted); }

// ---------- Header ----------
function renderHeader() {
  const now = new Date();
  document.getElementById('dateLine').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const titles = { finance: 'Finances', debts: 'Debts', bills: 'Bills', noah: 'Noah', jazz: 'Jazz', weight: 'Weight', garage: 'Garage', builds: 'Builds', more: 'Settings' };
  // Documents and Passwords live inside the Settings tab but are their own places
  const moreTitles = { docFolders: 'Documents', docFolderView: 'Documents', docFolderForm: 'Documents', passwords: 'Passwords', passwordForm: 'Passwords' };
  const title = currentTab === 'more' && typeof moreView !== 'undefined' && moreTitles[moreView] ? moreTitles[moreView] : titles[currentTab];
  document.getElementById('pageTitle').textContent = title || '';
  const whoEl = document.getElementById('signedInAs');
  if (whoEl) whoEl.textContent = Auth.email ? Auth.email : '';
  // Desktop sidebar footer: who's signed in, as initials plus the address
  const userEl = document.getElementById('sidebarUser');
  if (userEl) userEl.textContent = Auth.email || 'Not signed in';
  const avatar = document.getElementById('sidebarAvatar');
  if (avatar) avatar.textContent = Auth.email ? Auth.email[0].toUpperCase() : '?';
}

// "3d", "5h", "40m" — how long since this device last pulled successfully.
function syncAgo(ts) {
  const mins = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (mins < 60) return mins + 'm';
  const hours = Math.round(mins / 60);
  if (hours < 48) return hours + 'h';
  return Math.round(hours / 24) + 'd';
}

// Updates the pill in place rather than rebuilding it, so the progress bar can glide
// and the spinning icon doesn't restart on every progress tick (4 a second while
// waiting on Google).
function setSyncPill(pill, { cls, icon, label, fill = null, spin = false }) {
  if (!pill._built) {
    pill.innerHTML = '<span class="pill-fill"></span><i class="ti"></i> <span class="pill-label"></span>';
    pill._built = true;
  }
  const fillEl = pill.querySelector('.pill-fill');
  const iconEl = pill.querySelector('i');
  const labelEl = pill.querySelector('.pill-label');
  const nextCls = 'status-pill ' + cls;
  if (pill.className !== nextCls) pill.className = nextCls;
  const iconCls = 'ti ' + icon + (spin ? ' pill-spin' : '');
  if (iconEl.className !== iconCls) iconEl.className = iconCls;
  if (labelEl.textContent !== label) labelEl.textContent = label;
  if (fill == null) { fillEl.style.display = 'none'; fillEl.style.width = '0%'; }
  else { fillEl.style.display = 'block'; fillEl.style.width = (Math.max(0, Math.min(1, fill)) * 100).toFixed(1) + '%'; }
}

// What the pill says while a sync run is visible: contacting → downloading (bar over
// this device's usual pull time) → taking longer (if it runs past) → updating N of M
// (exact) → adding recurring → sending N. See Sync.beginRun in sync.js.
function syncRunPillState() {
  const run = Sync._run;
  const p = Sync.progress;
  if (p.stage === 'updating') {
    return { cls: 'run', icon: 'ti-list-check', label: `Updating ${p.done} of ${p.total}`, fill: p.done / p.total };
  }
  if (p.stage === 'recurring') return { cls: 'run', icon: 'ti-repeat', label: 'Adding recurring…' };
  if (p.stage === 'sending') return { cls: 'run', icon: 'ti-cloud-upload', label: `Sending ${p.count}…`, spin: false };
  // Network phase — one request to Apps Script with no progress of its own.
  const elapsed = p.t0 ? Date.now() - p.t0 : 0;
  const est = p.est || 6000;
  const stale = run.staleSince;
  if (stale && elapsed < 1000) return { cls: 'run stale', icon: 'ti-history', label: `Last synced ${syncAgo(stale)} ago` };
  if (!p.t0 || elapsed < (stale ? 2000 : 1500)) return { cls: 'run', icon: 'ti-refresh', label: 'Contacting Google…', spin: true };
  if (elapsed <= est) {
    const secsLeft = Math.max(1, Math.ceil((est - elapsed) / 1000));
    return { cls: 'run', icon: 'ti-cloud-download', label: `Downloading · ~${secsLeft}s`, fill: Math.min(0.9, elapsed / est) };
  }
  // Past the estimate: never hits the end and sits there — creeps from 90% toward 98%.
  const over = elapsed - est;
  return { cls: 'run slow', icon: 'ti-hourglass', label: 'Taking longer…', fill: 0.9 + 0.08 * (1 - Math.exp(-over / 8000)) };
}

function renderSyncPill() {
  const pill = document.getElementById('syncPill');
  if (!pill) return;
  // An expired Google login outranks every sync state: nothing can sync until it's
  // renewed, so say that plainly instead of a vague "Pending". Tapping it reconnects.
  if (typeof Auth !== 'undefined' && Auth.sessionExpired) {
    setSyncPill(pill, { cls: 'expired', icon: 'ti-lock', label: 'Login expired' });
    pill.onclick = () => Auth.reconnect();
    pill.title = 'Your Google login expired. Tap to sign in again.';
    return;
  }
  pill.onclick = null;
  pill.title = '';
  if (Sync.isRunVisible()) {
    setSyncPill(pill, syncRunPillState());
    return;
  }
  if (Sync.status === 'error') {
    setSyncPill(pill, { cls: 'error', icon: 'ti-alert-triangle', label: "Couldn't sync" });
    pill.onclick = () => Sync.fullSync({ visible: true });
    pill.title = (Sync.lastPullError ? `Last sync was rejected: ${Sync.lastPullError}. ` : "Couldn't reach your Google Sheet. ") + 'Tap to try again.';
    return;
  }
  const map = { synced: ['ti-check', 'Synced'], syncing: ['ti-refresh', 'Syncing…'], pending: ['ti-clock', 'Pending'], offline: ['ti-cloud-off', 'Not connected'] };
  const [icon, base] = map[Sync.status] || map.offline;
  let label = base;
  if (Sync.status === 'synced' && Sync.result) label = `Synced · ${Sync.result.label}`;
  if (Sync.status === 'pending' && Sync.pendingCount > 0) label = `Pending · ${Sync.pendingCount}`;
  setSyncPill(pill, { cls: Sync.status in map ? Sync.status : 'offline', icon, label });
}

// Manual "don't want to wait for the 10-second poll" refresh — forces an immediate
// pull/push cycle and redraws the current screen if it's safe to (never on a form,
// same rule as the automatic background refresh).
async function manualRefresh() {
  const icon = document.getElementById('manualRefreshIcon');
  const btn = document.getElementById('manualRefreshBtn');
  const statusEl = document.getElementById('manualRefreshStatus');
  if (btn) btn.disabled = true;
  if (icon) icon.style.animation = 'spin 0.8s linear infinite';
  const changed = await Sync.fullSync({ visible: true });
  if (icon) icon.style.animation = '';
  if (btn) btn.disabled = false;
  if (!Sync.FORM_VIEWS.includes(currentView)) route();
  if (statusEl) {
    statusEl.textContent = Sync.lastPullError ? "Couldn't refresh" : (changed ? 'Updated' : 'Up to date');
    statusEl.style.color = Sync.lastPullError ? 'var(--red)' : '#0F6E56';
    statusEl.style.opacity = '1';
    setTimeout(() => { statusEl.style.opacity = '0'; }, 1800);
  }
}

// ---------- Tab nav ----------
// Sidebar entries can point at a sub-screen as well as a tab (Documents and Passwords
// are views inside the Settings tab; the report entries are views inside their own
// tabs), so a button may carry data-view or data-moreview alongside data-tab.
document.querySelectorAll('nav.tabs button[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    goTab(btn.dataset.tab, btn.dataset.view || 'main', btn.dataset.moreview);
  });
});

// Every screen change should go through here rather than setting currentTab directly,
// so the highlighted nav entry, the header and the router never disagree.
function goTab(tab, view, mv) {
  currentTab = tab;
  currentView = view || 'main';
  if (mv) moreView = mv;
  else if (tab === 'more') moreView = 'main';
  closeModal();
  renderHeader();
  syncNavActive();
  route();
}

// Anything reachable only through the More sheet keeps More lit while you're in it,
// so the bar still tells you where you are.
const MORE_SHEET_TABS = ['debts', 'bills', 'garage', 'builds', 'more'];
function syncNavActive() {
  document.querySelectorAll('nav.tabs button').forEach((b) => {
    if (b.id === 'moreSheetBtn') { b.classList.toggle('active', MORE_SHEET_TABS.includes(currentTab)); return; }
    const tabMatches = b.dataset.tab === currentTab;
    const viewMatches = !b.dataset.view || b.dataset.view === currentView;
    const MORE_PARENT = { docFolderView: 'docFolders', docFolderForm: 'docFolders', passwordForm: 'passwords' };
    const moreMatches = !b.dataset.moreview || b.dataset.moreview === (MORE_PARENT[moreView] || moreView);
    b.classList.toggle('active', tabMatches && viewMatches && moreMatches);
  });
}

// The phone bar holds the four tabs used most; everything else lives one tap away in
// this sheet rather than being crammed into a seventh slot.
function openMoreSheet() {
  const tile = (label, icon, onclick) => `<button class="btn more-tile" onclick="closeModal();${onclick}"><i class="ti ${icon}"></i> ${label}</button>`;
  const row = (label, icon, onclick) => `<div class="list-row" onclick="closeModal();${onclick}"><span><i class="ti ${icon}"></i> ${label}</span><i class="ti ti-chevron-right"></i></div>`;
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p class="more-label">Money</p>
    <div class="more-grid">
      ${tile('Debts', 'ti-credit-card', "goTab('debts')")}
      ${tile('Bills', 'ti-file-invoice', "goTab('bills')")}
    </div>
    <p class="more-label">Home and car</p>
    <div class="more-grid">
      ${tile('Garage', 'ti-car', "goTab('garage')")}
      ${tile('Builds', 'ti-hammer', "goTab('builds')")}
    </div>
    <p class="more-label">Household</p>
    <div class="more-grid">
      ${tile('Documents', 'ti-folder', "goTab('more','main','docFolders')")}
      ${tile('Passwords', 'ti-lock', "goTab('more','main','passwords')")}
    </div>
    <p class="more-label">Reports</p>
    ${row('Finance reports', 'ti-chart-bar', "goTab('finance','reports')")}
    ${row("Jazz's health report", 'ti-heart-rate-monitor', "goTab('jazz','report')")}
    ${row("Noah's health report", 'ti-heart-rate-monitor', "goTab('noah','noahReport')")}
    <div style="height:10px"></div>
    ${row('Settings', 'ti-settings', "goTab('more','main','main')")}
  `;
  openModal();
}

$fab.addEventListener('click', () => {
  if (currentTab === 'finance' && currentView === 'main') { currentView = 'add'; route(); }
  else if (currentTab === 'jazz' && currentView === 'main') { jazzDuplicate = null; jazzPhotoDrafts = []; photoUploadLinks.jazz = []; pendingPhotoUploads.jazz = []; photoUploadStatus.jazz = []; photoUploadErrors.jazz = []; existingLinksRemoved.jazz = []; currentView = 'addIssue'; route(); }
  else if (currentTab === 'noah' && currentView === 'main') { noahFabAction(); }
  else if (currentTab === 'weight' && currentView === 'main') { currentView = 'addWeight'; route(); }
  else if (currentTab === 'garage' && currentView === 'main') { currentView = 'addVehicle'; route(); }
  else if (currentTab === 'debts' && currentView === 'main') { goAddDebt(); }
  else if (currentTab === 'bills' && (currentView === 'main' || currentView === 'billsYear')) { goAddBill(); }
});

// ---------- Router ----------
// Every phone/PWA back-button press fires a browser "popstate" event, popping to
// whatever state was pushed before the current one. As a single-page app, this screen
// never touched browser history by default — so with no entries of its own to pop
// through, the very first back press would immediately exit the installed app instead
// of stepping back a screen, even from deep in a form. Fixed by pushing a history entry
// for every screen change below, and restoring from it on popstate — once those are
// genuinely exhausted, back correctly falls through to actually leaving the app.
window.addEventListener('popstate', (e) => {
  // The photo/PDF viewer adds its own history entry so the phone's back button closes
  // it. Those pops must stop here — falling through to route() would redraw the screen
  // underneath, wiping a half-filled form.
  if (typeof MediaViewer !== 'undefined' && MediaViewer.handlePopState()) return;
  if (e.state && e.state.tab) {
    isHandlingPopState = true;
    currentTab = e.state.tab;
    currentView = e.state.view || 'main';
    syncNavActive();
    if (typeof renderHeader === 'function') renderHeader();
    route();
  }
});

async function route() {
  if (!isHandlingPopState) {
    const state = { tab: currentTab, view: currentView };
    if (!history.state) {
      history.replaceState(state, ''); // first ever route() call — establish the baseline entry, don't push a duplicate on top of it
    } else if (history.state.tab !== state.tab || history.state.view !== state.view) {
      history.pushState(state, '');
    }
  }
  isHandlingPopState = false;
  return routeDesktopAware();
}

// ---------- Desktop layout: details beside the list, forms in a dialog ----------
// On a phone every screen still fills <main>, exactly as before. On desktop two kinds of
// screen are drawn somewhere else, with the screen you came from kept behind them:
//   - a detail (a Jazz or Noah issue, a Noah visit) goes in the right-hand panel, with
//     its list still in <main>. Wide screens only — below that it stays a full page.
//   - a form (add/edit anything) goes in a centred dialog over the page.
// Each renderer still writes to $main as it always has; the finished nodes are then
// moved into the panel or dialog, and the page behind is drawn into $main afterwards.
// Moving nodes (rather than copying HTML) keeps any listeners a renderer attached.
const DESKTOP_MQ = window.matchMedia('(min-width: 768px)');
const WIDE_MQ = window.matchMedia('(min-width: 1200px)');
function isDesktopLayout() { return DESKTOP_MQ.matches; }
function isWideLayout() { return WIDE_MQ.matches; }

// Detail screens that open in the side panel, and the list drawn behind each one.
const PANEL_VIEWS = {
  jazz: { issueDetail: 'main' },
  noah: { noahIssueDetail: 'main', noahVisitDetail: 'main' }
};
// Form screens that open in the dialog, and the page drawn behind each one when you
// didn't arrive from a page in the same section (e.g. from search or a reload).
const DIALOG_VIEWS = {
  finance: { add: 'main', categoryForm: 'categories', storeForm: 'categories', projectForm: 'categories' },
  jazz: { addIssue: 'main', addJazzUpdate: 'issueDetail' },
  noah: { addNoahIssue: 'main', addNoahGrowth: 'main', addNoahMilestone: 'main', addNoahUpdate: 'noahIssueDetail', addNoahVisit: 'main' },
  weight: { addWeight: 'main' },
  garage: { addVehicle: 'main', addCost: 'vehicleDetail', sellVehicle: 'vehicleDetail' },
  builds: { addBuild: 'main', addSubBuild: 'buildDetail', addBuildExpense: 'subBuildDetail', contractorForm: 'subBuildDetail' },
  debts: { addDebt: 'main', debtMove: 'main', debtOffer: 'main', debtRates: 'main' },
  bills: { billForm: 'main' }
};
// Settings has its own sub-screens (moreView) rather than views.
const MORE_DIALOG_VIEWS = { passwordForm: 'passwords', docFolderForm: 'docFolders', buildCategoryForm: 'buildCategories' };

function screenKind(tab, view, mv) {
  if (!isDesktopLayout()) return 'page';
  if (tab === 'more') return MORE_DIALOG_VIEWS[mv] ? 'dialog' : 'page';
  if (DIALOG_VIEWS[tab] && DIALOG_VIEWS[tab][view]) return 'dialog';
  if (isWideLayout() && PANEL_VIEWS[tab] && PANEL_VIEWS[tab][view]) return 'panel';
  return 'page';
}

// The last full page shown, so a form opens over the page you opened it from.
let lastPage = { tab: 'finance', view: 'main', more: 'main' };
let routeSeq = 0;
let routeBusy = false; // read by sync.js — a background refresh waits while a dialog is being assembled
let lastRouteKey = '';

function takeMainNodes() {
  const frag = document.createDocumentFragment();
  while ($main.firstChild) frag.appendChild($main.firstChild);
  return frag;
}

// Draws a screen with currentView/moreView temporarily set to it, then puts them back.
async function renderAs(view, mv, fn) {
  const savedView = currentView, savedMore = moreView;
  currentView = view; moreView = mv;
  try { await fn(); } finally { currentView = savedView; moreView = savedMore; }
}

// A page, or a detail with its list behind it.
async function renderPageOrPanel(seq) {
  const kind = screenKind(currentTab, currentView, moreView);
  if (kind !== 'panel') {
    await routeView();
    return null;
  }
  await routeView();                      // the detail, into $main
  if (seq !== routeSeq) return null;
  const detail = takeMainNodes();
  await renderAs(PANEL_VIEWS[currentTab][currentView], moreView, routeView); // its list
  return detail;
}

async function routeDesktopAware() {
  const seq = ++routeSeq;
  const kind = screenKind(currentTab, currentView, moreView);
  const key = currentTab + '|' + currentView + '|' + moreView;
  const moved = key !== lastRouteKey;
  lastRouteKey = key;
  if (kind !== 'dialog') hideFormDialog();
  // An entry opened as a sheet-detail stays open across a background refresh of the
  // same screen, but closes when you go somewhere else.
  if (moved || kind === 'panel') hideDetailPanel();

  if (kind === 'dialog') {
    routeBusy = true;
    try {
      await routeView();                    // the form, into $main
      if (seq !== routeSeq) return;
      const form = takeMainNodes();
      const formView = currentView, formMore = moreView;
      let bgView, bgMore = moreView;
      if (currentTab === 'more') { bgView = 'main'; bgMore = lastPage.tab === 'more' && !MORE_DIALOG_VIEWS[lastPage.more] ? lastPage.more : MORE_DIALOG_VIEWS[formMore]; }
      else bgView = lastPage.tab === currentTab ? lastPage.view : DIALOG_VIEWS[currentTab][formView];
      let detail = null;
      await renderAs(bgView, bgMore, async () => { detail = await renderPageOrPanel(seq); });
      if (seq !== routeSeq) return;
      if (detail) showDetailPanel(detail, 'page');
      showFormDialog(form);
      syncHeaderAdd(bgView);
      markPageWidth(bgView);
    } finally { routeBusy = false; }
    return;
  }

  routeBusy = kind === 'panel';
  try {
    const detail = await renderPageOrPanel(seq);
    if (seq !== routeSeq) return;
    if (detail) showDetailPanel(detail, 'page');
  } finally { routeBusy = false; }
  lastPage = { tab: currentTab, view: currentView, more: moreView };
  syncHeaderAdd(currentView);
  markPageWidth(currentView);
}

// Desktop: Finance and the reports use the full width for their figures and charts;
// every other screen is a list or a form, which reads better in a narrower column.
const WIDE_SCREENS = { finance: ['main', 'reports', 'utilitiesReport', 'vehicleReport', 'transfersReport', 'projectsReport', 'foodBudget'], jazz: ['report'], noah: ['noahReport'], garage: ['garageReport'] };
function markPageWidth(view) {
  const wide = (WIDE_SCREENS[currentTab] || []).includes(view);
  document.body.classList.toggle('narrow-page', !wide);
  renderHeader();
  syncNavActive();
}

function showFormDialog(nodes) {
  const body = document.getElementById('formDialogBody');
  body.innerHTML = '';
  body.appendChild(nodes);
  document.getElementById('formDialog').style.display = 'flex';
  document.body.classList.add('dialog-open');
  const dialog = document.querySelector('#formDialog .form-dialog');
  dialog.scrollTop = 0;
  const first = body.querySelector('input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]), textarea');
  if (first && !first.value) setTimeout(() => first.focus({ preventScroll: true }), 30);
}
function hideFormDialog() {
  const d = document.getElementById('formDialog');
  if (!d || d.style.display === 'none') return;
  d.style.display = 'none';
  document.getElementById('formDialogBody').innerHTML = '';
  document.body.classList.remove('dialog-open');
}
// The dialog's X, the backdrop and Esc: leave the form the same way Back would.
function closeFormDialog() {
  entryRecurringDraft = null; // leaving a form without saving drops an unsaved "make recurring"
  if (currentTab === 'more') { moreView = lastPage.tab === 'more' ? lastPage.more : 'main'; return route(); }
  if (history.state && history.state.tab === currentTab && history.state.view === currentView && history.length > 1) return history.back();
  currentView = lastPage.tab === currentTab ? lastPage.view : 'main';
  route();
}

let detailPanelMode = null; // 'sheet' (moved from the modal sheet) | 'page' (a detail screen)
function showDetailPanel(nodes, mode) {
  const body = document.getElementById('detailPanelBody');
  body.innerHTML = '';
  body.appendChild(nodes);
  body.querySelectorAll('.sheet-handle').forEach((h) => h.remove());
  detailPanelMode = mode;
  const panel = document.getElementById('detailPanel');
  panel.style.display = 'block';
  panel.scrollTop = 0;
  document.body.classList.add('panel-open');
}
function hideDetailPanel() {
  const panel = document.getElementById('detailPanel');
  if (!panel || panel.style.display === 'none') return;
  panel.style.display = 'none';
  document.getElementById('detailPanelBody').innerHTML = '';
  document.body.classList.remove('panel-open');
  document.querySelectorAll('.entry-row.is-open').forEach((r) => r.classList.remove('is-open'));
  detailPanelMode = null;
}
function closeDetailPanel() {
  if (detailPanelMode === 'page') {
    currentView = PANEL_VIEWS[currentTab] && PANEL_VIEWS[currentTab][currentView] ? PANEL_VIEWS[currentTab][currentView] : 'main';
    return route();
  }
  hideDetailPanel();
}

// Detail sheets (a Finance entry, a garage cost, a build expense) call this instead of
// openModal(). On a wide screen what they drew into the sheet moves into the side panel;
// opened from inside another sheet (a report's entry list), it stays a sheet so Back works.
function openDetail() {
  if (!isWideLayout() || modalBackStack) return openModal();
  const sheet = document.getElementById('modalSheet');
  const frag = document.createDocumentFragment();
  while (sheet.firstChild) frag.appendChild(sheet.firstChild);
  document.getElementById('modalOverlay').style.display = 'none';
  showDetailPanel(frag, 'sheet');
}

// Desktop sidebar button — the floating + button's job, labelled for the section.
const HEADER_ADD_LABELS = { finance: 'Add entry', debts: 'Add debt', bills: 'Add bill', jazz: 'Add issue', noah: 'Add', weight: 'Log weight', garage: 'Add vehicle' };
function syncHeaderAdd(view) {
  const btn = document.getElementById('headerAddBtn');
  if (!btn) return;
  const show = view === 'main' && !!HEADER_ADD_LABELS[currentTab];
  btn.style.display = show ? '' : 'none';
  if (show) document.getElementById('headerAddLabel').textContent = HEADER_ADD_LABELS[currentTab];
}
function headerAddClick() {
  // From a detail in the panel, the list is the page underneath — act as if on it.
  if (PANEL_VIEWS[currentTab] && PANEL_VIEWS[currentTab][currentView]) currentView = PANEL_VIEWS[currentTab][currentView];
  $fab.click();
}

// The sync pill and refresh button live in the header on a phone and in the sidebar
// footer on desktop. Same elements moved, so nothing that updates them changes.
function placeSyncStatus() {
  const group = document.getElementById('headerStatus');
  const slot = document.getElementById('sidebarStatusSlot');
  const header = document.getElementById('pageHeader');
  if (!group || !slot || !header) return;
  if (isDesktopLayout()) { if (group.parentNode !== slot) slot.appendChild(group); }
  else if (group.parentNode !== header) header.appendChild(group);
}
placeSyncStatus();
// Crossing the desktop breakpoint redraws the screen in the other layout — except mid-form,
// where a redraw would wipe what's been typed.
function onLayoutChange() {
  placeSyncStatus();
  if (document.getElementById('formDialog').style.display !== 'none') return;
  if (Sync.FORM_VIEWS.includes(currentView)) return;
  hideDetailPanel();
  closeModal();
  route();
}
DESKTOP_MQ.addEventListener('change', onLayoutChange);
WIDE_MQ.addEventListener('change', onLayoutChange);

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (document.getElementById('searchOverlay').style.display !== 'none') return; // search handles its own Esc
  if (document.getElementById('modalOverlay').style.display !== 'none') { closeModal(); return; }
  if (document.getElementById('formDialog').style.display !== 'none') { closeFormDialog(); return; }
  if (document.getElementById('detailPanel').style.display !== 'none') closeDetailPanel();
});

async function routeView() {
  if (currentTab === 'finance') {
    $fab.style.display = currentView === 'main' ? 'flex' : 'none';
    if (currentView === 'main') return renderFinanceMain();
    if (currentView === 'add') return renderAddEntry();
    if (currentView === 'categories') return renderCategoriesManager();
    if (currentView === 'categoryForm') return renderCategoryForm();
    if (currentView === 'storeForm') return renderStoreForm();
    if (currentView === 'projectForm') return renderProjectForm();
    if (currentView === 'reports') return renderReportsStub();
    if (currentView === 'utilitiesReport') return renderUtilitiesReport();
    if (currentView === 'vehicleReport') return renderFinanceVehicleReport();
    if (currentView === 'transfersReport') return renderTransfersReport();
    if (currentView === 'projectsReport') return renderProjectsReport();
    if (currentView === 'foodBudget') return renderFoodBudget();
  } else if (currentTab === 'jazz') {
    $fab.style.display = currentView === 'main' ? 'flex' : 'none';
    if (currentView === 'main') return renderJazzMain();
    if (currentView === 'addIssue') return renderAddIssue();
    if (currentView === 'issueDetail') return renderIssueDetail();
    if (currentView === 'report') return renderJazzReport();
    if (currentView === 'jazzPhotos') return renderJazzPhotos();
    if (currentView === 'addJazzUpdate') return renderAddJazzUpdate();
  } else if (currentTab === 'noah') {
    $fab.style.display = currentView === 'main' ? 'flex' : 'none';
    if (currentView === 'main') return renderNoahMain();
    if (currentView === 'addNoahIssue') return renderAddNoahIssue();
    if (currentView === 'noahIssueDetail') return renderNoahIssueDetail();
    if (currentView === 'addNoahGrowth') return renderAddNoahGrowth();
    if (currentView === 'addNoahMilestone') return renderAddNoahMilestone();
    if (currentView === 'noahReport') return renderNoahReport();
    if (currentView === 'noahPhotos') return renderNoahPhotos();
    if (currentView === 'addNoahUpdate') return renderAddNoahUpdate();
    if (currentView === 'addNoahVisit') return renderAddNoahVisit();
    if (currentView === 'noahVisitDetail') return renderNoahVisitDetail();
  } else if (currentTab === 'weight') {
    $fab.style.display = currentView === 'main' ? 'flex' : 'none';
    if (currentView === 'main') return renderWeightMain();
    if (currentView === 'addWeight') return renderAddWeight();
  } else if (currentTab === 'garage') {
    $fab.style.display = currentView === 'main' ? 'flex' : 'none';
    if (currentView === 'main') return renderGarageMain();
    if (currentView === 'addVehicle') return renderAddVehicle();
    if (currentView === 'vehicleDetail') return renderVehicleDetail();
    if (currentView === 'addCost') return renderAddCost();
    if (currentView === 'sellVehicle') return renderSellVehicle();
    if (currentView === 'allRepairs') return renderAllRepairs();
    if (currentView === 'garageReport') return renderGarageReport();
    if (currentView === 'vehiclePhotos') return renderVehiclePhotos();
  } else if (currentTab === 'builds') {
    $fab.style.display = 'none'; // Builds has its own "+" buttons per screen, not the global FAB
    if (currentView === 'main') return renderBuildsMain();
    if (currentView === 'addBuild') return renderAddBuild();
    if (currentView === 'buildDetail') return renderBuildDetail();
    if (currentView === 'addSubBuild') return renderAddSubBuild();
    if (currentView === 'subBuildDetail') return renderSubBuildDetail();
    if (currentView === 'buildPhotos') return renderBuildPhotos();
    if (currentView === 'addBuildExpense') return renderAddBuildExpense();
    if (currentView === 'contractorForm') return renderContractorForm();
  } else if (currentTab === 'debts') {
    $fab.style.display = currentView === 'main' ? 'flex' : 'none';
    if (currentView === 'main') return renderDebtsMain();
    if (currentView === 'debtDetail') return renderDebtDetail();
    if (currentView === 'addDebt') return renderAddDebt();
    if (currentView === 'debtMove') return renderDebtMove();
    if (currentView === 'debtOffer') return renderDebtOffer();
    if (currentView === 'debtRates') return renderDebtRates();
    currentView = 'main'; return renderDebtsMain();
  } else if (currentTab === 'bills') {
    $fab.style.display = currentView === 'main' || currentView === 'billsYear' ? 'flex' : 'none';
    if (currentView === 'main') return renderBillsMain();
    if (currentView === 'billsYear') return renderBillsYear();
    if (currentView === 'billDetail') return renderBillDetail();
    if (currentView === 'billForm') return renderBillForm();
    if (currentView === 'billSuggest') return renderBillSuggest();
    currentView = 'main'; return renderBillsMain();
  } else if (currentTab === 'more') {
    $fab.style.display = 'none';
    return renderMoreView();
  } else {
    $fab.style.display = 'none';
    $main.innerHTML = `<div class="empty-state">${currentTab[0].toUpperCase() + currentTab.slice(1)} is coming in the next build phase.</div>`;
  }
}

// ---------- Finance: main screen ----------
// ---------- Finance range & type filter state ----------
let financeRange = 'thisMonth'; // upcoming | thisMonth | lastMonth | twoMonthsAgo | last3Months | last6Months | lastYear | last2Years | allTime
let financeTypeFilter = null; // null | 'income' | 'expense' | 'transfer'
let financeSortBy = 'date'; // date | amount
// Category / store dropdowns beside the search bar, plus the search text itself. All
// three narrow the totals as well as the list, and all three survive a range change —
// "Costco, last 3 months" then "Costco, October" shouldn't need re-picking Costco.
let financeCategoryFilter = '';
let financeStoreFilter = '';
let financeSearchQuery = '';
const FINANCE_RANGE_LABELS = { upcoming: 'Upcoming', thisMonth: 'This month', lastMonth: 'Last month', twoMonthsAgo: '2 months ago', threeMonthsAgo: '3 months ago', last3Months: 'Last 3 months', last6Months: 'Last 6 months', lastYear: 'Last year', last2Years: 'Last 2 years', allTime: 'All time' };
// Turns [{name:'August',year:2026}, {name:'July',year:2026}, {name:'June',year:2026}]
// (newest first) into "August, July & June 2026" — or, on the rare window that crosses
// a year boundary (e.g. Nov/Dec/Jan), into "January 2026, December & November 2025".
function formatMonthListLabel(monthsDesc) {
  if (monthsDesc.every((m) => m.year === monthsDesc[0].year)) {
    const names = monthsDesc.map((m) => m.name);
    const joined = names.length > 1 ? names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1] : names[0];
    return `${joined} ${monthsDesc[0].year}`;
  }
  return monthsDesc.map((m) => `${m.name} ${m.year}`).join(', ');
}
// "March to August 2026", or "October 2025 to March 2026" if it crosses a year boundary.
function formatMonthRangeLabel(startDate, endDate) {
  const startName = startDate.toLocaleDateString(undefined, { month: 'long' });
  const endName = endDate.toLocaleDateString(undefined, { month: 'long' });
  const sy = startDate.getFullYear(), ey = endDate.getFullYear();
  return sy === ey ? `${startName} to ${endName} ${ey}` : `${startName} ${sy} to ${endName} ${ey}`;
}
// Returns a dynamic "August 2026" style label for the rolling month ranges, and a
// dynamic label for the longer ranges too (matching their actual calendar-aligned
// bounds from getFinanceRangeBounds) — only "All time" stays a fixed label.
function getFinanceRangeLabel(range) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  const monthYear = (offset) => new Date(y, m + offset, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  if (range === 'upcoming') return 'Upcoming (after today)';
  if (range === 'thisMonth') return monthYear(0);
  if (range === 'lastMonth') return monthYear(-1);
  if (range === 'twoMonthsAgo') return monthYear(-2);
  if (range === 'threeMonthsAgo') return monthYear(-3);
  if (range === 'last3Months') {
    const months = [0, -1, -2].map((offset) => { const d = new Date(y, m + offset, 1); return { name: d.toLocaleDateString(undefined, { month: 'long' }), year: d.getFullYear() }; });
    return formatMonthListLabel(months);
  }
  if (range === 'last6Months') return formatMonthRangeLabel(new Date(y, m - 5, 1), new Date(y, m, 1));
  if (range === 'lastYear') return `All of ${y}`;
  if (range === 'last2Years') return `All of ${y - 1} & ${y}`;
  return FINANCE_RANGE_LABELS[range]; // allTime
}

function fmtISO(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function getFinanceRangeBounds(range) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();
  // Upcoming = anything dated after today (e.g. a pay entered ahead of payday), however far out.
  if (range === 'upcoming') return { start: fmtISO(new Date(y, m, now.getDate() + 1)), end: '9999-12-31' };
  if (range === 'lastMonth') return { start: fmtISO(new Date(y, m - 1, 1)), end: fmtISO(new Date(y, m, 0)) };
  if (range === 'twoMonthsAgo') return { start: fmtISO(new Date(y, m - 2, 1)), end: fmtISO(new Date(y, m - 1, 0)) };
  if (range === 'threeMonthsAgo') return { start: fmtISO(new Date(y, m - 3, 1)), end: fmtISO(new Date(y, m - 2, 0)) };
  if (range === 'last3Months') return { start: fmtISO(new Date(y, m - 2, 1)), end: fmtISO(new Date(y, m + 1, 0)) };
  if (range === 'last6Months') return { start: fmtISO(new Date(y, m - 5, 1)), end: fmtISO(new Date(y, m + 1, 0)) };
  if (range === 'lastYear') return { start: fmtISO(new Date(y, 0, 1)), end: fmtISO(new Date(y, 11, 31)) }; // calendar year, not a rolling 12 months
  if (range === 'last2Years') return { start: fmtISO(new Date(y - 1, 0, 1)), end: fmtISO(new Date(y, 11, 31)) }; // this calendar year + the one before it
  if (range === 'allTime') return { start: '0000-01-01', end: '9999-12-31' };
  return { start: fmtISO(new Date(y, m, 1)), end: fmtISO(new Date(y, m + 1, 0)) }; // thisMonth
}
function setFinanceRange(r) { financeRange = r; renderFinanceMain(); }
function openFinanceRangeMoreModal() {
  const options = ['threeMonthsAgo', 'last6Months', 'lastYear', 'last2Years', 'allTime']; // Last 3 months has its own pill now
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:14px">More ranges</p>
    <div class="check-list">
      ${options.map((r) => `
        <div class="list-row" onclick="setFinanceRange('${r}');closeModal()" style="${financeRange===r?'background:var(--gold-soft);border-radius:10px':''}">
          <span>${getFinanceRangeLabel(r)}</span>
          ${financeRange===r ? '<i class="ti ti-check" style="color:var(--gold)"></i>' : ''}
        </div>
      `).join('')}
    </div>
  `;
  openModal();
}
function toggleFinanceTypeFilter(t) { financeTypeFilter = financeTypeFilter === t ? null : t; renderFinanceMain(); }
function setFinanceSort(s) { financeSortBy = s; renderFinanceMain(); }
function toggleCollapse(el) {
  const body = el.nextElementSibling;
  const icon = el.querySelector('.collapse-chevron');
  const open = body.style.display !== 'none';
  body.style.display = open ? 'none' : 'block';
  if (icon) icon.className = 'ti collapse-chevron ti-chevron-' + (open ? 'right' : 'down');
}
function netOf(list) {
  return list.filter((e) => e.type !== 'transfer').reduce((s, e) => s + (e.type === 'income' ? e.amount : -e.amount), 0);
}
// Generic collapse-all / expand-all for any list built from the collapseHeader +
// .collapse-body pattern (Finance, Jazz, Reports, Garage's All Repairs, etc.) — just
// give it the id of the wrapping container and it handles everything inside.
function collapseAllIn(containerId, collapse) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.querySelectorAll('.collapse-body').forEach((body) => { body.style.display = collapse ? 'none' : 'block'; });
  container.querySelectorAll('.collapse-chevron').forEach((icon) => { icon.className = 'ti collapse-chevron ti-chevron-' + (collapse ? 'right' : 'down'); });
}
// Which day groups start expanded: the newest few, plus any day holding something
// still ongoing however far back it is — an unresolved issue shouldn't be hidden
// behind a chevron just because it started months ago.
const OPEN_DAY_COUNT = 3;
// One update in a thread: its own photos sit right under the note, since an update
// is often mostly "here's what it looks like today".
// editAction, when given, adds a pencil on the right of the header line that opens
// the update for editing.
function renderUpdateThreadItem(update, metaLine, editAction) {
  const photos = (update.photoLinks || []).filter((l) => l && l.url);
  const note = update.note || update.text || '';
  return `
    <div class="thread-item thread-update">
      ${editAction
        ? `<p class="meta" style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><span>${esc(metaLine)}</span><span role="button" aria-label="Edit update" title="Edit update" style="cursor:pointer;padding:0 2px;color:var(--ink-soft)" onclick="${editAction}"><i class="ti ti-pencil" style="font-size:15px"></i></span></p>`
        : `<p class="meta">${esc(metaLine)}</p>`}
      ${note ? `<p class="note">${esc(note)}</p>` : ''}
      ${photos.length ? `<div class="update-photos">${photos.map((l) => `<a href="${l.viewUrl || l.url}" target="_blank" rel="noopener">${l.isImage ? `<img src="${l.url}" alt="">` : `<span class="update-file"><i class="ti ti-file"></i> File</span>`}</a>`).join('')}</div>` : ''}
    </div>`;
}

// The heading above the updates in an issue thread, with the count and a shortcut to
// add another without scrolling to the buttons at the bottom.
function updatesHeading(count, addAction) {
  return `<div class="section-title" style="cursor:default">
    <span>Updates${count ? ' · ' + count : ''}</span>
    <span style="color:var(--gold);cursor:pointer;text-transform:none;letter-spacing:0" onclick="${addAction}">+ Add update</span>
  </div>`;
}

function dayOpenByDefault(dayIndex, dayItems, isOngoing) {
  if (dayIndex < OPEN_DAY_COUNT) return true;
  return (dayItems || []).some((it) => isOngoing(it));
}

// The label on a collapsed day: what's actually inside it, so a closed row still
// tells you something. Two names, then a count, so it never wraps on a phone.
function daySummaryLabel(dayItems, nameOf) {
  const names = (dayItems || []).map(nameOf).filter(Boolean);
  if (!names.length) return '';
  const shown = names.slice(0, 2).join(', ');
  return names.length > 2 ? shown + ' +' + (names.length - 2) : shown;
}

function collapseAllControls(containerId) {
  return `<div class="collapse-controls" style="display:flex;gap:8px;margin-bottom:10px">
    <button class="btn" style="flex:1;padding:8px;font-size:12px" onclick="collapseAllIn('${containerId}', false)"><i class="ti ti-chevrons-down"></i> Show all</button>
    <button class="btn" style="flex:1;padding:8px;font-size:12px" onclick="collapseAllIn('${containerId}', true)"><i class="ti ti-chevrons-up"></i> Collapse all</button>
  </div>`;
}

// Pills along the top: this month first (the default), then Last 3 months, then the two
// months before this one. Everything else lives under More.
const FINANCE_MORE_RANGES = ['threeMonthsAgo', 'last6Months', 'lastYear', 'last2Years', 'allTime'];

function financeMatchesSearch(e, q, catById, payeeById) {
  if (!q) return true;
  const cat = catById[e.categoryId] || {};
  const payee = payeeById[e.storeId] || {};
  const hay = `${cat.name || ''} ${payee.name || ''} ${e.description || ''} ${e.amount}`.toLowerCase();
  return hay.includes(q);
}

async function renderFinanceMain() {
  const entries = (await getActiveEntries()).sort((a, b) => b.date.localeCompare(a.date));
  const categories = await DB.getAll('categories');
  const payees = await DB.getAll('payees');
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  await loadEntryTagNames();
  const payeeById = Object.fromEntries(payees.map((p) => [p.id, p]));

  // Future-dated entries never fall in "This month" or the earlier ranges, so they get their
  // own Upcoming pill — shown only while there's at least one. If the last one's date has
  // passed while Upcoming was selected, drop back to the default.
  const today = todayStr();
  const upcomingCount = entries.filter((e) => e.date > today).length;
  if (financeRange === 'upcoming' && !upcomingCount) financeRange = 'thisMonth';

  const { start, end } = getFinanceRangeBounds(financeRange);
  const inRange = entries.filter((e) => e.date >= start && e.date <= end);

  // Dropdowns only offer categories and stores that have ever been used, so the lists
  // stay short. A filter whose category/store has since vanished is kept as an option
  // rather than silently dropped.
  const usedCatIds = new Set(entries.map((e) => e.categoryId).filter(Boolean));
  const usedStoreIds = new Set(entries.map((e) => e.storeId).filter(Boolean));
  if (financeCategoryFilter) usedCatIds.add(financeCategoryFilter);
  if (financeStoreFilter) usedStoreIds.add(financeStoreFilter);
  const catChoices = [...usedCatIds].map((id) => catById[id] || { id, name: 'Unknown category' }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const storeChoices = [...usedStoreIds].map((id) => payeeById[id] || { id, name: 'Unknown store' }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  const moreActive = FINANCE_MORE_RANGES.includes(financeRange);
  const filterActive = (on) => on ? 'border-color:var(--gold);background:var(--gold-soft)' : '';

  $main.innerHTML = `
    <div class="finance-top">
    <div class="search-box"><i class="ti ti-search"></i><input id="financeSearch" placeholder="Search description, store, category, amount..." value="${esc(financeSearchQuery)}"></div>
    <div class="finance-filters">
      <select id="financeCategoryFilter" aria-label="Filter by category" style="${filterActive(financeCategoryFilter)}" onchange="setFinanceCategoryFilter(this.value)">
        <option value="">All categories</option>
        ${catChoices.map((c) => `<option value="${c.id}" ${financeCategoryFilter === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select>
      <select id="financeStoreFilter" aria-label="Filter by store" style="${filterActive(financeStoreFilter)}" onchange="setFinanceStoreFilter(this.value)">
        <option value="">All stores</option>
        ${storeChoices.map((p) => `<option value="${p.id}" ${financeStoreFilter === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select>
      <button class="chip" id="financeClearFilters" style="display:none" onclick="clearFinanceFilters()"><i class="ti ti-x" style="font-size:11px;vertical-align:-1px"></i> Clear</button>
    </div>

    <div class="chip-row">
      ${upcomingCount ? `<button class="chip ${financeRange==='upcoming'?'active':''}" onclick="setFinanceRange('upcoming')"><i class="ti ti-calendar-event" style="font-size:12px;vertical-align:-1px"></i> Upcoming · ${upcomingCount}</button>` : ''}
      <button class="chip ${financeRange==='thisMonth'?'active':''}" onclick="setFinanceRange('thisMonth')">${getFinanceRangeLabel('thisMonth')}</button>
      <button class="chip ${financeRange==='last3Months'?'active':''}" onclick="setFinanceRange('last3Months')">Last 3 months</button>
      <button class="chip ${financeRange==='lastMonth'?'active':''}" onclick="setFinanceRange('lastMonth')">${getFinanceRangeLabel('lastMonth')}</button>
      <button class="chip ${financeRange==='twoMonthsAgo'?'active':''}" onclick="setFinanceRange('twoMonthsAgo')">${getFinanceRangeLabel('twoMonthsAgo')}</button>
      <button class="chip ${moreActive?'active':''}" onclick="openFinanceRangeMoreModal()">${moreActive ? getFinanceRangeLabel(financeRange) : 'More'} <i class="ti ti-chevron-down" style="font-size:11px;vertical-align:-1px"></i></button>
    </div>
    </div>
    <div id="financeSummary"></div>

    <div class="finance-listbar">
    <button class="btn finance-food-btn" style="margin-bottom:14px" onclick="goFoodBudget()"><i class="ti ti-shopping-cart"></i> Food budget by week</button>

    <div class="chip-row">
      <span style="font-size:11px;color:var(--ink-soft);align-self:center;margin-right:2px">Sort:</span>
      <button class="chip ${financeSortBy==='date'?'active':''}" onclick="setFinanceSort('date')">Date</button>
      <button class="chip ${financeSortBy==='amount'?'active':''}" onclick="setFinanceSort('amount')">Amount (highest first)</button>
    </div>
    </div>

    <div class="list-card">
    ${financeSortBy === 'date' ? collapseAllControls('entryList') : ''}
    <div id="entryList"></div>
    </div>
  `;

  // Kept on window so typing in the search box can redraw the totals and the list
  // without rebuilding the page (which would take the cursor out of the box).
  window.__financeView = { inRange, catById, payeeById };
  updateFinanceFiltered();
  document.getElementById('financeSearch').addEventListener('input', (e) => { financeSearchQuery = e.target.value; updateFinanceFiltered(); });
}

// Applies the category, store and search filters to the current range, then redraws
// the Net/Income/Expenses/Transfers cards and the entry list from that same set.
function updateFinanceFiltered() {
  const view = window.__financeView;
  if (!view || !document.getElementById('financeSummary')) return;
  const { inRange, catById, payeeById } = view;
  const q = financeSearchQuery.trim().toLowerCase();
  const filtered = inRange.filter((e) =>
    (!financeCategoryFilter || e.categoryId === financeCategoryFilter) &&
    (!financeStoreFilter || e.storeId === financeStoreFilter) &&
    financeMatchesSearch(e, q, catById, payeeById));

  // Entries in categories flagged "Exclude from family totals" (e.g. personal allowances) still
  // show up in the list below, but are left out of the Income/Expenses/Net figures.
  const totalsSource = filtered.filter((e) => { const cat = catById[e.categoryId]; return !(cat && cat.excludeFromTotals); });
  const income = totalsSource.filter((e) => e.type === 'income').reduce((s, e) => s + e.amount, 0);
  const expense = totalsSource.filter((e) => e.type === 'expense').reduce((s, e) => s + e.amount, 0);
  const transfer = totalsSource.filter((e) => e.type === 'transfer').reduce((s, e) => s + e.amount, 0);
  const net = income - expense;

  // "Costco · Groceries · November 2026" — so the Net card always says what it's a total of.
  const parts = [];
  if (financeStoreFilter) parts.push((payeeById[financeStoreFilter] || {}).name || 'Store');
  if (financeCategoryFilter) parts.push((catById[financeCategoryFilter] || {}).name || 'Category');
  if (q) parts.push(`"${financeSearchQuery.trim()}"`);
  parts.push(getFinanceRangeLabel(financeRange));
  const netLabel = parts.map(esc).join(' · ');

  document.getElementById('financeSummary').innerHTML = `
    <div class="finance-kpis">
    <div class="card hero-card" style="background:${net >= 0 ? 'var(--sage-soft)' : 'var(--rose-soft)'}">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <p class="label" style="color:${net >= 0 ? '#0F6E56' : 'var(--red)'}">Net · ${netLabel}</p>
        <i class="ti ${net >= 0 ? 'ti-trending-up' : 'ti-trending-down'}" style="color:${net >= 0 ? '#0F6E56' : 'var(--red)'}"></i>
      </div>
      <p class="big" style="color:${net >= 0 ? '#0F6E56' : 'var(--red)'}">${net >= 0 ? '+' : ''}${fmtMoney(net)}</p>
    </div>
    <div class="finance-stats">
      <div class="stat" style="cursor:pointer;${financeTypeFilter==='income'?'outline:2px solid #0F6E56':''}" onclick="toggleFinanceTypeFilter('income')"><p class="label">Income</p><p class="value" style="color:#0F6E56;font-size:13px">${fmtMoney(income)}</p></div>
      <div class="stat" style="cursor:pointer;${financeTypeFilter==='expense'?'outline:2px solid var(--red)':''}" onclick="toggleFinanceTypeFilter('expense')"><p class="label">Expenses</p><p class="value" style="color:var(--red);font-size:13px">${fmtMoney(expense)}</p></div>
      <div class="stat" style="cursor:pointer;${financeTypeFilter==='transfer'?'outline:2px solid var(--gold)':''}" onclick="toggleFinanceTypeFilter('transfer')"><p class="label">Transfers</p><p class="value" style="font-size:13px">${fmtMoney(transfer)}</p></div>
    </div>
    </div>
    ${financeTypeFilter ? `<p class="finance-hint" style="font-size:11px;color:var(--ink-soft);margin-bottom:14px">Showing ${financeTypeFilter} only — tap it again to clear</p>` : `<p class="finance-hint" style="font-size:11px;color:var(--ink-soft);margin-bottom:14px">Tap Income, Expenses, or Transfers to filter the list</p>`}
  `;

  const listSource = financeTypeFilter ? filtered.filter((e) => e.type === financeTypeFilter) : filtered;
  const anyFilter = financeCategoryFilter || financeStoreFilter || q;
  const clearBtn = document.getElementById('financeClearFilters');
  if (clearBtn) clearBtn.style.display = anyFilter ? '' : 'none';
  document.getElementById('entryList').innerHTML = listSource.length
    ? renderFinanceList(listSource, catById, payeeById)
    : `<div class="empty-state">${anyFilter ? 'No matches.' : 'No entries in this range.'}</div>`;
}

function setFinanceCategoryFilter(id) { financeCategoryFilter = id || ''; renderFinanceMain(); }
function setFinanceStoreFilter(id) { financeStoreFilter = id || ''; renderFinanceMain(); }
function clearFinanceFilters() { financeCategoryFilter = ''; financeStoreFilter = ''; financeSearchQuery = ''; renderFinanceMain(); }

function renderFinanceList(list, catById, payeeById) {
  if (!list.length) return '<div class="empty-state">No entries in this range.</div>';
  if (financeSortBy === 'amount') {
    const sorted = [...list].sort((a, b) => b.amount - a.amount);
    return sorted.map((e) => renderEntryRow(e, catById, payeeById, true)).join('');
  }
  const byYear = {};
  list.forEach((e) => {
    const y = e.date.slice(0, 4);
    (byYear[y] = byYear[y] || []).push(e);
  });
  const years = Object.keys(byYear).sort().reverse();
  return years.map((y, yi) => renderYearGroup(y, byYear[y], catById, payeeById, yi === 0)).join('');
}

function collapseHeader(level, label, netVal, indent, openByDefault) {
  return `<div class="section-title" style="cursor:pointer;padding-left:${indent}px" onclick="toggleCollapse(this)">
    <span>${label} <i class="ti collapse-chevron ti-chevron-${openByDefault ? 'down' : 'right'}" style="font-size:11px;vertical-align:-1px"></i></span>
    <span class="amt ${netVal < 0 ? 'neg' : 'pos'}">${netVal >= 0 ? '+' : ''}${fmtMoney(netVal)}</span>
  </div>`;
}

function renderYearGroup(year, yearEntries, catById, payeeById, openByDefault) {
  const byMonth = {};
  yearEntries.forEach((e) => { const mk = monthKey(e.date); (byMonth[mk] = byMonth[mk] || []).push(e); });
  const months = Object.keys(byMonth).sort().reverse();
  return `
    ${collapseHeader('year', year, netOf(yearEntries), 0, openByDefault)}
    <div class="collapse-body" style="display:${openByDefault ? 'block' : 'none'}">
      ${months.map((mk, mi) => renderMonthGroup(mk, byMonth[mk], catById, payeeById, openByDefault && mi === 0)).join('')}
    </div>
  `;
}

function renderMonthGroup(mk, monthEntries, catById, payeeById, openByDefault) {
  const label = new Date(mk + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long' });
  const byDay = {};
  monthEntries.forEach((e) => { (byDay[e.date] = byDay[e.date] || []).push(e); });
  const days = Object.keys(byDay).sort().reverse();
  return `
    ${collapseHeader('month', label, netOf(monthEntries), 14, openByDefault)}
    <div class="collapse-body" style="display:${openByDefault ? 'block' : 'none'}">
      ${days.map((d) => renderDayGroup(d, byDay[d], catById, payeeById, openByDefault)).join('')}
    </div>
  `;
}

function renderDayGroup(date, dayEntries, catById, payeeById, openByDefault) {
  return `
    ${collapseHeader('day', fmtDate(date), netOf(dayEntries), 28, openByDefault !== false)}
    <div class="collapse-body" style="display:${openByDefault !== false ? 'block' : 'none'}">
      ${dayEntries.map((e) => renderEntryRow(e, catById, payeeById)).join('')}
    </div>
  `;
}

function entryTypeMeta(type) {
  if (type === 'income') return { icon: 'ti-arrow-up-right', color: '#0F6E56', label: 'Income' };
  if (type === 'transfer') return { icon: 'ti-arrows-left-right', color: 'var(--gold)', label: 'Transfer' };
  return { icon: 'ti-arrow-down-right', color: 'var(--red)', label: 'Expense' };
}
// Car / project names for the little tag on each Finance row. Looked up live so a
// renamed car shows its new name; the name saved on the entry is the fallback (e.g. a
// car that has since been deleted). Includes hidden projects — old entries still need them.
let entryTagNames = { cars: {}, projects: {}, debts: {} };
async function loadEntryTagNames() {
  try {
    const [cars, projects, debts] = await Promise.all([DB.getAll('cars'), DB.getAll('projects'), DB.getAll('debts')]);
    entryTagNames = {
      cars: Object.fromEntries(cars.map((c) => [c.id, c.name])),
      projects: Object.fromEntries(projects.map((p) => [p.id, p.name])),
      debts: Object.fromEntries(debts.map((d) => [d.id, d.name + (d.last4 ? ' ••' + d.last4 : '')]))
    };
  } catch (err) { /* keep whatever we had — the stored names still work */ }
}
function entryTagHtml(e) {
  let icon = '', label = '';
  if (e.carSplit && e.carSplit.length) {
    icon = 'ti-car';
    label = e.carSplit.map((s) => entryTagNames.cars[s.carId]).filter(Boolean).join(', ') || e.carName || '';
  } else if (e.carId) {
    icon = 'ti-car';
    label = entryTagNames.cars[e.carId] || e.carName || '';
  } else if (e.projectId) {
    icon = 'ti-tools';
    label = entryTagNames.projects[e.projectId] || e.projectName || '';
  } else if (e.debtId) {
    icon = 'ti-credit-card';
    label = (entryTagNames.debts || {})[e.debtId] || e.debtName || '';
  }
  return label ? `<span class="entry-tag"><i class="ti ${icon}"></i>${esc(label)}</span>` : '';
}
function renderEntryRow(e, catById, payeeById, showDate) {
  const cat = catById[e.categoryId] || {};
  const payee = payeeById[e.storeId] || {};
  let valClass, sign, displayAmount = e.amount;
  if (e.type === 'transfer') {
    valClass = e.transferDirection === 'in' ? 'pos' : 'neg';
    sign = e.transferDirection === 'in' ? '+' : '-';
  } else if (e.type === 'expense' && e.amount < 0) {
    // A return/refund — a negative expense amount reads as a credit, not another charge
    valClass = 'pos';
    sign = '+';
    displayAmount = Math.abs(e.amount);
  } else {
    const isNeg = e.type === 'expense';
    valClass = isNeg ? 'neg' : 'pos';
    sign = isNeg ? '' : '+';
  }
  const typeMeta = entryTypeMeta(e.type);
  return `
    <div class="entry-row" data-entry-id="${e.id}" onclick="openEntryDetail('${e.id}')">
      <div class="entry-icon">
        ${payeeLogoUrl(payee) ? `<img src="${payeeLogoUrl(payee)}" style="width:100%;height:100%;object-fit:contain;background:var(--surface-raised)">` : `<i class="ti ${cat.icon || 'ti-tag'}" style="color:var(--ink-soft)"></i>`}
        <div class="entry-badge" style="background:${categoryColor(e.categoryId)}22"><i class="ti ${cat.icon || 'ti-tag'}" style="color:${categoryColor(e.categoryId)}"></i></div>
        <div class="entry-type-badge" style="background:${typeMeta.color}" title="${typeMeta.label}"><i class="ti ${typeMeta.icon}"></i></div>
      </div>
      <div class="entry-body">
        <div class="entry-top">
          <span class="entry-title">${esc(payee.name || cat.name || 'Entry')}${e.receiptLink ? ' <i class="ti ti-paperclip" style="font-size:12px;color:var(--ink-soft)"></i>' : ''}</span>
          <span class="entry-value ${valClass}">${sign}${fmtMoney(displayAmount)}</span>
        </div>
        <div class="entry-meta"><span style="font-weight:700;color:${categoryColor(e.categoryId)}">${esc(cat.name || '')}</span>${entryTagHtml(e)}${showDate ? ' · ' + fmtDate(e.date) : ''}${e.recurringId ? ' · Recurring' : ''}</div>
        ${e.description ? `<div class="entry-desc">${esc(e.description)}</div>` : ''}
      </div>
    </div>
  `;
}

function goCategories() { currentView = 'categories'; route(); }
function goReports() { currentView = 'reports'; route(); }
let foodBudgetEditing = false;
function goFoodBudget() { currentView = 'foodBudget'; foodBudgetEditing = false; route(); }

function getWeekStart(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day; // shift back to Monday
  const monday = new Date(d);
  monday.setDate(d.getDate() + diff);
  return fmtISO(monday);
}
function getISOWeekNumber(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + 4 - (d.getDay() || 7));
  const yearStart = new Date(d.getFullYear(), 0, 1);
  return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
}
function getWeekLabel(weekStartStr) {
  const start = new Date(weekStartStr + 'T00:00:00');
  const end = new Date(start); end.setDate(start.getDate() + 6);
  const f = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const year = start.getFullYear();
  const weekNo = getISOWeekNumber(weekStartStr);
  return `${f(start)} – ${f(end)}, ${year} · Week ${weekNo}`;
}

async function renderFoodBudget() {
  const entries = await getActiveEntries();
  const categories = await DB.getAll('categories');
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  await loadEntryTagNames();
  const payees = await DB.getAll('payees');
  const payeeById = Object.fromEntries(payees.map((p) => [p.id, p]));
  const meta = await DB.get('settings', 'meta');
  const weeklyBudget = meta && meta.groceryWeeklyBudget ? meta.groceryWeeklyBudget : null;
  const currentWeekStart = getWeekStart(todayStr());

  const relevant = entries.filter((e) => {
    if (e.type !== 'expense') return false;
    const cat = catById[e.categoryId];
    if (!cat) return false;
    const n = cat.name.toLowerCase();
    return n.includes('groceries') || n.includes('meal kit');
  });

  const byWeek = {};
  relevant.forEach((e) => { const wk = getWeekStart(e.date); (byWeek[wk] = byWeek[wk] || []).push(e); });
  const weeks = Object.keys(byWeek).sort().reverse();

  $main.innerHTML = `
    <div class="back" style="margin-bottom:6px;cursor:pointer" onclick="goMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Food budget</span></div>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:16px">Groceries + Meal Kit, grouped by week (Monday–Sunday)</p>

    <div class="card tight">
      ${weeklyBudget && !foodBudgetEditing ? `
        <div style="display:flex;justify-content:space-between;align-items:center">
          <div>
            <label class="field-label" style="margin-bottom:2px">Weekly budget</label>
            <div style="font-size:19px;font-weight:600;font-family:'Fraunces',serif">${fmtMoney(weeklyBudget)}</div>
          </div>
          <button class="btn" style="width:auto;padding:8px 14px" onclick="editFoodBudget()">Edit</button>
        </div>
      ` : `
        <label class="field-label">Weekly budget</label>
        <div style="display:flex;gap:8px">
          <input type="number" step="0.01" id="groceryBudgetInput" placeholder="No budget set" value="${weeklyBudget || ''}" style="flex:1">
          <button class="btn" style="width:auto;padding:8px 14px" onclick="saveGroceryWeeklyBudget()">Save</button>
        </div>
      `}
    </div>

    ${weeks.length ? collapseAllControls('foodBudgetList') : ''}
    <div id="foodBudgetList">${weeks.length ? weeks.map((wk, i) => {
      const weekEntries = byWeek[wk].sort((a, b) => b.date.localeCompare(a.date));
      const total = weekEntries.reduce((s, e) => s + e.amount, 0);
      const isCurrent = wk === currentWeekStart;
      let budgetLine = '';
      if (weeklyBudget) {
        const diff = weeklyBudget - total;
        const over = diff < 0;
        budgetLine = `<span class="amt ${over ? 'neg' : 'pos'}" style="font-weight:700;font-size:17px;display:block">${over ? fmtMoney(-diff) + ' over' : fmtMoney(diff) + ' left'}</span>`;
      }
      return `
        <div class="section-title" onclick="toggleCollapse(this)" style="cursor:pointer;${weeklyBudget ? 'background:' + (total > weeklyBudget ? 'var(--rose-soft)' : 'var(--sage-soft)') + ';border-radius:12px;padding:18px 16px' : ''}${isCurrent ? ';border:2px solid var(--gold);box-shadow:0 0 0 3px var(--gold-soft)' : ''}">
          <span>${getWeekLabel(wk)}${isCurrent ? ' <span style="background:var(--gold);color:#fff;font-size:10px;font-weight:700;padding:2px 8px;border-radius:999px;text-transform:none;letter-spacing:0;vertical-align:2px;display:inline-block">THIS WEEK</span>' : ''} <i class="ti collapse-chevron ti-chevron-${i===0?'down':'right'}" style="font-size:11px;vertical-align:-1px"></i></span>
          ${weeklyBudget ? `<span style="text-align:right">${budgetLine}<span class="amt" style="display:block;font-size:11px;color:var(--ink-soft);font-weight:400;margin-top:2px;text-transform:none">${fmtMoney(total)} spent</span></span>` : `<span class="amt neg">${fmtMoney(total)}</span>`}
        </div>
        <div class="collapse-body" style="display:${i===0?'block':'none'}">${weekEntries.map((e) => renderEntryRow(e, catById, payeeById, false)).join('')}</div>
      `;
    }).join('') : '<div class="empty-state">No Groceries or Meal Kit expenses logged yet.</div>'}</div>
  `;
}
function editFoodBudget() { foodBudgetEditing = true; renderFoodBudget(); }
async function saveGroceryWeeklyBudget() {
  const val = parseFloat(document.getElementById('groceryBudgetInput').value) || null;
  const meta = (await DB.get('settings', 'meta')) || { id: 'meta' };
  meta.groceryWeeklyBudget = val;
  await DB.put('settings', meta);
  Sync.pushEntry('Meta', { id: 'groceryBudgetFlag', key: 'groceryWeeklyBudget', value: val });
  foodBudgetEditing = false;
  renderFoodBudget();
}
function goMain() { currentView = 'main'; duplicateSource = null; entryRecurringDraft = null; route(); }

// ---------- Finance Reports ----------
let reportsCategoryFilter = []; // array of category IDs; empty = all
let reportsStoreFilter = []; // array of payee IDs; empty = all
let reportsTypeFilter = null;
let reportsDateRange = 'last6'; // thisMonth | last3 | last6 | thisYear | allTime
let reportsExcludedCategoryIds = [];
let reportsIncExpChart = null;
let reportsCatChart = null;

function setReportsType(t) { reportsTypeFilter = reportsTypeFilter === t ? null : t; renderReportsStub(); }
function setReportsDateRange(r) { reportsDateRange = r; renderReportsStub(); }

async function openReportsStoreFilterModal() {
  const payees = (await DB.getAll('payees')).sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:6px">Filter by store</p>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:14px">Pick one or more. Leave all unchecked to show everything.</p>
    <div class="check-list">
      ${payees.map((p) => `<label class="check-row">
        <input type="checkbox" ${reportsStoreFilter.includes(p.id) ? 'checked' : ''} onchange="toggleReportsStoreFilter('${p.id}')">
        <span>${esc(p.name)}</span>
      </label>`).join('')}
    </div>
    <button class="btn btn-primary" style="margin-bottom:8px" onclick="closeModal();renderReportsStub();">Apply</button>
    ${reportsStoreFilter.length ? `<button class="btn" onclick="reportsStoreFilter=[];closeModal();renderReportsStub();">Clear selection</button>` : ''}
  `;
  openModal();
}
function toggleReportsStoreFilter(id) {
  const idx = reportsStoreFilter.indexOf(id);
  if (idx === -1) reportsStoreFilter.push(id); else reportsStoreFilter.splice(idx, 1);
}
async function selectUtilitiesFilter() {
  const payees = await DB.getAll('payees');
  const keywords = ['hydro', 'enbridge', 'water'];
  const matches = payees.filter((p) => keywords.some((k) => p.name.toLowerCase().includes(k)));
  reportsStoreFilter = matches.map((p) => p.id);
  renderReportsStub();
}

async function openReportsCategoryFilterModal() {
  const categories = (await DB.getAll('categories')).filter((c) => !c.hidden).sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:6px">Filter by category</p>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:14px">Pick one or more. Leave all unchecked to show everything.</p>
    <div class="check-list">
      ${categories.map((c) => `<label class="check-row">
        <input type="checkbox" ${reportsCategoryFilter.includes(c.id) ? 'checked' : ''} onchange="toggleReportsCategoryFilter('${c.id}')">
        <span style="color:${categoryColor(c.id)}">${esc(c.name)}</span>
      </label>`).join('')}
    </div>
    <button class="btn btn-primary" style="margin-bottom:8px" onclick="closeModal();renderReportsStub();">Apply</button>
    ${reportsCategoryFilter.length ? `<button class="btn" onclick="reportsCategoryFilter=[];closeModal();renderReportsStub();">Clear selection</button>` : ''}
  `;
  openModal();
}
function toggleReportsCategoryFilter(id) {
  const idx = reportsCategoryFilter.indexOf(id);
  if (idx === -1) reportsCategoryFilter.push(id); else reportsCategoryFilter.splice(idx, 1);
}

// ---------- Shared popup entry list (used by charts, table cells, category rows) ----------
let reportsPopupState = null; // { entries, title, subtitle }
let reportsPopupSortBy = 'date'; // date | amount

function setReportsPopupSort(s) { reportsPopupSortBy = s; renderReportsPopupContent(); }

async function renderReportsPopup(entries, title, subtitle) {
  reportsPopupState = { entries, title, subtitle };
  await renderReportsPopupContent();
  openModal();
}
async function renderReportsPopupContent() {
  const categories = await DB.getAll('categories');
  const payees = await DB.getAll('payees');
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  await loadEntryTagNames();
  const payeeById = Object.fromEntries(payees.map((p) => [p.id, p]));
  const { entries, title, subtitle } = reportsPopupState;
  const sorted = reportsPopupSortBy === 'amount' ? [...entries].sort((a, b) => b.amount - a.amount) : [...entries].sort((a, b) => b.date.localeCompare(a.date));
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:2px">${esc(title)}</p>
    ${subtitle ? `<p style="font-size:12px;color:var(--ink-soft);margin-bottom:10px">${subtitle}</p>` : ''}
    <div class="chip-row" style="margin-bottom:12px">
      <button class="chip ${reportsPopupSortBy==='date'?'active':''}" onclick="setReportsPopupSort('date')">Date</button>
      <button class="chip ${reportsPopupSortBy==='amount'?'active':''}" onclick="setReportsPopupSort('amount')">Amount (highest first)</button>
    </div>
    <div>${sorted.length ? sorted.map((e) => renderEntryRow(e, catById, payeeById, true)).join('') : '<div class="empty-state">No entries.</div>'}</div>
  `;
  modalBackStack = renderReportsPopupContent;
}

async function selectReportsCell(categoryIdOrIds, mk2, displayNameOverride) {
  const categoryIds = Array.isArray(categoryIdOrIds) ? categoryIdOrIds : [categoryIdOrIds];
  const allEntries = await getActiveEntries();
  const categories = await DB.getAll('categories');
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  await loadEntryTagNames();
  const cat = catById[categoryIds[0]] || {};
  const matches = allEntries.filter((e) => categoryIds.includes(e.categoryId) && monthKey(e.date) === mk2);
  const label = new Date(mk2 + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  renderReportsPopup(matches, displayNameOverride || cat.name || '', label);
}

async function selectReportsCategoryAll(categoryIdOrIds, displayNameOverride) {
  const categoryIds = Array.isArray(categoryIdOrIds) ? categoryIdOrIds : [categoryIdOrIds];
  const allEntries = await getActiveEntries();
  const categories = await DB.getAll('categories');
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  await loadEntryTagNames();
  const displayName = displayNameOverride || (catById[categoryIds[0]] ? catById[categoryIds[0]].name : '');
  const { start, end } = getFinanceRangeBoundsForKeys(getReportsMonthKeys(reportsDateRange, allEntries));
  const matches = allEntries.filter((e) => categoryIds.includes(e.categoryId) && e.date >= start && e.date <= end);
  const total = matches.reduce((s, e) => s + e.amount, 0);

  // Same period, one year earlier — a simple, general "vs last year" for any category
  const shiftYear = (d) => { const dt = new Date(d + 'T00:00:00'); dt.setFullYear(dt.getFullYear() - 1); return fmtISO(dt); };
  const lastYearStart = shiftYear(start), lastYearEnd = shiftYear(end);
  const lastYearMatches = allEntries.filter((e) => categoryIds.includes(e.categoryId) && e.date >= lastYearStart && e.date <= lastYearEnd);
  const lastYearTotal = lastYearMatches.reduce((s, e) => s + e.amount, 0);
  const diff = total - lastYearTotal;
  const diffPct = lastYearTotal ? Math.round((diff / lastYearTotal) * 100) : null;
  const compareLine = lastYearTotal || lastYearMatches.length
    ? `Last year same period: ${fmtMoney(lastYearTotal)} <span style="color:${diff<=0?'#0F6E56':'var(--red)'}">(${diff>=0?'+':''}${fmtMoney(diff)}${diffPct!==null?', '+diffPct+'%':''})</span>`
    : `No entries in this category last year for comparison`;

  renderReportsPopup(matches, displayName, `${FINANCE_RANGE_LABELS[reportsDateRange] || 'Selected range'} · ${fmtMoney(total)} total, ${matches.length} entr${matches.length===1?'y':'ies'}<br>${compareLine}`);
}

async function selectReportsChartMonth(mk2, type) {
  const allEntries = await getActiveEntries();
  let entries = allEntries;
  if (reportsCategoryFilter.length) entries = entries.filter((e) => reportsCategoryFilter.includes(e.categoryId));
  if (reportsStoreFilter.length) entries = entries.filter((e) => reportsStoreFilter.includes(e.storeId));
  const matches = entries.filter((e) => monthKey(e.date) === mk2 && e.type === type);
  const label = new Date(mk2 + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  renderReportsPopup(matches, type[0].toUpperCase() + type.slice(1), label);
}

// The Top Categories chart groups spend by NAME (so a category that's been split into
// multiple duplicate IDs at some point still shows as one bar) — but clicking through
// used to only look up a single ID, silently missing any entries whose categoryId
// pointed at a different duplicate of that same name. Now it gathers every ID that
// shares the clicked name, so the popup actually matches what the bar shows.
async function selectReportsChartCategory(categoryName) {
  const categories = await DB.getAll('categories');
  const matchingIds = categories.filter((c) => c.name === categoryName).map((c) => c.id);
  if (!matchingIds.length) return;
  selectReportsCategoryAll(matchingIds);
}

function getFinanceRangeBoundsForKeys(keys) {
  const sorted = [...keys].sort();
  return { start: sorted[0] + '-01', end: fmtISO(new Date(new Date(sorted[sorted.length - 1] + '-01').getFullYear(), new Date(sorted[sorted.length - 1] + '-01').getMonth() + 1, 0)) };
}

function getReportsMonthKeys(range, allEntries) {
  const now = new Date();
  if (range === 'thisMonth') return [monthKey(todayStr())];
  if (range === 'last3' || range === 'last6') {
    const n = range === 'last3' ? 3 : 6;
    const keys = [];
    for (let i = 0; i < n; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    return keys;
  }
  if (range === 'thisYear') {
    const keys = [];
    for (let m = now.getMonth(); m >= 0; m--) keys.push(`${now.getFullYear()}-${String(m + 1).padStart(2, '0')}`);
    return keys;
  }
  // allTime: derive from actual data extent
  if (!allEntries.length) return [monthKey(todayStr())];
  const sorted = [...allEntries].map((e) => monthKey(e.date)).sort();
  const earliest = sorted[0], latest = sorted[sorted.length - 1];
  const keys = [];
  let [y, m] = latest.split('-').map(Number);
  const [ey, em] = earliest.split('-').map(Number);
  while (y > ey || (y === ey && m >= em)) {
    keys.push(`${y}-${String(m).padStart(2, '0')}`);
    m--; if (m === 0) { m = 12; y--; }
  }
  return keys;
}

async function toggleReportsExcludeCategory(catId) {
  const idx = reportsExcludedCategoryIds.indexOf(catId);
  if (idx === -1) reportsExcludedCategoryIds.push(catId); else reportsExcludedCategoryIds.splice(idx, 1);
  renderReportsStub();
}

let reportsView = 'overview'; // overview | table
let reportsInlineSortBy = 'date'; // date | amount

function setReportsView(v) { reportsView = v; renderReportsStub(); }
function setReportsInlineSort(s) { reportsInlineSortBy = s; renderReportsStub(); }
function renderReportsInlineEntries(rangeEntries, catById, payeeById) {
  if (!rangeEntries.length) return '<div class="empty-state">No entries for these categories in this range.</div>';
  if (reportsInlineSortBy === 'amount') {
    const sorted = [...rangeEntries].sort((a, b) => b.amount - a.amount);
    return sorted.map((e) => renderEntryRow(e, catById, payeeById, true)).join('');
  }
  const byMonth = {};
  rangeEntries.slice().sort((a, b) => b.date.localeCompare(a.date)).forEach((e) => { const mk2 = monthKey(e.date); (byMonth[mk2] = byMonth[mk2] || []).push(e); });
  const monthsList = Object.keys(byMonth).sort().reverse();
  return monthsList.map((mk2, i) => `
    ${collapseHeader('month', new Date(mk2+'-01T00:00:00').toLocaleDateString(undefined,{month:'long',year:'numeric'}), netOf(byMonth[mk2]), 0, i===0)}
    <div class="collapse-body" style="display:${i===0?'block':'none'}">${byMonth[mk2].map((e) => renderEntryRow(e, catById, payeeById, true)).join('')}</div>
  `).join('');
}

async function openReportsFiltersModal() {
  const categories = (await DB.getAll('categories')).filter((c) => !c.hidden && !['allowance','personal'].some((ex) => c.name.toLowerCase().includes(ex))).sort((a, b) => a.name.localeCompare(b.name));
  const payees = (await DB.getAll('payees')).sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:14px">Filters</p>

    <label class="field-label">Type</label>
    <div class="chip-row" id="filterTypeChips" style="margin-bottom:14px">
      <button class="chip ${reportsTypeFilter==='expense'?'active':''}" onclick="setReportsTypeInModal('expense')">Expense</button>
      <button class="chip ${reportsTypeFilter==='income'?'active':''}" onclick="setReportsTypeInModal('income')">Income</button>
      <button class="chip ${reportsTypeFilter==='transfer'?'active':''}" onclick="setReportsTypeInModal('transfer')">Transfer</button>
    </div>

    <label class="field-label">Categories</label>
    <div class="check-list" style="max-height:22vh">
      ${categories.map((c) => `<label class="check-row">
        <input type="checkbox" ${reportsCategoryFilter.includes(c.id) ? 'checked' : ''} onchange="toggleReportsCategoryFilter('${c.id}')">
        <span style="color:${categoryColor(c.id)};font-size:13px">${esc(c.name)}</span>
      </label>`).join('')}
    </div>

    <label class="field-label">Stores</label>
    <div style="display:flex;gap:6px;margin-bottom:8px">
      <button class="chip" style="flex:1" onclick="selectUtilitiesFilter();openReportsFiltersModal();"><i class="ti ti-bolt"></i> Utilities</button>
    </div>
    <div class="check-list" style="max-height:22vh">
      ${payees.map((p) => `<label class="check-row">
        <input type="checkbox" ${reportsStoreFilter.includes(p.id) ? 'checked' : ''} onchange="toggleReportsStoreFilter('${p.id}')">
        <span style="font-size:13px">${esc(p.name)}</span>
      </label>`).join('')}
    </div>

    <button class="btn btn-primary" style="margin-bottom:8px" onclick="closeModal();renderReportsStub();">Apply</button>
    ${(reportsCategoryFilter.length || reportsStoreFilter.length || reportsTypeFilter) ? `<button class="btn" onclick="reportsCategoryFilter=[];reportsStoreFilter=[];reportsTypeFilter=null;closeModal();renderReportsStub();">Clear all filters</button>` : ''}
  `;
  openModal();
}
function setReportsTypeInModal(t) {
  reportsTypeFilter = reportsTypeFilter === t ? null : t;
  document.querySelectorAll('#filterTypeChips .chip').forEach((b) => b.classList.remove('active'));
  event.currentTarget.classList.toggle('active', reportsTypeFilter === t);
}

async function renderReportsStub() {
  const allEntries = await getActiveEntries();
  const categories = await DB.getAll('categories');
  const payees = await DB.getAll('payees');
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  await loadEntryTagNames();
  const payeeById = Object.fromEntries(payees.map((p) => [p.id, p]));

  let entries = allEntries;
  if (reportsCategoryFilter.length) entries = entries.filter((e) => reportsCategoryFilter.includes(e.categoryId));
  if (reportsStoreFilter.length) entries = entries.filter((e) => reportsStoreFilter.includes(e.storeId));
  if (reportsTypeFilter) entries = entries.filter((e) => e.type === reportsTypeFilter);
  // Categories flagged "Exclude from family totals" (personal allowances, etc.) are left out of
  // every Reports view too, same as the Finance main screen.
  entries = entries.filter((e) => { const cat = catById[e.categoryId]; return !(cat && cat.excludeFromTotals); });

  const monthKeys = getReportsMonthKeys(reportsDateRange, entries); // newest first already for thisMonth/last3/last6/thisYear/allTime
  const rangeEntries = entries.filter((e) => monthKeys.includes(monthKey(e.date)));

  const chartMonthKeys = [...monthKeys].reverse(); // chronological, follows the selected date range fully
  const monthLabels = chartMonthKeys.map((mk2) => new Date(mk2 + '-01T00:00:00').toLocaleDateString(undefined, { month: 'short', year: '2-digit' }));
  const incomeByMonth = chartMonthKeys.map((mk2) => entries.filter((e) => monthKey(e.date) === mk2 && e.type === 'income').reduce((s, e) => s + e.amount, 0));
  const expenseByMonth = chartMonthKeys.map((mk2) => entries.filter((e) => monthKey(e.date) === mk2 && e.type === 'expense').reduce((s, e) => s + e.amount, 0));
  const netByMonth = chartMonthKeys.map((mk2, i) => incomeByMonth[i] - expenseByMonth[i]);

  // Groceries and Meal Kit are reported together everywhere below, same idea as the Food budget page.
  const groceryCat = categories.find((c) => c.name.toLowerCase().includes('groceries'));
  const mealKitCat = categories.find((c) => c.name.toLowerCase().includes('meal kit'));
  const groupCategoryName = (name) => {
    const n = (name || '').toLowerCase();
    return (groceryCat && mealKitCat && (n.includes('groceries') || n.includes('meal kit'))) ? 'Groceries + Meal Kit' : name;
  };

  const TOP_CATS_EXCLUDE = ['mortgage'];
  const catSpend = {};
  rangeEntries.filter((e) => e.type === 'expense').forEach((e) => {
    const name = groupCategoryName((catById[e.categoryId] || {}).name || 'Other');
    if (TOP_CATS_EXCLUDE.some((ex) => name.toLowerCase().includes(ex))) return;
    catSpend[name] = (catSpend[name] || 0) + e.amount;
  });
  const topCats = Object.entries(catSpend).sort((a, b) => b[1] - a[1]).slice(0, 6);

  // Category x month pivot — Groceries + Meal Kit collapse into one synthetic row (merged.id).
  const GROCERY_MEALKIT_GROUP_ID = '__grocery_mealkit__';
  const rawTableCats = categories.filter((c) => !c.hidden && !reportsExcludedCategoryIds.includes(c.id) && !c.excludeFromTotals);
  let tableCats;
  if (groceryCat && mealKitCat) {
    const merged = { id: GROCERY_MEALKIT_GROUP_ID, name: 'Groceries + Meal Kit', icon: groceryCat.icon, _groupIds: [groceryCat.id, mealKitCat.id] };
    tableCats = [merged, ...rawTableCats.filter((c) => c.id !== groceryCat.id && c.id !== mealKitCat.id)].sort((a, b) => a.name.localeCompare(b.name));
  } else {
    tableCats = rawTableCats.sort((a, b) => a.name.localeCompare(b.name));
  }
  const pivot = {}; // catId (or the merged group id) -> monthKey -> total
  tableCats.forEach((c) => { pivot[c.id] = {}; });
  rangeEntries.forEach((e) => {
    const isGroupMember = groceryCat && mealKitCat && (e.categoryId === groceryCat.id || e.categoryId === mealKitCat.id);
    const targetId = isGroupMember ? GROCERY_MEALKIT_GROUP_ID : e.categoryId;
    if (!pivot[targetId]) return;
    pivot[targetId][monthKey(e.date)] = (pivot[targetId][monthKey(e.date)] || 0) + e.amount;
  });
  const monthColLabels = monthKeys.map((mk2) => new Date(mk2 + '-01T00:00:00').toLocaleDateString(undefined, { month: 'short', year: '2-digit' }));

  const activeFilterCount = reportsCategoryFilter.length + reportsStoreFilter.length + (reportsTypeFilter ? 1 : 0);

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Reports</span></div>

    <button class="btn" style="margin-bottom:14px;text-align:left" onclick="HomebaseReports.open()">
      <i class="ti ti-file-type-pdf"></i> Reports · PDF, email or download
    </button>

    <div class="chip-row">
      <button class="chip ${reportsDateRange==='thisMonth'?'active':''}" onclick="setReportsDateRange('thisMonth')">This month</button>
      <button class="chip ${reportsDateRange==='last3'?'active':''}" onclick="setReportsDateRange('last3')">Last 3 months</button>
      <button class="chip ${reportsDateRange==='last6'?'active':''}" onclick="setReportsDateRange('last6')">Last 6 months</button>
      <button class="chip ${reportsDateRange==='thisYear'?'active':''}" onclick="setReportsDateRange('thisYear')">This year</button>
      <button class="chip ${reportsDateRange==='allTime'?'active':''}" onclick="setReportsDateRange('allTime')">All time</button>
    </div>

    <button class="btn" style="margin-bottom:14px;text-align:left" onclick="openReportsFiltersModal()">
      <i class="ti ti-filter"></i> ${activeFilterCount ? `${activeFilterCount} filter${activeFilterCount===1?'':'s'} active` : 'Filters'}
    </button>

    <div class="btn-toggle-row" style="margin-bottom:14px">
      <button class="btn-toggle ${reportsView==='overview'?'active-neutral':''}" onclick="setReportsView('overview')">Overview</button>
      <button class="btn-toggle ${reportsView==='table'?'active-neutral':''}" onclick="setReportsView('table')">Category table</button>
    </div>

    <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px">
      <button class="btn" style="flex:1 1 45%" onclick="currentView='utilitiesReport';route()"><i class="ti ti-bolt"></i> Utilities</button>
      <button class="btn" style="flex:1 1 45%" onclick="currentView='vehicleReport';route()"><i class="ti ti-car"></i> Vehicles</button>
      <button class="btn" style="flex:1 1 45%" onclick="currentView='transfersReport';route()"><i class="ti ti-arrows-left-right"></i> Transfers</button>
      <button class="btn" style="flex:1 1 45%" onclick="currentView='projectsReport';route()"><i class="ti ti-tools"></i> Projects</button>
    </div>

    ${reportsView === 'overview' ? `
      ${reportsStoreFilter.length > 1 ? `
        <p class="section-label">By store, in range</p>
        <div style="display:grid;grid-template-columns:repeat(${Math.min(reportsStoreFilter.length,3)},1fr);gap:8px;margin-bottom:16px">
          ${reportsStoreFilter.map((sid) => {
            const p = payeeById[sid] || {};
            const total = rangeEntries.filter((e) => e.storeId === sid).reduce((s, e) => s + e.amount, 0);
            return `<div class="stat"><p class="label">${esc(p.name || '')}</p><p class="value" style="font-size:13px">${fmtMoney(total)}</p></div>`;
          }).join('')}
        </div>
      ` : ''}

      <p class="section-label">Income vs expense</p>
      <div style="position:relative;width:100%;height:180px;margin-bottom:20px"><canvas id="reportsIncExpChart"></canvas></div>

      <p class="section-label">Top categories in range</p>
      <div style="position:relative;width:100%;height:${Math.max(100, topCats.length*32)}px;margin-bottom:20px">${topCats.length ? '<canvas id="reportsCatChart"></canvas>' : '<div class="empty-state">No expenses in this range.</div>'}</div>

      ${(() => {
        const budgeted = categories.filter((c) => c.monthlyBudget);
        if (!budgeted.length) return '';
        const monthsWithData = [...new Set(entries.filter((e) => budgeted.some((c) => c.id === e.categoryId)).map((e) => monthKey(e.date)))].sort().reverse().slice(0, 6);
        if (!monthsWithData.length) return '';
        return `
          <p class="section-label">Budget status</p>
          ${monthsWithData.map((mk, mi) => {
            const rows = budgeted.map((c) => {
              const spent = entries.filter((e) => e.categoryId === c.id && monthKey(e.date) === mk && e.type === 'expense').reduce((s, e) => s + e.amount, 0);
              const diff = c.monthlyBudget - spent;
              const over = diff < 0;
              return { name: c.name, budget: c.monthlyBudget, spent, over, diff };
            });
            const overCount = rows.filter((r) => r.over).length;
            const label = new Date(mk + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
            return `
              <div class="section-title" style="cursor:pointer" onclick="toggleCollapse(this)">
                <span>${label} <i class="ti collapse-chevron ti-chevron-${mi===0?'down':'right'}" style="font-size:11px;vertical-align:-1px"></i></span>
                <span style="font-size:12px;color:${overCount ? 'var(--red)' : '#0F6E56'}">${overCount ? overCount + ' over' : 'all under'}</span>
              </div>
              <div class="collapse-body" style="display:${mi===0?'block':'none'}">
                ${rows.map((r) => `
                  <div class="list-row" style="cursor:default;display:block;padding:10px 0">
                    <div style="display:flex;justify-content:space-between;align-items:baseline">
                      <span style="font-size:14px;font-weight:600;color:var(--ink)">${esc(r.name)}</span>
                      <span style="font-size:13px;font-weight:600;color:${r.over?'var(--red)':'#0F6E56'}">${r.over ? fmtMoney(-r.diff)+' over' : fmtMoney(r.diff)+' left'}</span>
                    </div>
                    <p style="font-size:11px;color:var(--ink-soft);margin:2px 0 0">Budget ${fmtMoney(r.budget)} · Spent ${fmtMoney(r.spent)}</p>
                  </div>
                `).join('')}
              </div>
            `;
          }).join('')}
        `;
      })()}
    ` : `
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
        <p class="section-label" style="margin:0">Category by month</p>
        <span style="font-size:11px;color:var(--ink-soft);cursor:pointer" onclick="openReportsCategoryConfig()">Configure</span>
      </div>
      <p style="font-size:11px;color:var(--ink-soft);margin-bottom:8px">Tap a category name for its full range, or a cell for just that month</p>
      <div style="overflow-x:auto;margin-bottom:16px;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:12px">
        <table style="border-collapse:collapse;font-size:12px;white-space:nowrap;width:100%">
          <thead><tr>
            <th style="text-align:left;padding:8px 12px;position:sticky;left:0;background:var(--surface-raised);color:var(--ink-soft);font-weight:600;min-width:120px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">Category</th>
            ${monthColLabels.map((l) => `<th style="text-align:right;padding:8px 12px;color:var(--ink-soft);font-weight:600;min-width:80px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${l}</th>`).join('')}
            <th style="text-align:right;padding:8px 12px;color:var(--ink-soft);font-weight:600;min-width:80px;border-bottom:1px solid var(--line);background:var(--gold-soft)">Avg/mo</th>
          </tr></thead>
          <tbody>
            ${tableCats.map((c) => {
              const monthTotals = monthKeys.map((mk2) => pivot[c.id][mk2] || 0);
              const avg = monthTotals.reduce((s, v) => s + v, 0) / (monthKeys.length || 1);
              return `
              <tr>
                <td onclick="selectReportsCategoryAll(${c._groupIds ? JSON.stringify(c._groupIds).replace(/"/g, "'") : `'${c.id}'`}, '${esc(c.name)}')" style="padding:8px 12px;position:sticky;left:0;background:var(--surface-raised);font-weight:700;color:${categoryColor(c.id)};cursor:pointer;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${esc(c.name)}</td>
                ${monthKeys.map((mk2) => {
                  const val = pivot[c.id][mk2];
                  const overBudget = c.monthlyBudget && val > c.monthlyBudget;
                  return `<td onclick="selectReportsCell(${c._groupIds ? JSON.stringify(c._groupIds).replace(/"/g, "'") : `'${c.id}'`},'${mk2}','${esc(c.name)}')" style="padding:8px 12px;text-align:right;cursor:pointer;color:${overBudget?'var(--red)':(val?'var(--ink)':'var(--line)')};${overBudget?'background:var(--rose-soft);font-weight:600;':''}border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${val ? fmtMoney(val) : '–'}</td>`;
                }).join('')}
                <td style="padding:8px 12px;text-align:right;font-weight:700;color:var(--ink);background:var(--gold-soft);border-bottom:1px solid var(--line)">${fmtMoney(avg)}</td>
              </tr>
            `;
            }).join('')}
          </tbody>
        </table>
      </div>

      ${reportsCategoryFilter.length ? `
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
          <p class="section-label" style="margin:0">Entries for selected categories</p>
        </div>
        <div class="chip-row" style="margin-bottom:12px">
          <button class="chip ${reportsInlineSortBy==='date'?'active':''}" onclick="setReportsInlineSort('date')">Date</button>
          <button class="chip ${reportsInlineSortBy==='amount'?'active':''}" onclick="setReportsInlineSort('amount')">Amount (highest first)</button>
        </div>
        ${reportsInlineSortBy === 'date' ? collapseAllControls('reportsEntriesList') : ''}
        <div id="reportsEntriesList">${renderReportsInlineEntries(rangeEntries, catById, payeeById)}</div>
      ` : ''}
    `}
  `;

  if (reportsView !== 'overview') return; // no charts to draw on the Table tab

  const muted = getComputedStyle(document.documentElement).getPropertyValue('--ink-soft').trim() || '#5B5568';
  if (reportsIncExpChart) reportsIncExpChart.destroy();
  reportsIncExpChart = new Chart(document.getElementById('reportsIncExpChart'), {
    type: 'bar',
    data: { labels: monthLabels, datasets: [
      { label: 'Income', data: incomeByMonth, backgroundColor: '#008300', borderRadius: 4 },
      { label: 'Expense', data: expenseByMonth, backgroundColor: '#C9564F', borderRadius: 4 },
      { label: 'Net', data: netByMonth, type: 'line', borderColor: '#2B2640', backgroundColor: '#2B2640', tension: 0.3, yAxisID: 'y', order: 0, pointRadius: 3 }
    ] },
    options: {
      responsive: true, maintainAspectRatio: false, plugins: { legend: { display: true, position: 'bottom', labels: { color: muted, boxWidth: 12, font: { size: 11 } } } },
      scales: { x: { grid: { display: false } }, y: { ticks: { color: muted } } },
      onClick: (evt, els) => {
        if (!els.length) return;
        if (els[0].datasetIndex === 2) return; // the Net line isn't a real transaction type to drill into
        const type = els[0].datasetIndex === 0 ? 'income' : 'expense';
        selectReportsChartMonth(chartMonthKeys[els[0].index], type);
      }
    }
  });
  if (topCats.length) {
    if (reportsCatChart) reportsCatChart.destroy();
    reportsCatChart = new Chart(document.getElementById('reportsCatChart'), {
      type: 'bar',
      data: { labels: topCats.map((c) => c[0]), datasets: [{ data: topCats.map((c) => c[1]), backgroundColor: '#E3A94E', borderRadius: 4 }] },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
        scales: { x: { ticks: { color: muted } }, y: { grid: { display: false }, ticks: { color: muted } } },
        onClick: (evt, els) => {
          if (!els.length) return;
          selectReportsChartCategory(topCats[els[0].index][0]);
        }
      }
    });
  }
}

// ---------- Utilities year-over-year report ----------
const MONTH_ABBR = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function utilityEntriesFor(allEntries, storeId, year, monthNum) {
  const mk2 = `${year}-${String(monthNum).padStart(2,'0')}`;
  return allEntries.filter((e) => e.storeId === storeId && monthKey(e.date) === mk2);
}

async function renderUtilitiesReport() {
  const allEntries = await getActiveEntries();
  const payees = await DB.getAll('payees');
  const keywords = ['hydro', 'enbridge', 'water'];
  const utilityStores = payees.filter((p) => keywords.some((k) => p.name.toLowerCase().includes(k))).sort((a,b) => a.name.localeCompare(b.name));
  const utilityIds = new Set(utilityStores.map((p) => p.id));
  const relevant = allEntries.filter((e) => utilityIds.has(e.storeId));

  if (!relevant.length) {
    $main.innerHTML = `<div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Utilities</span></div><div class="empty-state">No utility entries yet. Store names matched: Hydro, Enbridge, Water.</div>`;
    return;
  }

  const years = [...new Set(relevant.map((e) => e.date.slice(0,4)))].sort().reverse();
  const yearTotal = (year) => utilityStores.reduce((s, store) => s + MONTH_ABBR.reduce((s2, _, i) => s2 + utilityEntriesFor(relevant, store.id, year, i+1).reduce((s3,e)=>s3+e.amount,0), 0), 0);

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Utilities</span></div>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:16px">Tap a cell for that month, tap a store's name for its full year</p>

    ${years.length > 1 ? `
      <p class="section-label" style="margin-bottom:8px">Total by year</p>
      <div style="position:relative;width:100%;height:160px;margin-bottom:20px"><canvas id="utilitiesYearChart"></canvas></div>
    ` : ''}

    <div style="display:grid;grid-template-columns:repeat(${Math.min(years.length,4)},1fr);gap:8px;margin-bottom:16px">
      ${years.map((year) => `<div class="stat"><p class="label">${year} total</p><p class="value" style="font-size:14px">${fmtMoney(yearTotal(year))}</p></div>`).join('')}
    </div>

    ${years.map((year) => {
      const rowsHtml = utilityStores.map((store) => {
        const cells = MONTH_ABBR.map((_, i) => {
          const matches = utilityEntriesFor(relevant, store.id, year, i + 1);
          const total = matches.reduce((s, e) => s + e.amount, 0);
          return `<td onclick="selectUtilityCell('${store.id}','${year}',${i+1})" style="padding:8px 10px;text-align:right;cursor:pointer;color:${total?'var(--ink)':'var(--line)'};border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${total ? fmtMoney(total) : '–'}</td>`;
        }).join('');
        return `<tr><td onclick="selectUtilityStoreYear('${store.id}','${year}')" style="padding:8px 10px;position:sticky;left:0;background:var(--surface-raised);font-weight:700;cursor:pointer;color:var(--gold);border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${esc(store.name)}</td>${cells}</tr>`;
      }).join('');
      const totalCells = MONTH_ABBR.map((_, i) => {
        const total = utilityStores.reduce((s, store) => s + utilityEntriesFor(relevant, store.id, year, i+1).reduce((s2,e)=>s2+e.amount,0), 0);
        return `<td style="padding:8px 10px;text-align:right;font-weight:700;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${total ? fmtMoney(total) : '–'}</td>`;
      }).join('');
      return `
        <p class="section-label">${year}</p>
        <div style="overflow-x:auto;margin-bottom:20px;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:12px">
          <table style="border-collapse:collapse;font-size:12px;white-space:nowrap;width:100%">
            <thead><tr>
              <th style="text-align:left;padding:8px 10px;position:sticky;left:0;background:var(--surface-raised);color:var(--ink-soft);font-weight:600;min-width:110px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)"></th>
              ${MONTH_ABBR.map((m) => `<th style="text-align:right;padding:8px 10px;color:var(--ink-soft);font-weight:600;min-width:64px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${m}</th>`).join('')}
            </tr></thead>
            <tbody>
              ${rowsHtml}
              <tr style="background:var(--sage-soft)"><td style="padding:8px 10px;position:sticky;left:0;background:var(--sage-soft);font-weight:700;border-right:1px solid var(--line)">Total</td>${totalCells}</tr>
            </tbody>
          </table>
        </div>
      `;
    }).join('')}
  `;

  if (years.length > 1) {
    const muted = getComputedStyle(document.documentElement).getPropertyValue('--ink-soft').trim() || '#5B5568';
    const chronological = [...years].reverse();
    const palette = ['#E3A94E', '#2A78D6', '#C9564F', '#7C9473', '#B5568C'];
    if (window.__utilitiesYearChart) window.__utilitiesYearChart.destroy();
    window.__utilitiesYearChart = new Chart(document.getElementById('utilitiesYearChart'), {
      type: 'bar',
      data: {
        labels: chronological,
        datasets: utilityStores.map((store, i) => ({
          label: store.name,
          data: chronological.map((year) => MONTH_ABBR.reduce((s, _, m) => s + utilityEntriesFor(relevant, store.id, year, m+1).reduce((s2,e)=>s2+e.amount,0), 0)),
          backgroundColor: palette[i % palette.length], borderRadius: 4
        }))
      },
      options: {
        responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: muted, boxWidth: 12, font: { size: 11 } } } },
        scales: { x: { grid: { display: false }, ticks: { color: muted }, stacked: true }, y: { ticks: { color: muted }, stacked: true } }
      }
    });
  }
}
async function selectUtilityStoreYear(storeId, year) {
  const allEntries = await getActiveEntries();
  const payees = await DB.getAll('payees');
  const store = payees.find((p) => p.id === storeId) || {};
  const matches = MONTH_ABBR.flatMap((_, i) => utilityEntriesFor(allEntries, storeId, year, i + 1));
  renderReportsPopup(matches, store.name || '', `${year} — ${fmtMoney(matches.reduce((s,e)=>s+e.amount,0))} total`);
}
async function selectUtilityCell(storeId, year, monthNum) {
  const allEntries = await getActiveEntries();
  const payees = await DB.getAll('payees');
  const store = payees.find((p) => p.id === storeId) || {};
  const matches = utilityEntriesFor(allEntries, storeId, year, monthNum);
  renderReportsPopup(matches, store.name || '', `${MONTH_ABBR[monthNum-1]} ${year}`);
}

// ---------- Finance vehicle cost report ----------
function vehicleEntriesFor(entries, carId, categoryId, mk2) {
  return entries.filter((e) => {
    if (e.categoryId !== categoryId) return false;
    if (mk2 && monthKey(e.date) !== mk2) return false;
    if (e.carSplit && e.carSplit.length) return e.carSplit.some((s) => s.carId === carId);
    return e.carId === carId;
  });
}
function vehicleAmountFor(entries, carId, categoryId, mk2) {
  let total = 0;
  vehicleEntriesFor(entries, carId, categoryId, mk2).forEach((e) => {
    if (e.carSplit && e.carSplit.length) {
      const share = e.carSplit.find((s) => s.carId === carId);
      if (share) total += share.amount;
    } else {
      total += e.amount;
    }
  });
  return total;
}

let vehicleReportRange = '1y'; // 3m | 6m | 1y | 2y | all
function setVehicleReportRange(r) { vehicleReportRange = r; renderFinanceVehicleReport(); }
function vehicleReportRangeBounds(range) {
  const now = new Date();
  if (range === 'all') return { start: '0000-01-01', end: '9999-12-31' };
  const monthsBack = { '3m': 3, '6m': 6, '1y': 12, '2y': 24 }[range] || 12;
  const start = new Date(now.getFullYear(), now.getMonth() - monthsBack + 1, 1);
  return { start: fmtISO(start), end: fmtISO(now) };
}

const VEHICLE_CAR_EXCLUDE = {
  'Gas': ['all cars', 'tesla'],
  'Car maintenance': ['tesla'],
  'Car insurance': ['all cars']
};

async function renderFinanceVehicleReport() {
  const allEntries = await getActiveEntries();
  const categories = await DB.getAll('categories');
  const cars = (await DB.getAll('cars')).sort((a,b) => a.name.localeCompare(b.name));
  const gasCat = categories.find((c) => c.name.toLowerCase() === 'gas');
  const maintCat = categories.find((c) => c.name.toLowerCase().includes('car maintenance'));
  const insCat = categories.find((c) => c.name.toLowerCase().includes('car insurance'));
  const catGroups = [
    { label: 'Gas', cat: gasCat },
    { label: 'Car maintenance', cat: maintCat },
    { label: 'Car insurance', cat: insCat }
  ].filter((g) => g.cat);

  const relevant = allEntries.filter((e) => catGroups.some((g) => e.categoryId === g.cat.id));
  if (!relevant.length || !cars.length) {
    $main.innerHTML = `<div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Vehicles</span></div><div class="empty-state">No Gas / Car Maintenance / Car Insurance entries with a car assigned yet.</div>`;
    return;
  }
  // Newest month first, leftmost — right next to the label column
  const monthKeysList = [...new Set(relevant.map((e) => monthKey(e.date)))].sort().reverse();
  const monthColLabels = monthKeysList.map((mk2) => new Date(mk2+'-01T00:00:00').toLocaleDateString(undefined,{month:'short',year:'numeric'}));

  const allCarsCar = cars.find((c) => c.name.toLowerCase() === 'all cars');
  const realCars = cars.filter((c) => !['all cars', 'tesla'].includes(c.name.toLowerCase()));

  const gasTotalAllTime = gasCat ? relevant.filter((e) => e.categoryId === gasCat.id).reduce((s,e) => s + e.amount, 0) : 0;
  const gasMonthsCount = gasCat ? new Set(relevant.filter((e) => e.categoryId === gasCat.id).map((e) => monthKey(e.date))).size : 0;
  const avgGasPerMonth = gasMonthsCount ? gasTotalAllTime / gasMonthsCount : 0;

  // Per-car gas average, not just one overall number — each car's own total divided by
  // the number of distinct months *that car* actually had a gas entry, so a car you've
  // only owned for 2 months doesn't get diluted by months it wasn't even yours yet.
  const excludeGasNames = VEHICLE_CAR_EXCLUDE['Gas'] || [];
  const gasCarsForAvg = cars.filter((c) => !excludeGasNames.includes(c.name.toLowerCase()));
  const avgGasPerCar = gasCat ? gasCarsForAvg.map((car) => {
    const carGasEntries = relevant.filter((e) => e.categoryId === gasCat.id && e.carId === car.id);
    const months = new Set(carGasEntries.map((e) => monthKey(e.date))).size;
    const total = carGasEntries.reduce((s, e) => s + e.amount, 0);
    return { car, avg: months ? total / months : 0 };
  }).filter((r) => r.avg > 0) : [];

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Vehicles</span></div>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:16px">Tap a cell to see its entries</p>

    ${gasCat ? `<div class="stat" style="margin-bottom:8px"><p class="label">Avg gas / month (all cars combined)</p><p class="value" style="font-size:14px">${fmtMoney(avgGasPerMonth)}</p></div>` : ''}
    ${avgGasPerCar.length ? `<div class="card tight" style="margin-bottom:16px">
      <p class="field-label" style="margin-bottom:6px">Avg gas / month, by car</p>
      ${avgGasPerCar.map((r) => `<div class="list-row" style="cursor:default"><span style="font-size:12px">${esc(r.car.name)}</span><span style="font-size:12px;font-weight:600">${fmtMoney(r.avg)}</span></div>`).join('')}
    </div>` : ''}

    <div style="overflow-x:auto;margin-bottom:20px;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:12px">
      <table style="border-collapse:collapse;font-size:12px;white-space:nowrap;width:100%">
        <thead><tr>
          <th style="text-align:left;padding:8px 10px;position:sticky;left:0;background:var(--surface-raised);color:var(--ink-soft);font-weight:600;min-width:120px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)"></th>
          ${monthColLabels.map((l) => `<th style="text-align:right;padding:8px 10px;color:var(--ink-soft);font-weight:600;min-width:64px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${l}</th>`).join('')}
        </tr></thead>
        <tbody>
          ${catGroups.map((g) => {
            const excludeNames = VEHICLE_CAR_EXCLUDE[g.label] || [];
            const carsForGroup = cars.filter((c) => !excludeNames.includes(c.name.toLowerCase()));
            return `
            <tr style="background:var(--gold-soft)"><td colspan="${monthKeysList.length+1}" style="padding:6px 10px;position:sticky;left:0;background:var(--gold-soft);font-weight:700;border-bottom:1px solid var(--line)">${g.label}</td></tr>
            ${carsForGroup.map((car) => `
              <tr>
                <td style="padding:8px 10px;position:sticky;left:0;background:var(--surface-raised);font-weight:600;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${esc(car.name)}</td>
                ${monthKeysList.map((mk2) => {
                  const val = vehicleAmountFor(relevant, car.id, g.cat.id, mk2);
                  return `<td onclick="selectVehicleCell('${car.id}','${g.cat.id}','${mk2}')" style="padding:8px 10px;text-align:right;cursor:pointer;color:${val?'var(--ink)':'var(--line)'};border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${val ? fmtMoney(val) : '–'}</td>`;
                }).join('')}
              </tr>
            `).join('')}
            <tr style="background:var(--surface)">
              <td style="padding:8px 10px;position:sticky;left:0;background:var(--surface);font-weight:700;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">Total</td>
              ${monthKeysList.map((mk2) => {
                const total = carsForGroup.reduce((s, car) => s + vehicleAmountFor(relevant, car.id, g.cat.id, mk2), 0);
                return `<td style="padding:8px 10px;text-align:right;font-weight:700;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${total ? fmtMoney(total) : '–'}</td>`;
              }).join('')}
            </tr>
          `;
          }).join('')}
        </tbody>
      </table>
    </div>

    ${maintCat ? `
      <p class="section-label" style="margin-bottom:8px">Car maintenance over time</p>
      <div style="position:relative;width:100%;height:220px;margin-bottom:20px"><canvas id="vehicleMaintChart"></canvas></div>
    ` : ''}

    <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
      <p class="section-label" style="margin:0">Cost of ownership</p>
    </div>
    <div class="chip-row" style="margin-bottom:14px">
      <button class="chip ${vehicleReportRange==='3m'?'active':''}" onclick="setVehicleReportRange('3m')">3M</button>
      <button class="chip ${vehicleReportRange==='6m'?'active':''}" onclick="setVehicleReportRange('6m')">6M</button>
      <button class="chip ${vehicleReportRange==='1y'?'active':''}" onclick="setVehicleReportRange('1y')">1Y</button>
      <button class="chip ${vehicleReportRange==='2y'?'active':''}" onclick="setVehicleReportRange('2y')">2Y</button>
      <button class="chip ${vehicleReportRange==='all'?'active':''}" onclick="setVehicleReportRange('all')">All time</button>
    </div>
    ${(() => {
      const { start, end } = vehicleReportRangeBounds(vehicleReportRange);
      const inRange = relevant.filter((e) => e.date >= start && e.date <= end);
      return realCars.map((car) => {
        const gasTotal = gasCat ? vehicleOwnershipAmount(inRange, car.id, gasCat.id, allCarsCar ? allCarsCar.id : null, realCars.length) : 0;
        const maintTotal = maintCat ? vehicleOwnershipAmount(inRange, car.id, maintCat.id, allCarsCar ? allCarsCar.id : null, realCars.length) : 0;
        const insTotal = insCat ? vehicleOwnershipAmount(inRange, car.id, insCat.id, allCarsCar ? allCarsCar.id : null, realCars.length) : 0;
        const maintOnly = maintTotal; // no gas, no insurance
        const withoutGas = maintTotal + insTotal;
        const withGas = withoutGas + gasTotal;
        return `
          <div class="card tight" style="margin-bottom:10px">
            <p style="font-weight:700;margin-bottom:6px">${esc(car.name)}</p>
            <div class="stat-grid">
              <div class="stat" style="cursor:pointer" onclick="selectVehicleOwnershipStat('${car.id}','maint','${vehicleReportRange}')"><p class="label">Maintenance only</p><p class="value" style="font-size:14px">${fmtMoney(maintOnly)}</p></div>
              <div class="stat" style="cursor:pointer" onclick="selectVehicleOwnershipStat('${car.id}','nogas','${vehicleReportRange}')"><p class="label">Without gas</p><p class="value" style="font-size:14px">${fmtMoney(withoutGas)}</p></div>
              <div class="stat" style="cursor:pointer" onclick="selectVehicleOwnershipStat('${car.id}','withgas','${vehicleReportRange}')"><p class="label">With gas</p><p class="value" style="font-size:14px">${fmtMoney(withGas)}</p></div>
            </div>
          </div>
        `;
      }).join('');
    })()}
  `;

  // Car maintenance over time — one line per car
  if (maintCat) {
    const months = [...new Set(relevant.filter((e) => e.categoryId === maintCat.id).map((e) => monthKey(e.date)))].sort();
    const labels = months.map((mk2) => new Date(mk2+'-01T00:00:00').toLocaleDateString(undefined,{month:'short',year:'numeric'}));
    const excludeMaintNames = [...(VEHICLE_CAR_EXCLUDE['Car maintenance'] || []), 'all cars']; // "All Cars" is a synthetic bucket, not a real vehicle — doesn't belong in a per-car breakdown
    const maintCars = cars.filter((c) => !excludeMaintNames.includes(c.name.toLowerCase()));
    const palette = ['#E3A94E', '#2A78D6', '#C9564F', '#7C9473', '#B5568C', '#D4783F'];
    const datasets = maintCars.map((car, i) => ({
      label: car.name,
      data: months.map((mk2) => vehicleAmountFor(relevant, car.id, maintCat.id, mk2) || 0),
      backgroundColor: palette[i % palette.length],
      borderRadius: 4
    })).filter((ds) => ds.data.some((v) => v > 0));
    if (datasets.length) {
      const muted = getComputedStyle(document.documentElement).getPropertyValue('--ink-soft').trim() || '#5B5568';
      if (window.__vehicleMaintChart) window.__vehicleMaintChart.destroy();
      window.__vehicleMaintChart = new Chart(document.getElementById('vehicleMaintChart'), {
        type: 'bar',
        data: { labels, datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom', labels: { color: muted, boxWidth: 12, font: { size: 11 } } } },
          scales: { x: { grid: { display: false }, ticks: { color: muted, font: { size: 10 } } }, y: { ticks: { color: muted } } }
        }
      });
    }
  }
}
// Cost-of-ownership specific: a car's own entries, plus an even share of any entry
// tagged to "All Cars" (since that cost genuinely applies to all real cars, split evenly).
// Same matching logic as vehicleOwnershipAmount, but returns the actual entries
// instead of a sum — used so tapping a cost-of-ownership stat can show what it's made of.
function vehicleOwnershipEntries(entries, carId, categoryIds, allCarsId) {
  return entries.filter((e) => {
    if (!categoryIds.includes(e.categoryId)) return false;
    if (e.carSplit && e.carSplit.length) return e.carSplit.some((s) => s.carId === carId || (allCarsId && s.carId === allCarsId));
    return e.carId === carId || (allCarsId && e.carId === allCarsId);
  });
}
async function selectVehicleOwnershipStat(carId, statType, range) {
  const cars = await DB.getAll('cars');
  const car = cars.find((c) => c.id === carId) || {};
  const categories = await DB.getAll('categories');
  const gasCat = categories.find((c) => c.name === 'Gas');
  const maintCat = categories.find((c) => c.name === 'Car maintenance');
  const insCat = categories.find((c) => c.name === 'Car insurance');
  const catIds = statType === 'maint' ? [maintCat && maintCat.id].filter(Boolean)
    : statType === 'nogas' ? [maintCat && maintCat.id, insCat && insCat.id].filter(Boolean)
    : [maintCat && maintCat.id, insCat && insCat.id, gasCat && gasCat.id].filter(Boolean);
  const allEntries = await getActiveEntries();
  const allCarsCar = cars.find((c) => c.name.toLowerCase() === 'all cars');
  const { start, end } = vehicleReportRangeBounds(range);
  const inRange = allEntries.filter((e) => e.date >= start && e.date <= end);
  const matches = vehicleOwnershipEntries(inRange, carId, catIds, allCarsCar ? allCarsCar.id : null);
  const label = statType === 'maint' ? 'Maintenance only' : statType === 'nogas' ? 'Without gas' : 'With gas';
  const rangeLabels = { '3m': 'Last 3 months', '6m': 'Last 6 months', '1y': 'Last year', '2y': 'Last 2 years', 'all': 'All time' };
  renderReportsPopup(matches, car.name || '', `${label} · ${rangeLabels[range] || range}${allCarsCar ? ' (includes a share of any "All Cars" entries)' : ''}`);
}
function vehicleOwnershipAmount(entries, carId, categoryId, allCarsId, realCarsCount) {
  let total = 0;
  entries.forEach((e) => {
    if (e.categoryId !== categoryId) return;
    if (e.carSplit && e.carSplit.length) {
      const share = e.carSplit.find((s) => s.carId === carId);
      if (share) total += share.amount;
      if (allCarsId) {
        const allShare = e.carSplit.find((s) => s.carId === allCarsId);
        if (allShare) total += allShare.amount / realCarsCount;
      }
    } else if (e.carId === carId) {
      total += e.amount;
    } else if (allCarsId && e.carId === allCarsId) {
      total += e.amount / realCarsCount;
    }
  });
  return total;
}
async function selectVehicleCell(carId, categoryId, mk2) {
  const allEntries = await getActiveEntries();
  const cars = await DB.getAll('cars');
  const categories = await DB.getAll('categories');
  const car = cars.find((c) => c.id === carId) || {};
  const cat = categories.find((c) => c.id === categoryId) || {};
  const matches = vehicleEntriesFor(allEntries, carId, categoryId, mk2);
  const label = new Date(mk2+'-01T00:00:00').toLocaleDateString(undefined,{month:'long',year:'numeric'});
  renderReportsPopup(matches, `${car.name} · ${cat.name}`, label);
}

// ---------- Transfers report ----------
// ---------- Projects by year report ----------
async function renderProjectsReport() {
  const allEntries = await getActiveEntries();
  const projects = await DB.getAll('projects');
  const projectById = Object.fromEntries(projects.map((p) => [p.id, p]));
  const relevant = allEntries.filter((e) => e.projectId && e.type === 'expense');

  if (!relevant.length) {
    $main.innerHTML = `<div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Projects</span></div><div class="empty-state">No expenses tagged to a project yet.</div>`;
    return;
  }

  const years = [...new Set(relevant.map((e) => e.date.slice(0, 4)))].sort().reverse();
  const projectIds = [...new Set(relevant.map((e) => e.projectId))];
  // Previously this silently dropped any projectId that didn't match a *current* project
  // record (e.g. a project that got deleted or recreated with a new ID since) — meaning
  // real spending data could disappear from the table with no indication why. Now it
  // shows those under "Unknown project" instead, so nothing is hidden, and it's obvious
  // if that's actually what's happening.
  const projectsUsed = projectIds.map((id) => projectById[id] || { id, name: 'Unknown project (was this one deleted or recreated?)' }).sort((a, b) => a.name.localeCompare(b.name));

  const amountFor = (projectId, year) => relevant.filter((e) => e.projectId === projectId && e.date.slice(0, 4) === year).reduce((s, e) => s + e.amount, 0);

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Projects</span></div>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:16px">Tap a cell to see its entries</p>

    <p class="section-label" style="margin-bottom:8px">By year</p>
    <div style="position:relative;width:100%;height:${Math.max(160, projectsUsed.length * years.length * 10)}px;margin-bottom:20px"><canvas id="projectsYearChart"></canvas></div>

    <div style="overflow-x:auto;margin-bottom:20px;-webkit-overflow-scrolling:touch;border:1px solid var(--line);border-radius:12px">
      <table style="border-collapse:collapse;font-size:12px;white-space:nowrap;width:100%">
        <thead><tr>
          <th style="text-align:left;padding:8px 12px;position:sticky;left:0;background:var(--surface-raised);color:var(--ink-soft);font-weight:600;min-width:120px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">Project</th>
          ${years.map((y) => `<th style="text-align:right;padding:8px 12px;color:var(--ink-soft);font-weight:600;min-width:80px;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${y}</th>`).join('')}
        </tr></thead>
        <tbody>
          ${projectsUsed.map((p) => `
            <tr>
              <td style="padding:8px 12px;position:sticky;left:0;background:var(--surface-raised);font-weight:700;color:var(--gold);border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${esc(p.name)}</td>
              ${years.map((y) => {
                const val = amountFor(p.id, y);
                return `<td onclick="selectProjectYearCell('${p.id}','${y}')" style="padding:8px 12px;text-align:right;cursor:pointer;color:${val?'var(--ink)':'var(--line)'};border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${val ? fmtMoney(val) : '–'}</td>`;
              }).join('')}
            </tr>
          `).join('')}
          <tr style="background:var(--surface)">
            <td style="padding:8px 12px;position:sticky;left:0;background:var(--surface);font-weight:700;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">Total</td>
            ${years.map((y) => {
              const total = projectsUsed.reduce((s, p) => s + amountFor(p.id, y), 0);
              return `<td style="padding:8px 12px;text-align:right;font-weight:700;border-bottom:1px solid var(--line);border-right:1px solid var(--line)">${total ? fmtMoney(total) : '–'}</td>`;
            }).join('')}
          </tr>
        </tbody>
      </table>
    </div>
  `;

  const muted = getComputedStyle(document.documentElement).getPropertyValue('--ink-soft').trim() || '#5B5568';
  const palette = ['#E3A94E', '#2A78D6', '#C9564F', '#7C9473', '#B5568C', '#D4783F'];
  if (window.__projectsYearChart) window.__projectsYearChart.destroy();
  window.__projectsYearChart = new Chart(document.getElementById('projectsYearChart'), {
    type: 'bar',
    data: {
      labels: projectsUsed.map((p) => p.name),
      datasets: years.map((y, i) => ({ label: y, data: projectsUsed.map((p) => amountFor(p.id, y)), backgroundColor: palette[i % palette.length], borderRadius: 4 }))
    },
    options: {
      indexAxis: 'y', responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { color: muted, boxWidth: 12, font: { size: 11 } } } },
      scales: { x: { ticks: { color: muted } }, y: { grid: { display: false }, ticks: { color: muted, font: { size: 10 } } } }
    }
  });
}
async function selectProjectYearCell(projectId, year) {
  const allEntries = await getActiveEntries();
  const projects = await DB.getAll('projects');
  const p = projects.find((x) => x.id === projectId) || {};
  const matches = allEntries.filter((e) => e.projectId === projectId && e.date.slice(0, 4) === year);
  renderReportsPopup(matches, p.name || '', year);
}

async function renderTransfersReport() {
  const allEntries = await getActiveEntries();
  const categories = await DB.getAll('categories');
  const payees = await DB.getAll('payees');
  const catById = Object.fromEntries(categories.map((c) => [c.id, c]));
  await loadEntryTagNames();
  const payeeById = Object.fromEntries(payees.map((p) => [p.id, p]));
  const transfers = allEntries.filter((e) => e.type === 'transfer');

  if (!transfers.length) {
    $main.innerHTML = `<div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Transfers</span></div><div class="empty-state">No transfer entries yet.</div>`;
    return;
  }

  const totalIn = transfers.filter((e) => e.transferDirection === 'in').reduce((s, e) => s + e.amount, 0);
  const totalOut = transfers.filter((e) => e.transferDirection !== 'in').reduce((s, e) => s + e.amount, 0);

  const byCategory = {};
  transfers.forEach((e) => {
    const cid = e.categoryId;
    byCategory[cid] = byCategory[cid] || { in: 0, out: 0 };
    if (e.transferDirection === 'in') byCategory[cid].in += e.amount; else byCategory[cid].out += e.amount;
  });
  const catRows = Object.entries(byCategory).sort((a, b) => (catById[a[0]]||{}).name?.localeCompare((catById[b[0]]||{}).name) || 0);

  const byMonth = {};
  transfers.slice().sort((a,b) => b.date.localeCompare(a.date)).forEach((e) => { const mk = monthKey(e.date); (byMonth[mk] = byMonth[mk] || []).push(e); });
  const months = Object.keys(byMonth).sort().reverse();

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="currentView='reports';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Transfers</span></div>
    <div class="stat-grid">
      <div class="stat" style="background:var(--sage-soft)"><p class="label">In</p><p class="value" style="color:#0F6E56">${fmtMoney(totalIn)}</p></div>
      <div class="stat" style="background:var(--rose-soft)"><p class="label">Out</p><p class="value" style="color:var(--red)">${fmtMoney(totalOut)}</p></div>
    </div>
    <p class="section-label">By category</p>
    ${catRows.map(([cid, v]) => `
      <div class="list-row" onclick="selectReportsCategoryTransfers('${cid}')">
        <span style="color:${categoryColor(cid)};font-weight:700">${esc((catById[cid]||{}).name || 'Unknown')}</span>
        <span style="font-size:12px"><span style="color:#0F6E56">+${fmtMoney(v.in)}</span> · <span style="color:var(--red)">-${fmtMoney(v.out)}</span></span>
      </div>
    `).join('')}

    <p class="section-label" style="margin-top:16px">All transfers</p>
    ${months.map((mk, i) => {
      const monthNet = byMonth[mk].reduce((s, e) => s + (e.transferDirection === 'in' ? e.amount : -e.amount), 0);
      return `
      ${collapseHeader('month', new Date(mk+'-01T00:00:00').toLocaleDateString(undefined,{month:'long',year:'numeric'}), monthNet, 0, i===0)}
      <div class="collapse-body" style="display:${i===0?'block':'none'}">${byMonth[mk].map((e) => renderEntryRow(e, catById, payeeById, true)).join('')}</div>
    `;
    }).join('')}
  `;
}
async function selectReportsCategoryTransfers(categoryId) {
  const allEntries = await getActiveEntries();
  const matches = allEntries.filter((e) => e.type === 'transfer' && e.categoryId === categoryId);
  const categories = await DB.getAll('categories');
  const cat = categories.find((c) => c.id === categoryId) || {};
  renderReportsPopup(matches, cat.name || '', `${matches.length} entr${matches.length===1?'y':'ies'}`);
}

async function openReportsCategoryConfig() {
  const categories = (await DB.getAll('categories')).filter((c) => !c.hidden && !['allowance','personal'].some((ex) => c.name.toLowerCase().includes(ex))).sort((a, b) => a.name.localeCompare(b.name));
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:6px">Table categories</p>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:14px">Uncheck any category to remove it from the table above.</p>
    <div class="check-list" style="max-height:50vh">
      ${categories.map((c) => `<label class="check-row">
        <input type="checkbox" ${reportsExcludedCategoryIds.includes(c.id) ? '' : 'checked'} onchange="toggleReportsExcludeCategory('${c.id}')">
        <span style="color:${categoryColor(c.id)}">${esc(c.name)}</span>
      </label>`).join('')}
    </div>
    <button class="btn btn-primary" onclick="closeModal()">Done</button>
  `;
  openModal();
}

// ---------- Add / Edit Entry ----------
let currentEntryId = null;
function openEntryDetail(id) {
  currentEntryId = id;
  renderEntryDetail().then(() => {
    // Mark the row whose details are showing in the side panel
    document.querySelectorAll('.entry-row.is-open').forEach((r) => r.classList.remove('is-open'));
    if (detailPanelMode === 'sheet') {
      const row = document.querySelector(`.entry-row[data-entry-id="${id}"]`);
      if (row) row.classList.add('is-open');
    }
  });
}

let modalBackStack = null;
function openModal() { document.getElementById('modalOverlay').style.display = 'flex'; }
function closeModal() { document.getElementById('modalOverlay').style.display = 'none'; document.getElementById('modalSheet').innerHTML = ''; modalBackStack = null; if (detailPanelMode === 'sheet') hideDetailPanel(); }

async function renderEntryDetail() {
  const entry = await DB.get('entries', currentEntryId);
  if (!entry) return;
  const categories = await DB.getAll('categories');
  const payees = await DB.getAll('payees');
  const cars = await DB.getAll('cars');
  const projects = await DB.getAll('projects');
  const cat = categories.find((c) => c.id === entry.categoryId) || {};
  const payee = payees.find((p) => p.id === entry.storeId) || {};
  const car = entry.carId ? cars.find((c) => c.id === entry.carId) : null;
  const project = entry.projectId ? projects.find((p) => p.id === entry.projectId) : null;
  const debt = entry.debtId ? await DB.get('debts', entry.debtId) : null;
  const debtLabel = entry.debtId ? (debt ? debt.name + (debt.last4 ? ' ••' + debt.last4 : '') : (entry.debtName || 'Deleted debt')) : '';
  // The bill this entry counts toward (chip that opens it), or a way to start one.
  const billLink = typeof billForEntry === 'function' ? await billForEntry(entry) : null;
  const canTrackBill = !billLink && entry.type === 'expense' && typeof trackEntryAsBill === 'function';
  const isRefund = entry.type === 'expense' && entry.amount < 0;
  const isNeg = entry.type === 'expense' && !isRefund;
  const valClass = entry.type === 'transfer' ? '' : (isNeg ? 'neg' : 'pos');
  const detailSign = isRefund ? '+' : (entry.type === 'expense' ? '-' : (entry.type === 'income' ? '+' : ''));
  const detailAmount = Math.abs(entry.amount);

  // Desktop side panel: amount first and big, then category, the store card (logo,
  // name, date), description and the receipt filling the rest. The phone keeps the
  // sheet below.
  if (isWideLayout() && !modalBackStack) {
    const kind = isRefund ? { label: 'Refund', cls: 'pos', icon: 'ti-arrow-back-up' }
      : entry.type === 'income' ? { label: 'Income', cls: 'pos', icon: 'ti-arrow-up-right' }
      : entry.type === 'transfer' ? { label: entry.transferDirection === 'in' ? 'Transfer in' : 'Transfer out', cls: 'transfer', icon: 'ti-arrows-left-right' }
      : { label: 'Expense', cls: 'neg', icon: 'ti-arrow-down-right' };
    const sign = entry.type === 'transfer' ? (entry.transferDirection === 'in' ? '+' : '-') : detailSign;
    const logo = payeeLogoUrl(payee);
    const color = categoryColor(entry.categoryId);
    const extraRows = [
      car ? ['Car', car.name] : null,
      entry.carName && !car ? ['Cars', entry.carName] : null,
      project ? ['Project', project.name] : null,
      debtLabel ? ['Debt', debtLabel] : null
    ].filter(Boolean);
    const receipt = entry.receiptLink && entry.receiptLink.url ? entry.receiptLink : null;
    const receiptOpen = receipt ? (receipt.viewUrl || receipt.url) : '';
    document.getElementById('modalSheet').innerHTML = `
      <div class="pd">
        <span class="pd-kind ${kind.cls}"><i class="ti ${kind.icon}"></i> ${kind.label}</span>
        <p class="pd-amount ${kind.cls}">${sign}${fmtMoney(detailAmount)}</p>
        <div class="pd-chips">
          ${cat.name ? `<span class="pd-chip" style="background:${color}22;color:${color}"><i class="ti ${cat.icon || 'ti-tag'}"></i> ${esc(cat.name)}</span>` : ''}
          ${entry.recurringId ? `<span class="pd-chip pd-chip-plain"><i class="ti ti-repeat"></i> Recurring</span>` : ''}
          ${billLink ? `<button type="button" class="pd-chip pd-chip-bill" onclick="openBill('${billLink.id}')"><i class="ti ti-file-invoice"></i> ${esc(billLink.name)} bill <i class="ti ti-chevron-right"></i></button>` : ''}
        </div>
        <div class="pd-store">
          <span class="pd-logo">${logo ? `<img src="${logo}" alt="">` : `<i class="ti ${cat.icon || 'ti-building-store'}"></i>`}</span>
          <div style="min-width:0">
            <p class="pd-store-name">${esc(payee.name || cat.name || 'Entry')}</p>
            <p class="pd-store-date">${new Date(entry.date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p>
          </div>
        </div>
        ${entry.description ? `<p class="pd-desc"><span>Description:</span> ${esc(entry.description)}</p>` : ''}
        ${extraRows.map(([k, v]) => `<p class="pd-desc"><span>${k}:</span> ${esc(v)}</p>`).join('')}
        ${receipt ? `
          <div class="pd-receipt-head"><span>Receipt</span><a href="${receiptOpen}" target="_blank" rel="noopener"${receipt.isImage ? ' data-hb-image="1"' : ''}>${receipt.isImage ? 'Open full size' : 'Open'} <i class="ti ti-external-link"></i></a></div>
          ${receipt.isImage
            ? `<a class="pd-receipt" href="${receiptOpen}" target="_blank" rel="noopener"><img src="${receipt.url}" alt="Receipt"></a>`
            : `<a class="pd-receipt-file" href="${receiptOpen}" target="_blank" rel="noopener"><i class="ti ti-file-text"></i> View receipt</a>`}
        ` : ''}
        <div class="pd-actions">
          <button class="btn btn-primary" onclick="editEntry()"><i class="ti ti-edit"></i> Edit</button>
          <button class="btn" onclick="duplicateEntry()"><i class="ti ti-copy"></i> Duplicate</button>
          <button class="btn pd-delete" onclick="deleteEntry()" aria-label="Delete entry" title="Delete"><i class="ti ti-trash"></i></button>
        </div>
        ${canTrackBill ? `<button class="btn" style="margin-top:8px;font-size:13px" onclick="trackEntryAsBill('${entry.id}')"><i class="ti ti-file-invoice"></i> Track as a bill</button>` : ''}
        <p class="pd-sync ${entry.synced ? 'ok' : 'pending'}"><i class="ti ${entry.synced ? 'ti-check' : 'ti-clock'}"></i> ${entry.synced ? 'Synced' : 'Waiting to sync'}</p>
      </div>
    `;
    openDetail();
    return;
  }

  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    ${payeeLogoUrl(payee) ? `
      <div style="width:76px;height:76px;border-radius:18px;overflow:hidden;margin:0 auto 14px;box-shadow:var(--shadow)">
        <img src="${payeeLogoUrl(payee)}" style="width:100%;height:100%;object-fit:contain;background:var(--surface-raised)">
      </div>
    ` : ''}
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px">
        <div style="display:flex;align-items:center;gap:10px">
          ${!payeeLogoUrl(payee) ? `<div class="entry-icon" style="width:36px;height:36px"><i class="ti ${cat.icon || 'ti-tag'}" style="color:var(--ink-soft);font-size:18px"></i></div>` : ''}
          <div>
            <p style="font-size:16px;font-weight:600;margin:0">${esc(payee.name || cat.name || 'Entry')}</p>
            <p style="font-size:12px;color:var(--ink-soft);margin:2px 0 0">${esc(cat.name || '')}</p>
          </div>
        </div>
        <span class="entry-value ${valClass}" style="font-size:20px">${detailSign}${fmtMoney(detailAmount)}</span>
      </div>
      <div class="divider"></div>
      <div class="list-row" style="cursor:default"><span style="color:var(--ink-soft);font-size:12px">Date</span><span style="font-size:12px">${fmtDate(entry.date)}</span></div>
      <div class="list-row" style="cursor:default"><span style="color:var(--ink-soft);font-size:12px">Type</span><span style="font-size:12px;text-transform:capitalize">${entry.type}${entry.type === 'transfer' ? (entry.transferDirection === 'in' ? ' (in)' : ' (out)') : ''}</span></div>
      ${entry.description ? `<div class="list-row" style="cursor:default"><span style="color:var(--ink-soft);font-size:12px">Description</span><span style="font-size:12px;text-align:right;max-width:60%">${esc(entry.description)}</span></div>` : ''}
      ${car ? `<div class="list-row" style="cursor:default"><span style="color:var(--ink-soft);font-size:12px">Car</span><span style="font-size:12px">${esc(car.name)}</span></div>` : ''}
      ${entry.carName && !car ? `<div class="list-row" style="cursor:default"><span style="color:var(--ink-soft);font-size:12px">Cars</span><span style="font-size:12px">${esc(entry.carName)}</span></div>` : ''}
      ${project ? `<div class="list-row" style="cursor:default"><span style="color:var(--ink-soft);font-size:12px">Project</span><span style="font-size:12px">${esc(project.name)}</span></div>` : ''}
      ${debtLabel ? `<div class="list-row" ${debt ? `onclick="closeModal();debtCurrentId='${entry.debtId}';goTab('debts','debtDetail')"` : 'style="cursor:default"'}><span style="color:var(--ink-soft);font-size:12px">Debt</span><span style="font-size:12px">${esc(debtLabel)}${debt ? ' <i class="ti ti-chevron-right"></i>' : ''}</span></div>` : ''}
      ${billLink ? `<div class="list-row" onclick="openBill('${billLink.id}')"><span style="color:var(--ink-soft);font-size:12px">Bill</span><span class="pd-chip pd-chip-bill" style="font-size:12px"><i class="ti ti-file-invoice"></i> ${esc(billLink.name)} bill <i class="ti ti-chevron-right"></i></span></div>` : ''}
      <div class="list-row" style="cursor:default"><span style="color:var(--ink-soft);font-size:12px">Synced</span><span style="font-size:12px">${entry.synced ? 'Yes' : 'Pending'}</span></div>
    </div>
    ${renderLinkPreview(entry.receiptLink, 'Receipt')}

    <button class="btn" style="margin-bottom:10px" onclick="editEntry()"><i class="ti ti-edit"></i> Edit</button>
    <button class="btn" style="margin-bottom:10px" onclick="duplicateEntry()"><i class="ti ti-copy"></i> Duplicate</button>
    ${canTrackBill ? `<button class="btn" style="margin-bottom:10px" onclick="trackEntryAsBill('${entry.id}')"><i class="ti ti-file-invoice"></i> Track as a bill</button>` : ''}
    <button class="btn" style="background:var(--red-soft);color:var(--red);border-color:var(--red);margin-bottom:10px" onclick="deleteEntry()"><i class="ti ti-trash"></i> Delete</button>
    <button class="btn" onclick="if(modalBackStack){modalBackStack();}else{closeModal();}">${modalBackStack ? 'Back' : 'Close'}</button>
  `;
  openDetail();
}

// Shared across Finance receipts, Jazz photos, Vehicle photos, Garage receipts.
// Real images (jpg/png/etc) show as an actual inline thumbnail you can tap to open
// full-size; everything else (PDFs, etc) shows as a plain "View" link instead,
// since those can't be embedded as an <img>.
function renderLinkPreview(link, label) {
  if (!link || !link.url) return '';
  const openUrl = link.viewUrl || link.url;
  if (link.isImage) {
    return `<div class="card tight" style="margin-top:10px"><p class="field-label" style="margin-bottom:8px">${esc(label)}</p><a href="${openUrl}" target="_blank" rel="noopener"><img src="${link.url}" style="width:100%;border-radius:10px;display:block"></a></div>`;
  }
  return `<div class="card tight" style="margin-top:10px;display:flex;justify-content:space-between;align-items:center"><span class="field-label" style="margin:0">${esc(label)}</span><a href="${openUrl}" target="_blank" rel="noopener" class="btn" style="width:auto;padding:8px 14px;text-decoration:none"><i class="ti ti-external-link"></i> View</a></div>`;
}
function renderLinkPreviewList(links, label) {
  if (!links || !links.length) return '';
  return links.map((l, i) => renderLinkPreview(l, links.length > 1 ? `${label} ${i + 1}` : label)).join('');
}

// ---------- In-app photo & PDF viewer ----------
// Tapping a Drive photo or PDF used to open Drive's own file page in a separate browser
// window — and Drive's page asks "which Google account?" whenever the browser has more
// than one signed in (or none), every single time. Now every Drive file link in the app
// opens HERE instead, so nothing ever asks:
//   • photos load full-size from Drive's thumbnail address (the same one the in-app
//     thumbnails already use), which serves link-shared files without any account check;
//   • PDFs show in Drive's embeddable preview, which likewise needs no account for
//     link-shared files.
// "Open in Drive" is still offered, with authuser= set to the account signed in to
// Homebase so Drive opens straight in that account instead of asking.
// Works by intercepting clicks on Drive file links app-wide, so no individual screen
// needed changing — and old-format saved links are handled too (the file ID is the same).
const MediaViewer = {
  _el: null,
  _pushedHistory: false,
  _ignoreNextPop: false,
  _z: { scale: 1, x: 0, y: 0 },

  fileIdFromUrl(url) {
    if (!url || !/^https:\/\/(drive|docs)\.google\.com\//.test(url)) return null;
    const m = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    return m ? m[1] : null;
  },

  driveUrl(fileId) {
    const email = (typeof Auth !== 'undefined' && Auth.email) ? Auth.email : '';
    return `https://drive.google.com/file/d/${fileId}/view` + (email ? `?authuser=${encodeURIComponent(email)}` : '');
  },

  open(fileId, isImage, label) {
    // Already showing something (rare — e.g. a link tapped through the viewer)? Swap the
    // content but keep the one history entry, so back still closes it in one press.
    const keepHistory = this._pushedHistory;
    if (this._el) this._teardown();
    const el = document.createElement('div');
    el.className = 'mv';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', isImage ? 'Photo' : 'PDF');
    el.innerHTML = `
      <div class="mv-top">
        <span class="mv-label"></span>
        <button class="mv-close" aria-label="Close"><i class="ti ti-x"></i></button>
      </div>
      <div class="mv-stage ${isImage ? 'mv-stage-img' : 'mv-stage-pdf'}">
        <div class="mv-loading"><i class="ti ti-loader-2"></i></div>
      </div>
      ${isImage ? '<p class="mv-hint">Pinch or double-tap to zoom · swipe down to close</p>' : ''}
      <div class="mv-bottom">
        <a class="mv-drive" href="${this.driveUrl(fileId)}" target="_blank" rel="noopener" data-hb-passthrough="1"><i class="ti ti-external-link"></i> Open in Drive</a>
      </div>`;
    el.querySelector('.mv-label').textContent = label || (isImage ? 'Photo' : 'PDF');
    el.querySelector('.mv-close').onclick = () => this.close();
    document.body.appendChild(el);
    document.body.classList.add('mv-open');
    this._el = el;

    const stage = el.querySelector('.mv-stage');
    if (isImage) {
      const img = new Image();
      img.className = 'mv-img';
      img.alt = label || 'Photo';
      img.draggable = false;
      img.onload = () => { const l = stage.querySelector('.mv-loading'); if (l) l.remove(); };
      // If the full-size image can't be served (very old upload, odd format), fall back
      // to Drive's preview — still in the app, still no account prompt.
      img.onerror = () => { stage.className = 'mv-stage mv-stage-pdf'; this._showPreview(stage, fileId); const h = el.querySelector('.mv-hint'); if (h) h.remove(); };
      img.src = `https://drive.google.com/thumbnail?id=${fileId}&sz=w2000`;
      stage.appendChild(img);
      this._z = { scale: 1, x: 0, y: 0 };
      this._bindGestures(stage, img);
    } else {
      this._showPreview(stage, fileId);
    }

    // Back button closes the viewer instead of leaving the screen.
    if (keepHistory) { this._pushedHistory = true; }
    else try { history.pushState(Object.assign({}, history.state || {}, { hbViewer: 1 }), ''); this._pushedHistory = true; } catch (e) { this._pushedHistory = false; }
    this._onKey = (e) => { if (e.key === 'Escape') this.close(); };
    document.addEventListener('keydown', this._onKey);
  },

  _showPreview(stage, fileId) {
    const frame = document.createElement('iframe');
    frame.className = 'mv-frame';
    frame.src = `https://drive.google.com/file/d/${fileId}/preview`;
    frame.setAttribute('allow', 'autoplay');
    frame.onload = () => { const l = stage.querySelector('.mv-loading'); if (l) l.remove(); };
    stage.querySelectorAll('img').forEach((n) => n.remove());
    stage.appendChild(frame);
  },

  isOpen() { return !!this._el; },

  _teardown() {
    if (this._el) this._el.remove();
    this._el = null;
    document.body.classList.remove('mv-open');
    if (this._onKey) document.removeEventListener('keydown', this._onKey);
  },

  close() {
    if (!this._el) return;
    this._teardown();
    // Remove the viewer's own history entry; the pop it causes is swallowed by
    // handlePopState so the screen underneath isn't redrawn.
    if (this._pushedHistory) {
      this._pushedHistory = false;
      this._ignoreNextPop = true;
      history.back();
    }
  },

  // Called first thing from the app's popstate handler. Returns true when the pop
  // belonged to the viewer (closing it), so the handler must not redraw anything.
  handlePopState() {
    if (this._ignoreNextPop) { this._ignoreNextPop = false; return true; }
    if (this._el) { this._pushedHistory = false; this.close(); return true; }
    return false;
  },

  // Pinch / double-tap zoom, drag to pan when zoomed, swipe down to close when not.
  // Done by hand because the app's viewport disables the browser's own pinch-zoom.
  _bindGestures(stage, img) {
    const pts = new Map();
    let pinchStart = null, panStart = null, swipeStartY = null, lastTap = 0, moved = false;
    const apply = (animate) => {
      const z = this._z;
      img.style.transition = animate ? 'transform 0.2s ease' : 'none';
      img.style.transform = `translate(${z.x}px, ${z.y}px) scale(${z.scale})`;
    };
    const clamp = () => {
      const z = this._z;
      z.scale = Math.min(5, Math.max(1, z.scale));
      if (z.scale === 1) { z.x = 0; z.y = 0; return; }
      const r = stage.getBoundingClientRect();
      const maxX = (img.clientWidth * z.scale - r.width) / 2 + 40;
      const maxY = (img.clientHeight * z.scale - r.height) / 2 + 40;
      z.x = Math.max(-Math.max(maxX, 0), Math.min(Math.max(maxX, 0), z.x));
      z.y = Math.max(-Math.max(maxY, 0), Math.min(Math.max(maxY, 0), z.y));
    };
    const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

    stage.addEventListener('pointerdown', (e) => {
      stage.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved = false;
      if (pts.size === 2) { pinchStart = { d: dist(), scale: this._z.scale }; panStart = null; swipeStartY = null; }
      else if (pts.size === 1) {
        panStart = { x: e.clientX, y: e.clientY, zx: this._z.x, zy: this._z.y };
        swipeStartY = this._z.scale === 1 ? e.clientY : null;
      }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && pinchStart) {
        moved = true;
        this._z.scale = Math.min(5, Math.max(1, pinchStart.scale * dist() / pinchStart.d));
        clamp(); apply(false);
      } else if (pts.size === 1 && panStart) {
        const dx = e.clientX - panStart.x, dy = e.clientY - panStart.y;
        if (Math.abs(dx) + Math.abs(dy) > 8) moved = true;
        if (this._z.scale > 1) {
          this._z.x = panStart.zx + dx; this._z.y = panStart.zy + dy; clamp(); apply(false);
        } else if (swipeStartY !== null && dy > 0) {
          img.style.transition = 'none';
          img.style.transform = `translateY(${dy}px)`;
          this._el.style.backgroundColor = `rgba(20,18,24,${Math.max(0.4, 1 - dy / 400)})`;
        }
      }
    });
    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      const startY = swipeStartY;
      pts.delete(e.pointerId);
      if (pts.size < 2) pinchStart = null;
      if (pts.size === 0) {
        if (startY !== null && this._z.scale === 1 && e.clientY - startY > 110) { this.close(); return; }
        if (this._el) this._el.style.backgroundColor = '';
        if (!moved) {
          const now = Date.now();
          if (now - lastTap < 300) { this._z = this._z.scale > 1 ? { scale: 1, x: 0, y: 0 } : { scale: 2.5, x: 0, y: 0 }; lastTap = 0; }
          else lastTap = now;
        }
        clamp(); apply(true);
        panStart = null; swipeStartY = null;
      } else if (pts.size === 1) {
        const [p] = [...pts.values()];
        panStart = { x: p.x, y: p.y, zx: this._z.x, zy: this._z.y };
      }
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    stage.addEventListener('wheel', (e) => { // trackpad / mouse wheel zoom on desktop
      e.preventDefault();
      this._z.scale *= e.deltaY < 0 ? 1.15 : 1 / 1.15;
      clamp(); apply(false);
    }, { passive: false });
  }
};

// One app-wide listener: any tap on a link to a Drive file opens it in the viewer.
// Ctrl/Cmd-click (or middle-click) on desktop still opens Drive in a new tab as usual.
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || a.dataset.hbPassthrough) return;
  const fileId = MediaViewer.fileIdFromUrl(a.href);
  if (!fileId) return;
  e.preventDefault();
  e.stopPropagation();
  const img = a.querySelector('img');
  const isImage = !!img || a.dataset.hbImage === '1';
  MediaViewer.open(fileId, isImage, (img && img.alt) || '');
}, true);

async function editEntry() {
  const entry = await DB.get('entries', currentEntryId);
  duplicateSource = { ...entry, __editId: entry.id };
  closeModal();
  currentView = 'add'; route();
}
async function duplicateEntry() {
  const entry = await DB.get('entries', currentEntryId);
  duplicateSource = { ...entry };
  delete duplicateSource.__editId;
  closeModal();
  currentView = 'add'; route();
}
async function deleteEntry() {
  if (!confirm('Delete this entry? This removes it everywhere it syncs to (all your devices and the Sheet history stays as a record, but it stops showing in the app).')) return;
  const entry = await DB.get('entries', currentEntryId);
  entry.deleted = true;
  entry.synced = false;
  await DB.put('entries', entry);
  Sync.pushEntry('Finance', entry).then(() => DB.put('entries', entry));
  closeModal();
  renderFinanceMain();
}

let entryReceiptFormFor = undefined;
let entryReceiptDraft = null; // local base64 preview while uploading
let entryReceiptFile = null; // the picked File, kept only for its name when the deferred upload happens at save time
let entryReceiptLink = null; // resolved {url, viewUrl, isImage, column} once uploaded, or the existing one being kept
let entryReceiptUploading = false;
let entryReceiptUploadError = null;
// "Make this recurring" on a brand-new entry. Lives outside the DOM so a detour to add
// a category or store (which redraws the form) doesn't untick it or lose the schedule.
// Reset whenever a different form opens — same rule as the receipt draft above.
let entryRecurringDraft = null;
function freshEntryRecurringDraft() {
  return { on: false, repeatType: 'monthly', n: 30, weekday: null, interval: 1, day: null, dayTouched: false };
}

// Reusable live search-filter for any picker modal's list — just show/hide rows by
// whether their text matches, so it works the same way everywhere without needing a
// separate filter function per picker.
function filterPickerList(inputEl, listId) {
  const q = inputEl.value.trim().toLowerCase();
  const list = document.getElementById(listId);
  if (!list) return;
  let anyVisible = false;
  list.querySelectorAll('.list-row').forEach((row) => {
    const match = row.textContent.toLowerCase().includes(q);
    row.style.display = match ? '' : 'none';
    if (match) anyVisible = true;
  });
  const emptyMsg = list.querySelector('.picker-empty-msg');
  if (emptyMsg) emptyMsg.style.display = anyVisible ? 'none' : 'block';
}

function openCategoryPickerModal() {
  const categories = (window.__categories || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const currentVal = document.getElementById('f_category').value;
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:14px">Select category</p>
    <input placeholder="Search categories..." oninput="filterPickerList(this,'categoryPickerList')" style="margin-bottom:12px">
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="closeModal();snapshotEntryFormDraft();goAddCategory('add')"><i class="ti ti-plus"></i> Add new category</button>
    <div class="check-list" id="categoryPickerList" style="max-height:55vh">
      ${categories.map((c) => `
        <div class="list-row" onclick="selectCategoryFromPicker('${c.id}')" style="${currentVal===c.id?'background:var(--gold-soft);border-radius:10px':''}">
          <div style="display:flex;align-items:center;gap:10px">
            <div class="icon-badge" style="background:${categoryColor(c.id)}22"><i class="ti ${c.icon || 'ti-tag'}" style="color:${categoryColor(c.id)}"></i></div>
            <span style="color:${categoryColor(c.id)};font-weight:600">${esc(c.name)}</span>
          </div>
        </div>
      `).join('') || '<div class="empty-state">No categories yet.</div>'}
      <div class="empty-state picker-empty-msg" style="display:none">No matches.</div>
    </div>
  `;
  openModal();
}
function selectCategoryFromPicker(id) {
  document.getElementById('f_category').value = id;
  closeModal();
  onCategoryChange();
  updateCategoryButtonDisplay();
}
function updateCategoryButtonDisplay() {
  const el = document.getElementById('f_categoryButtonContent');
  if (!el) return;
  const id = document.getElementById('f_category').value;
  const categories = window.__categories || [];
  const c = categories.find((x) => x.id === id);
  if (!c) { el.textContent = 'Select…'; return; }
  el.innerHTML = `<i class="ti ${c.icon || 'ti-tag'}" style="color:${categoryColor(c.id)};margin-right:8px"></i>${esc(c.name)}`;
}

// A small bundled cartoon illustration — a trembling, wide-eyed dog — auto-attached
// to every "Behavior" issue so you don't have to find/upload the same image each time.
// It's a plain SVG data URI, not an upload, so it works offline and needs no Drive round-trip.
const JAZZ_BEHAVIOR_ILLUSTRATION_URL = 'data:image/svg+xml;utf8,' + encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 220">
  <rect width="300" height="220" fill="#F4EFE4"/>
  <g stroke="#C97B84" stroke-width="2.5" stroke-linecap="round" opacity="0.55">
    <path d="M60 40 Q64 50 58 58"/><path d="M50 46 Q56 54 52 64"/>
    <path d="M230 44 Q226 54 232 62"/><path d="M242 38 Q236 48 240 58"/>
  </g>
  <ellipse cx="150" cy="176" rx="70" ry="14" fill="#2B2640" opacity="0.08"/>
  <path d="M100 178 Q95 130 108 108 Q95 100 96 82 Q108 76 118 92 Q132 78 150 78 Q168 78 182 92 Q192 76 204 82 Q205 100 192 108 Q205 130 200 178 Z" fill="#D4783F"/>
  <path d="M112 90 Q100 60 90 66 Q92 92 108 100 Z" fill="#B5568C"/>
  <path d="M188 90 Q200 60 210 66 Q208 92 192 100 Z" fill="#B5568C"/>
  <circle cx="128" cy="112" r="13" fill="#fff"/>
  <circle cx="172" cy="112" r="13" fill="#fff"/>
  <circle cx="128" cy="114" r="6.5" fill="#2B2640"/>
  <circle cx="172" cy="114" r="6.5" fill="#2B2640"/>
  <circle cx="125.5" cy="111.5" r="2" fill="#fff"/>
  <circle cx="169.5" cy="111.5" r="2" fill="#fff"/>
  <ellipse cx="150" cy="130" rx="7" ry="5" fill="#2B2640"/>
  <path d="M138 142 Q150 136 162 142" stroke="#2B2640" stroke-width="2.5" fill="none" stroke-linecap="round"/>
  <path d="M104 122 Q98 128 104 134" stroke="#2B2640" stroke-width="2" fill="none" stroke-linecap="round" opacity="0.4"/>
  <path d="M196 122 Q202 128 196 134" stroke="#2B2640" stroke-width="2" fill="none" stroke-linecap="round" opacity="0.4"/>
  <path d="M188 172 Q205 160 198 145" stroke="#D4783F" stroke-width="10" fill="none" stroke-linecap="round"/>
</svg>
`.trim());

function openIssueTypePickerModal() {
  const issueTypes = (window.__issueTypesCache || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const currentVal = document.getElementById('j_type').value;
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:14px">Select issue type</p>
    <input placeholder="Search issue types..." oninput="filterPickerList(this,'issueTypePickerList')" style="margin-bottom:12px">
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="closeModal();openIssueTypeModal(true)"><i class="ti ti-plus"></i> Add new type</button>
    <div class="check-list" id="issueTypePickerList" style="max-height:55vh">
      ${issueTypes.map((t) => `
        <div class="list-row" onclick="selectIssueTypeFromPicker('${t.id}')" style="${currentVal===t.id?'background:var(--gold-soft);border-radius:10px':''}">
          <div style="display:flex;align-items:center;gap:10px">
            <div class="icon-badge" style="background:var(--rose-soft)"><i class="ti ${t.icon || 'ti-stethoscope'}" style="color:var(--rose)"></i></div>
            <span>${esc(t.name)}</span>
          </div>
        </div>
      `).join('') || '<div class="empty-state">No issue types yet.</div>'}
      <div class="empty-state picker-empty-msg" style="display:none">No matches.</div>
    </div>
  `;
  openModal();
}
function selectIssueTypeFromPicker(id) {
  document.getElementById('j_type').value = id;
  closeModal();
  updateIssueTypeButtonDisplay();
  attachBehaviorIllustrationIfNeeded(id);
}
function updateIssueTypeButtonDisplay() {
  const el = document.getElementById('j_typeButtonContent');
  if (!el) return;
  const id = document.getElementById('j_type').value;
  const t = (window.__issueTypesCache || []).find((x) => x.id === id);
  if (!t) { el.textContent = 'Select…'; return; }
  el.innerHTML = `<i class="ti ${t.icon || 'ti-stethoscope'}" style="color:var(--rose);margin-right:8px"></i>${esc(t.name)}`;
}
// If the chosen type is "Behavior" and no photo is attached yet this session, auto-add
// the bundled illustration so you don't have to hunt for the same image every time.
function attachBehaviorIllustrationIfNeeded(typeId) {
  const t = (window.__issueTypesCache || []).find((x) => x.id === typeId);
  if (!t || t.name.trim().toLowerCase() !== 'behavior') return;
  const alreadyHasOne = jazzPhotoDrafts.includes(JAZZ_BEHAVIOR_ILLUSTRATION_URL);
  if (alreadyHasOne) return;
  jazzPhotoDrafts.push(JAZZ_BEHAVIOR_ILLUSTRATION_URL);
  photoUploadLinks.jazz.push({ url: JAZZ_BEHAVIOR_ILLUSTRATION_URL, viewUrl: JAZZ_BEHAVIOR_ILLUSTRATION_URL, isImage: true });
  const grid = document.getElementById('jazzPhotoGrid');
  if (grid) grid.innerHTML = renderPhotoGrid(jazzPhotoDrafts, 'jazz');
}

function openStorePickerModal() {
  const payees = (window.__payeesCache || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const currentVal = document.getElementById('f_store').value;
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:14px">Select store</p>
    <input placeholder="Search stores..." oninput="filterPickerList(this,'storePickerList')" style="margin-bottom:12px">
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="closeModal();snapshotEntryFormDraft();goAddStore('add')"><i class="ti ti-plus"></i> Add new store</button>
    <div class="check-list" id="storePickerList" style="max-height:55vh">
      ${payees.map((p) => `
        <div class="list-row" onclick="selectStoreFromPicker('${p.id}')" style="${currentVal===p.id?'background:var(--gold-soft);border-radius:10px':''}">
          <div style="display:flex;align-items:center;gap:10px">
            <div class="icon-badge" style="background:var(--surface)">${payeeLogoUrl(p) ? `<img src="${payeeLogoUrl(p)}" style="width:100%;height:100%;object-fit:contain;background:var(--surface-raised);border-radius:8px">` : '<i class="ti ti-building-store"></i>'}</div>
            <span>${esc(p.name)}</span>
          </div>
        </div>
      `).join('') || '<div class="empty-state">No stores yet.</div>'}
      <div class="empty-state picker-empty-msg" style="display:none">No matches.</div>
    </div>
  `;
  openModal();
}
// True once YOU pick a store on this form. A store that a category filled in for you
// doesn't count — otherwise the Groceries default that lands before you've touched
// anything would block every later category from applying its own store, which is
// worse than the overwriting it's meant to prevent. Reset whenever the form opens.
let storePickedByUser = false;

function selectStoreFromPicker(id) {
  storePickedByUser = true;
  document.getElementById('f_store').value = id;
  closeModal();
  updateStoreButtonDisplay();
  const store = (window.__payeesCache || []).find((p) => p.id === id);
  if (store && store.defaultAmount) applyDefaultAmount(store.defaultAmount);
}

// A default amount is a convenience for a blank field, not a correction. Typing the
// amount first and then picking the store used to wipe what you'd entered, which is
// the natural order to fill the form in — so an amount you actually typed always wins.
function applyDefaultAmount(amount) {
  const field = document.getElementById('f_amount');
  if (!field) return;
  const current = (field.value || '').trim();
  if (current !== '' && parseFloat(current) !== 0) return; // leave what's there alone
  field.value = amount;
}
async function updateStoreButtonDisplay() {
  const el = document.getElementById('f_storeButtonContent');
  if (!el) return;
  const id = document.getElementById('f_store').value;
  if (!id) { el.textContent = 'Select…'; return; }
  const payees = window.__payeesCache || (await DB.getAll('payees'));
  const p = payees.find((x) => x.id === id);
  if (!p) { el.textContent = 'Select…'; return; }
  const logo = payeeLogoUrl(p);
  el.innerHTML = `${logo ? `<img src="${logo}" style="width:22px;height:22px;border-radius:6px;object-fit:cover;vertical-align:-6px;margin-right:8px">` : ''}${esc(p.name)}`;
}

async function renderAddEntry() {
  const categories = (await DB.getAll('categories')).filter((c) => !c.hidden).sort((a, b) => a.name.localeCompare(b.name));
  const payees = (await DB.getAll('payees')).sort((a, b) => a.name.localeCompare(b.name));
  const cars = await DB.getAll('cars');
  const projects = (await DB.getAll('projects')).filter((p) => !p.hidden);
  const src = duplicateSource;
  // Brand-new entries (not an edit or duplicate) default to Groceries, since it's far and
  // away the most common category logged — still fully overridable via the picker.
  const defaultCategoryId = src && src.categoryId ? src.categoryId : (src ? null : (categories.find((c) => c.name.trim().toLowerCase() === 'groceries') || {}).id || null);

  const formKey = src && src.__editId ? src.__editId : (src ? 'duplicate-' + (src.id || '') : 'new');
  // Recurring is set up from new entries (including duplicates) only. Existing
  // schedules are edited in Settings → Recurring entries, never from an entry.
  const isEditingEntry = !!(src && src.__editId);
  if (entryReceiptFormFor !== formKey) {
    entryReceiptFormFor = formKey;
    // A detour to add a category/store comes back as a different form key, but it's the
    // same entry — keep the recurring choice it left with (see snapshotEntryFormDraft).
    if (!(entryRecurringDraft && entryRecurringDraft.keepThroughDetour)) entryRecurringDraft = freshEntryRecurringDraft();
    entryRecurringDraft.keepThroughDetour = false;
    entryReceiptDraft = null;
    entryReceiptFile = null;
    entryReceiptLink = (src && src.__editId && src.receiptLink) ? src.receiptLink : null;
    entryReceiptUploading = false;
  }
  if (!entryRecurringDraft) entryRecurringDraft = freshEntryRecurringDraft();

  const catOptions = categories.map((c) => `<option value="${c.id}" ${defaultCategoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const payeeOptions = payees.map((p) => `<option value="${p.id}" ${src && src.storeId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const carOptions = cars.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  const projectOptions = projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${src && src.__editId ? 'Edit entry' : 'Add entry'}</span></div>

    <div class="field"><label class="field-label">Date</label><input type="date" id="f_date" value="${src && src.date ? src.date : todayStr()}" onchange="onEntryDateChangeForRecurring()"></div>

    <div class="field"><label class="field-label">Category</label>
      <button type="button" class="btn" style="text-align:left" onclick="openCategoryPickerModal()"><span id="f_categoryButtonContent">Select…</span></button>
      <input type="hidden" id="f_category" value="${defaultCategoryId || ''}">
    </div>

    <div id="conditionalFieldArea"></div>

    <div class="btn-toggle-row" id="typeToggle">
      <button class="btn-toggle" data-type="expense" onclick="setType('expense')">Expense</button>
      <button class="btn-toggle" data-type="income" onclick="setType('income')">Income</button>
      <button class="btn-toggle" data-type="transfer" onclick="setType('transfer')">Transfer</button>
    </div>
    <div id="transferDirectionArea"></div>

    <div class="field"><label class="field-label">Amount</label><input type="number" step="0.01" id="f_amount" placeholder="$0.00" value="${src ? src.amount : ''}" oninput="handleAmountInputForReturn()"></div>

    <div class="field"><label class="field-label">Store</label>
      <button type="button" class="btn" style="text-align:left" onclick="openStorePickerModal()"><span id="f_storeButtonContent">Select…</span></button>
      <input type="hidden" id="f_store" value="${src && src.storeId ? src.storeId : ''}">
    </div>

    <div class="field"><label class="field-label">Description</label><input id="f_description" placeholder="What was this for?" value="${src ? esc(src.description || '') : ''}"></div>

    <label class="field-label">Receipt</label>
    <div class="card tight" style="background:var(--surface);margin-bottom:20px" id="entryReceiptArea">${renderEntryReceiptSection()}</div>

    ${isEditingEntry ? '' : `<div class="card tight" style="background:var(--surface);margin-bottom:20px" id="entryRecurringArea"></div>`}

    <button class="btn btn-primary" id="saveEntryBtn" onclick="saveEntry()">Save entry</button>
  `;

  window.__cars = cars; window.__projects = projects; window.__categories = categories; window.__payeesCache = payees;
  window.__debtsForEntry = await getDebtPickerList();
  // An edit or a duplicate arrives with a store that was chosen deliberately, once —
  // so treat it as picked and leave it be. A fresh form starts with nothing chosen.
  storePickedByUser = !!(src && src.storeId);
  if (src && src.categoryId) {
    onCategoryChange(true);
    setType(src.type);
  } else if (defaultCategoryId) {
    onCategoryChange(false); // fresh entry defaulting to Groceries — applies its store/amount/type defaults too, same as if it were hand-picked
  } else {
    setType('expense');
  }
  if (src && src.type === 'transfer') selectTransferDirection(src.transferDirection || 'out');
  updateStoreButtonDisplay();
  updateCategoryButtonDisplay();
  if (!isEditingEntry) renderEntryRecurringSection();
}

// ---------- "Make this recurring" (new entries only) ----------
// Defaults come from the entry itself: monthly, on the entry's day of the month. The
// entry being saved counts as the first occurrence; the schedule picks up after it.
function entryRecurringDefaultsFromDate() {
  const d = entryRecurringDraft;
  const dateStr = (document.getElementById('f_date') || {}).value || todayStr();
  const dt = new Date(dateStr + 'T00:00:00');
  if (!d.dayTouched) { d.day = dt.getDate(); d.weekday = dt.getDay(); }
  return dateStr;
}
function onEntryDateChangeForRecurring() {
  if (entryRecurringDraft && entryRecurringDraft.on) renderEntryRecurringSection();
}
function toggleEntryRecurring(on) {
  readEntryRecurringFields();
  entryRecurringDraft.on = on;
  renderEntryRecurringSection();
}
function setEntryRecurringType(type) {
  readEntryRecurringFields();
  entryRecurringDraft.repeatType = type;
  renderEntryRecurringSection();
}
// Pulls whatever is typed in the schedule fields into the draft (they're redrawn often).
function readEntryRecurringFields() {
  const d = entryRecurringDraft;
  if (!d) return;
  const v = (id) => { const el = document.getElementById(id); return el ? el.value : null; };
  if (v('fr_n') !== null) d.n = Math.max(1, parseInt(v('fr_n')) || 30);
  if (v('fr_weekday') !== null) d.weekday = parseInt(v('fr_weekday'));
  if (v('fr_interval') !== null) d.interval = parseInt(v('fr_interval')) || 1;
  if (v('fr_day') !== null) d.day = Math.min(31, Math.max(1, parseInt(v('fr_day')) || 1));
}
function onEntryRecurringFieldChange(touchedDay) {
  if (touchedDay) entryRecurringDraft.dayTouched = true;
  readEntryRecurringFields();
  updateEntryRecurringNote();
}
// The rule the form would create, minus the bits that come from the entry itself.
function entryRecurringScheduleFor(dateStr) {
  const d = entryRecurringDraft;
  const rule = { repeatType: d.repeatType, startDate: dateStr };
  if (d.repeatType === 'everyNDays') rule.n = d.n || 30;
  if (d.repeatType === 'weekly') { rule.weekday = d.weekday; rule.interval = d.interval || 1; }
  if (d.repeatType === 'monthly') rule.day = d.day || 1;
  return rule;
}
// The first occurrence AFTER this entry that's still in the future. An entry dated in
// the past doesn't back-fill the bills in between — those may already be logged by hand.
function entryRecurringNextDate(rule, dateStr) {
  const today = todayStr();
  let last = dateStr;
  let next = nextOccurrence(rule, last);
  let guard = 0;
  while (next && next <= today && guard++ < 1000) { last = next; next = nextOccurrence(rule, last); }
  return { next, lastGenerated: last };
}
function updateEntryRecurringNote() {
  const note = document.getElementById('entryRecurringNote');
  if (!note) return;
  const dateStr = (document.getElementById('f_date') || {}).value || todayStr();
  const rule = entryRecurringScheduleFor(dateStr);
  const { next, lastGenerated } = entryRecurringNextDate(rule, dateStr);
  const skipped = lastGenerated !== dateStr ? ' Bills between this date and today aren\'t added, in case you already logged them.' : '';
  note.innerHTML = `<i class="ti ti-calendar" style="margin-top:2px"></i><span>This entry counts as the first one. Next: <b>${next ? fmtDateFull(next) : '—'}</b>, then ${esc(recurringScheduleLabel(rule).replace(/^./, (c) => c.toLowerCase()))}.${skipped} Everything above (except the receipt) is copied to the schedule. Edit it later in Settings → Recurring entries.</span>`;
}
function renderEntryRecurringSection() {
  const area = document.getElementById('entryRecurringArea');
  if (!area || !entryRecurringDraft) return;
  const d = entryRecurringDraft;
  entryRecurringDefaultsFromDate();
  const btn = document.getElementById('saveEntryBtn');
  if (btn && !btn.disabled) btn.textContent = d.on ? 'Save entry and schedule' : 'Save entry';
  const box = `<label style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:14px;margin:0">
      <input type="checkbox" style="width:18px;height:18px;flex-shrink:0;accent-color:var(--ink)" ${d.on ? 'checked' : ''} onchange="toggleEntryRecurring(this.checked)">
      <i class="ti ti-repeat" style="color:var(--ink-soft)"></i> Make this recurring
    </label>`;
  if (!d.on) { area.innerHTML = box; return; }
  const types = [['everyNDays', 'Every N days'], ['weekly', 'Weekly'], ['monthly', 'Monthly']];
  const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  let fields = '';
  if (d.repeatType === 'everyNDays') {
    fields = `<label class="field-label">Every how many days?</label><input type="number" min="1" id="fr_n" value="${d.n}" oninput="onEntryRecurringFieldChange()">`;
  } else if (d.repeatType === 'weekly') {
    fields = `<div class="field-row">
      <div><label class="field-label">Day</label><select id="fr_weekday" onchange="onEntryRecurringFieldChange(true)">${days.map((n, i) => `<option value="${i}" ${d.weekday === i ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div><label class="field-label">Interval</label><select id="fr_interval" onchange="onEntryRecurringFieldChange()">${[1,2,3,4].map((k) => `<option value="${k}" ${d.interval === k ? 'selected' : ''}>${k === 1 ? 'Every week' : `Every ${k} weeks`}</option>`).join('')}</select></div>
    </div>`;
  } else {
    fields = `<label class="field-label">Day of month</label><input type="number" min="1" max="31" id="fr_day" value="${d.day}" oninput="onEntryRecurringFieldChange(true)">`;
  }
  area.innerHTML = `${box}
    <div style="margin-top:12px">
      <div class="btn-toggle-row" style="margin-bottom:10px">${types.map(([t, label]) => `<button type="button" class="btn-toggle ${d.repeatType === t ? 'active-neutral' : ''}" onclick="setEntryRecurringType('${t}')">${label}</button>`).join('')}</div>
      <div style="margin-bottom:10px">${fields}</div>
      <div id="entryRecurringNote" style="font-size:12px;color:var(--ink-soft);display:flex;gap:6px;align-items:flex-start"></div>
    </div>`;
  updateEntryRecurringNote();
}

// Captures every field currently entered on the Add/Edit entry form into duplicateSource,
// so a detour to create a new category or store — which fully re-renders the screen —
// can restore exactly what was typed when it comes back, instead of the form reloading
// blank. Safe to call from anywhere: it's a no-op if the entry form isn't what's on
// screen right now.
function snapshotEntryFormDraft() {
  const dateEl = document.getElementById('f_date');
  if (!dateEl) return;
  if (entryRecurringDraft) { readEntryRecurringFields(); entryRecurringDraft.keepThroughDetour = true; }
  const carEl = document.getElementById('f_car');
  const projectEl = document.getElementById('f_project');
  duplicateSource = {
    ...(duplicateSource || {}), // keeps __editId (and id, when editing) if present
    date: dateEl.value,
    categoryId: document.getElementById('f_category').value || null,
    type: window.__currentType || 'expense',
    transferDirection: window.__transferDirection || null,
    amount: document.getElementById('f_amount').value,
    storeId: document.getElementById('f_store').value || null,
    description: document.getElementById('f_description').value,
    carId: carEl ? carEl.value : null,
    projectId: projectEl ? projectEl.value : null,
    debtId: document.getElementById('f_debt') ? document.getElementById('f_debt').value : null,
    receiptLink: entryReceiptLink || null
  };
}

function setType(t) {
  document.querySelectorAll('#typeToggle .btn-toggle').forEach((b) => {
    b.classList.remove('active-expense', 'active-income', 'active-transfer');
    if (b.dataset.type === t) b.classList.add('active-' + t);
  });
  window.__currentType = t;
  const area = document.getElementById('transferDirectionArea');
  if (t === 'transfer') {
    area.innerHTML = `<div class="card tight" style="background:var(--surface)"><label class="field-label">Direction</label><div class="btn-toggle-row" id="transferDirToggle" style="margin-bottom:0">
      <button type="button" class="btn-toggle" onclick="selectTransferDirection('out')"><i class="ti ti-arrow-up-right" style="vertical-align:-2px"></i> Money out</button>
      <button type="button" class="btn-toggle" onclick="selectTransferDirection('in')"><i class="ti ti-arrow-down-left" style="vertical-align:-2px"></i> Money in</button>
    </div></div>`;
    selectTransferDirection(window.__transferDirection || 'out');
  } else {
    area.innerHTML = '';
  }
}
function selectTransferDirection(dir) {
  window.__transferDirection = dir;
  const wrap = document.getElementById('transferDirToggle');
  if (!wrap) return;
  wrap.querySelectorAll('.btn-toggle').forEach((b, i) => {
    b.classList.remove('active-expense', 'active-income');
    const isOut = i === 0;
    if ((isOut && dir === 'out') || (!isOut && dir === 'in')) b.classList.add(isOut ? 'active-expense' : 'active-income');
  });
}

function onCategoryChange(skipAutofill) {
  const catId = document.getElementById('f_category').value;
  const cat = (window.__categories || []).find((c) => c.id === catId);
  const area = document.getElementById('conditionalFieldArea');
  if (!cat) { area.innerHTML = ''; return; }
  if (!skipAutofill) setType(cat.type || 'expense');

  // Same rule as the amount: a category's default store fills a gap, it doesn't
  // overrule a store you chose yourself.
  if (!skipAutofill && cat.defaultStoreId && !storePickedByUser) { document.getElementById('f_store').value = cat.defaultStoreId; updateStoreButtonDisplay(); }
  if (!skipAutofill && cat.defaultAmount) applyDefaultAmount(cat.defaultAmount);

  if (cat.conditionalField === 'car') {
    // An edit or duplicate arrives with the car it was logged against — show that one,
    // not whichever car happens to be first. Saving without noticing used to quietly
    // reassign the entry. If that car no longer exists, keep its id as an option so the
    // link isn't lost on save.
    const cars = window.__cars || [];
    const preCar = (duplicateSource && duplicateSource.carId) || '';
    const missing = preCar && !cars.some((c) => c.id === preCar) ? `<option value="${preCar}" selected>${esc(duplicateSource.carName || 'Unknown car')}</option>` : '';
    area.innerHTML = `<div class="card tight" style="background:var(--surface)"><label class="field-label"><i class="ti ti-car"></i> Car</label><div style="display:flex;gap:6px"><select id="f_car" style="flex:1">${missing}${cars.map((c) => `<option value="${c.id}" ${preCar === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select><button type="button" class="btn" style="width:44px;flex-shrink:0;padding:0" onclick="promptNewCarInline()"><i class="ti ti-plus"></i></button></div></div>`;
  } else if (cat.conditionalField === 'project') {
    const preselected = (duplicateSource && duplicateSource.projectId) || '';
    area.innerHTML = `<div class="card tight" style="background:var(--surface)"><label class="field-label"><i class="ti ti-tools"></i> Project</label><button type="button" class="btn" style="text-align:left" onclick="openProjectPickerModal()"><span id="f_projectButtonContent">Select…</span></button><input type="hidden" id="f_project" value="${preselected}"></div>`;
    updateProjectButtonDisplay();
  } else if (cat.conditionalField === 'carSplit') {
    // Restore the split an edit/duplicate was saved with, so the cars stay ticked with their amounts.
    const savedSplit = (duplicateSource && Array.isArray(duplicateSource.carSplit)) ? duplicateSource.carSplit : [];
    carSplitDraft = (window.__cars || []).map((c) => {
      const s = savedSplit.find((x) => x.carId === c.id);
      return { carId: c.id, name: c.name, checked: !!s, amount: s ? (+s.amount || 0) : 0 };
    });
    area.innerHTML = renderCarSplitUI();
  } else if (cat.conditionalField === 'debt') {
    area.innerHTML = renderDebtPickerCard('f_debt', (duplicateSource && duplicateSource.debtId) || '', window.__debtsForEntry || [], duplicateSource && duplicateSource.debtName);
  } else {
    area.innerHTML = '';
  }
}

// The "Debt" extra field: which debt this payment lowers. Shared by the entry form and
// the recurring-entry form. A debt that no longer exists keeps its option so the link
// isn't lost on save.
function renderDebtPickerCard(selectId, pre, list, preName) {
  const missing = pre && !list.some((d) => d.id === pre) ? `<option value="${pre}" selected>${esc(preName || 'Deleted debt')}</option>` : '';
  if (!list.length && !missing) {
    return `<div class="card tight" style="background:var(--surface)"><label class="field-label"><i class="ti ti-credit-card"></i> Debt</label><p style="font-size:12px;color:var(--ink-soft);margin:0">No debts yet — add them in the Debts section first.</p><input type="hidden" id="${selectId}" value=""></div>`;
  }
  return `<div class="card tight" style="background:var(--surface)"><label class="field-label"><i class="ti ti-credit-card"></i> Debt</label><select id="${selectId}">${missing}${list.map((d) => `<option value="${d.id}" ${pre === d.id ? 'selected' : ''}>${esc(d.name)} · ${d.balance > 0.005 ? fmtMoney(d.balance) + ' owing' : 'nothing owing'}</option>`).join('')}</select><p style="font-size:11px;color:var(--ink-soft);margin:6px 0 0">Lowers this debt's balance when saved.</p></div>`;
}

function renderCarSplitUI() {
  return `<div class="card tight" style="background:var(--surface)">
    <label class="field-label"><i class="ti ti-car"></i> Cars covered</label>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
      ${carSplitDraft.map((c, i) => `<button type="button" class="chip ${c.checked ? 'active' : ''}" onclick="toggleCarSplit(${i})">${esc(c.name)}${c.checked ? ' ✓' : ''}</button>`).join('')}
    </div>
    <div id="carSplitAmounts">${carSplitDraft.filter((c) => c.checked).map((c, i) => `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><span style="font-size:13px">${esc(c.name)}</span><input type="number" step="0.01" style="width:100px;text-align:right" onchange="updateCarSplitAmount('${c.carId}', this.value)" value="${c.amount}"></div>`).join('')}</div>
  </div>`;
}
function toggleCarSplit(i) {
  carSplitDraft[i].checked = !carSplitDraft[i].checked;
  const checkedCount = carSplitDraft.filter((c) => c.checked).length;
  const total = parseFloat(document.getElementById('f_amount').value) || 0;
  if (checkedCount) carSplitDraft.filter((c) => c.checked).forEach((c) => (c.amount = +(total / checkedCount).toFixed(2)));
  document.getElementById('conditionalFieldArea').innerHTML = renderCarSplitUI();
}
function updateCarSplitAmount(carId, val) {
  const c = carSplitDraft.find((c) => c.carId === carId);
  if (c) c.amount = parseFloat(val) || 0;
}

// ---------- Category form (its own page) ----------
let categoryFormEditId = null;
let categoryFormReturnTo = null;
const CATEGORY_ICON_CHOICES = [
  'ti-tag', 'ti-shopping-cart', 'ti-shopping-bag', 'ti-home', 'ti-car', 'ti-heart', 'ti-tool', 'ti-building-bank', 'ti-user', 'ti-users',
  'ti-repeat', 'ti-tools-kitchen-2', 'ti-shield-check', 'ti-plane', 'ti-piggy-bank', 'ti-wallet', 'ti-credit-card', 'ti-receipt', 'ti-briefcase', 'ti-cash',
  'ti-coin', 'ti-gift', 'ti-paw', 'ti-dog', 'ti-cat', 'ti-stethoscope', 'ti-pill', 'ti-first-aid-kit', 'ti-school', 'ti-book',
  'ti-device-gamepad-2', 'ti-movie', 'ti-music', 'ti-coffee', 'ti-shirt', 'ti-bolt', 'ti-droplet', 'ti-wifi', 'ti-phone', 'ti-bus',
  'ti-gas-station', 'ti-baby-carriage', 'ti-barbell', 'ti-umbrella', 'ti-file-invoice', 'ti-building-store', 'ti-beach', 'ti-trees', 'ti-hammer', 'ti-scissors',
  'ti-calendar', 'ti-device-tv', 'ti-bike', 'ti-train', 'ti-armchair', 'ti-building'
];

function goAddCategory(returnTo) { categoryFormEditId = null; categoryFormReturnTo = returnTo || null; currentView = 'categoryForm'; route(); }
function goEditCategory(id) { categoryFormEditId = id; categoryFormReturnTo = null; currentView = 'categoryForm'; route(); }

async function renderCategoryForm() {
  const existing = categoryFormEditId ? await DB.get('categories', categoryFormEditId) : null;
  window.__categoryTypeDraft = existing ? existing.type : 'expense';
  window.__categoryIconDraft = existing ? (existing.icon || 'ti-tag') : 'ti-tag';
  window.__categoryConditionalDraft = existing ? existing.conditionalField : 'none';

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="${categoryFormReturnTo === 'add' ? "currentView='add';route()" : "currentView='categories';route()"}"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${existing ? 'Edit' : 'Add'} category</span></div>

    <div class="field"><label class="field-label">Name</label><input id="cat_name" placeholder="e.g. Groceries" value="${existing ? esc(existing.name) : ''}"></div>

    <label class="field-label">Type</label>
    <div class="btn-toggle-row" id="catTypeToggle">
      <button class="btn-toggle" onclick="selectCategoryType(this,'expense')">Expense</button>
      <button class="btn-toggle" onclick="selectCategoryType(this,'income')">Income</button>
      <button class="btn-toggle" onclick="selectCategoryType(this,'transfer')">Transfer</button>
    </div>

    <div class="card tight" style="background:var(--surface);margin-bottom:16px">
      <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
        <input type="checkbox" id="cat_excludeFromTotals" ${existing && existing.excludeFromTotals ? 'checked' : ''}>
        <span style="font-size:13px;font-weight:500">Exclude from family Income/Expense totals</span>
      </label>
      <p style="font-size:11px;color:var(--ink-soft);margin:4px 0 0">Entries still appear in your lists and history — they just won't count toward the Finance page's Income, Expenses, or Net numbers. Good for personal allowances.</p>
    </div>

    <label class="field-label">Icon</label>
    <div id="catIconPicker" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;max-height:180px;overflow-y:auto;padding:4px;border:1px solid var(--line);border-radius:12px">
      ${CATEGORY_ICON_CHOICES.map((ic) => `<button type="button" onclick="selectCategoryIcon('${ic}', event)" style="width:38px;height:38px;border-radius:10px;display:flex;align-items:center;justify-content:center;border:1px solid var(--line);background:${ic === window.__categoryIconDraft ? 'var(--gold-soft)' : 'var(--surface-raised)'}"><i class="ti ${ic}"></i></button>`).join('')}
    </div>

    <label class="field-label">Extra field on entries</label>
    <select id="cat_conditional" style="margin-bottom:20px">
      <option value="none" ${window.__categoryConditionalDraft === 'none' ? 'selected' : ''}>None</option>
      <option value="car" ${window.__categoryConditionalDraft === 'car' ? 'selected' : ''}>Car (single)</option>
      <option value="carSplit" ${window.__categoryConditionalDraft === 'carSplit' ? 'selected' : ''}>Cars (split across multiple)</option>
      <option value="project" ${window.__categoryConditionalDraft === 'project' ? 'selected' : ''}>Project</option>
      <option value="debt" ${window.__categoryConditionalDraft === 'debt' ? 'selected' : ''}>Debt</option>
    </select>

    <div class="divider"></div>
    <p class="section-label">Defaults</p>
    <p style="font-size:12px;color:var(--ink-soft);margin:0 0 12px">Pre-fills these when you pick this category on a new entry. Still editable per entry.</p>
    <div class="field"><label class="field-label">Default store</label>
      <select id="cat_defaultStore">
        <option value="">None</option>
        ${(await DB.getAll('payees')).sort((a,b)=>a.name.localeCompare(b.name)).map((p) => `<option value="${p.id}" ${existing && existing.defaultStoreId===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}
      </select>
    </div>
    <div class="field" style="margin-bottom:20px"><label class="field-label">Default amount</label><input type="number" step="0.01" id="cat_defaultAmount" placeholder="Leave blank if it varies" value="${existing && existing.defaultAmount ? existing.defaultAmount : ''}"></div>
    <div class="field" style="margin-bottom:20px"><label class="field-label">Monthly budget</label><input type="number" step="0.01" id="cat_monthlyBudget" placeholder="Leave blank for no budget" value="${existing && existing.monthlyBudget ? existing.monthlyBudget : ''}"><p style="font-size:11px;color:var(--ink-soft);margin-top:4px">Resets every calendar month.</p></div>

    <button class="btn btn-primary" onclick="saveCategoryForm()">Save category</button>
    ${existing ? `<button class="btn" style="margin-top:10px;background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="hideCategory('${existing.id}')">Hide from lists</button>` : ''}
  `;
  setTimeout(() => selectCategoryType(document.querySelector(`#catTypeToggle button:nth-child(${window.__categoryTypeDraft === 'expense' ? 1 : window.__categoryTypeDraft === 'income' ? 2 : 3})`), window.__categoryTypeDraft), 0);
}
function selectCategoryType(btn, t) {
  document.querySelectorAll('#catTypeToggle .btn-toggle').forEach((b) => b.classList.remove('active-expense', 'active-income', 'active-transfer'));
  if (btn) btn.classList.add('active-' + t);
  window.__categoryTypeDraft = t;
}
function selectCategoryIcon(ic, evt) {
  window.__categoryIconDraft = ic;
  document.querySelectorAll('#catIconPicker button').forEach((b) => { b.style.background = 'var(--surface-raised)'; });
  if (evt && evt.currentTarget) evt.currentTarget.style.background = 'var(--gold-soft)';
}
async function hideCategory(id) {
  if (!confirm('Hide this category from all lists? Past entries that used it are unaffected — this only removes it from pickers going forward. You can restore it later from the manager.')) return;
  const cat = await DB.get('categories', id);
  cat.hidden = true;
  cat.synced = false;
  await DB.put('categories', cat);
  Sync.pushEntry('Categories', cat).then(() => DB.put('categories', cat));
  currentView = 'categories'; route();
}
async function saveCategoryForm() {
  const name = document.getElementById('cat_name').value.trim();
  if (!name) { alert('Category needs a name.'); return; }
  const cat = categoryFormEditId ? await DB.get('categories', categoryFormEditId) : { id: uid(), defaultStoreId: null, defaultAmount: null, hidden: false };
  cat.name = name;
  cat.type = window.__categoryTypeDraft || 'expense';
  cat.icon = window.__categoryIconDraft || 'ti-tag';
  cat.conditionalField = document.getElementById('cat_conditional').value;
  cat.defaultStoreId = document.getElementById('cat_defaultStore').value || null;
  cat.defaultAmount = parseFloat(document.getElementById('cat_defaultAmount').value) || null;
  cat.monthlyBudget = parseFloat(document.getElementById('cat_monthlyBudget').value) || null;
  cat.excludeFromTotals = document.getElementById('cat_excludeFromTotals').checked;
  cat.synced = false;
  await DB.put('categories', cat);
  Sync.pushEntry('Categories', cat).then(() => DB.put('categories', cat));
  if (categoryFormReturnTo === 'add') {
    currentView = 'add'; route();
    setTimeout(() => { const sel = document.getElementById('f_category'); if (sel) { sel.value = cat.id; onCategoryChange(); updateCategoryButtonDisplay(); } }, 0);
  } else {
    currentView = 'categories'; route();
  }
}

// ---------- Store form (its own page, with logo upload) ----------
let storeFormEditId = null;
let storeFormReturnTo = null;
let storeLogoDraft = null;
let storeLogoFile = null;
let storeLogoDriveUrl = null;
let storeLogoUploading = false;
let storeLogoUploadError = null;

function goAddStore(returnTo) { storeFormEditId = null; storeFormReturnTo = returnTo || null; storeLogoDraft = null; storeLogoFile = null; storeLogoDriveUrl = null; storeLogoUploadError = null; currentView = 'storeForm'; route(); }
function goEditStore(id) { storeFormEditId = id; storeFormReturnTo = null; storeLogoDraft = null; storeLogoFile = null; storeLogoDriveUrl = null; storeLogoUploadError = null; currentView = 'storeForm'; route(); }

async function renderStoreForm() {
  const existing = storeFormEditId ? await DB.get('payees', storeFormEditId) : null;
  if (existing) { storeLogoDraft = existing.logo || null; storeLogoDriveUrl = payeeLogoUrl({ logoLink: existing.logoLink }) || null; }

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="${storeFormReturnTo === 'add' ? "currentView='add';route()" : storeFormReturnTo === 'buildExpense' ? "currentView='addBuildExpense';route()" : "currentView='categories';route()"}"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${existing ? 'Edit' : 'Add'} store</span></div>

    <div class="field"><label class="field-label">Name</label><input id="store_name" placeholder="e.g. Costco" value="${existing ? esc(existing.name) : ''}"></div>
    <div class="field"><label class="field-label">Default amount</label><input type="number" step="0.01" id="store_defaultAmount" placeholder="Leave blank if it varies" value="${existing && existing.defaultAmount ? existing.defaultAmount : ''}"></div>

    <label class="field-label">Logo</label>
    <div id="storeLogoArea">${renderStoreLogoSection()}</div>

    <div class="field"><label class="field-label">Logo link (optional)</label><input id="store_logoLink" placeholder="Link to logo image (e.g. Drive link)" value="${esc(storeLogoDriveUrl || '')}"></div>
    <p style="font-size:11px;color:var(--ink-soft);margin:-10px 0 16px">Photos you pick above upload to your Drive when you save. This field is also editable directly if you'd rather paste a link yourself.</p>

    <button class="btn btn-primary" id="saveStoreBtn" onclick="saveStoreForm()">Save store</button>
  `;
}
// Renders just the Receipt card's contents. A picked-but-not-yet-saved photo shows as a
// local preview only — the actual Drive upload doesn't happen until Save is pressed, so
// picking a receipt and then abandoning the entry never leaves an orphaned file sitting
// in Drive for no reason.
function renderEntryReceiptSection() {
  if (entryReceiptUploading) {
    return `<p style="font-size:12px;color:var(--ink-soft)"><i class="ti ti-loader-2"></i> Uploading to Drive…</p>`;
  }
  if (entryReceiptLink) {
    return `
      ${entryReceiptLink.isImage ? `<img src="${entryReceiptLink.url}" style="width:100%;border-radius:10px;margin-bottom:10px;display:block">` : `<p style="font-size:12px;color:var(--ink-soft);margin-bottom:10px"><i class="ti ti-file"></i> Receipt attached</p>`}
      <div style="display:flex;gap:8px">
        <a href="${entryReceiptLink.viewUrl || entryReceiptLink.url}" target="_blank" rel="noopener"${entryReceiptLink.isImage ? ' data-hb-image="1"' : ''} class="btn" style="text-align:center;text-decoration:none">View full</a>
        <button type="button" class="btn" style="background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="removeEntryReceipt()">Remove</button>
      </div>
    `;
  }
  if (entryReceiptDraft) {
    // Picked, but not uploaded yet — this only happens when you tap Save
    return `
      <img src="${entryReceiptDraft}" style="width:100%;border-radius:10px;margin-bottom:10px;display:block">
      <p style="font-size:11px;color:var(--ink-soft);margin-bottom:10px">Not uploaded yet — saves to Drive when you tap Save entry.</p>
      <button type="button" class="btn" style="background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="removeEntryReceipt()">Remove</button>
    `;
  }
  return `
    ${entryReceiptUploadError ? `<p style="font-size:12px;color:var(--red);margin-bottom:10px"><i class="ti ti-alert-triangle"></i> Upload failed: ${esc(entryReceiptUploadError)}</p>` : ''}
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:10px">Attach a photo of the receipt — it uploads to your Drive when you save this entry.</p>
    <input type="file" accept="image/*,.pdf" onchange="handleEntryReceiptUpload(event)">
  `;
}
function updateEntryReceiptSection() {
  const el = document.getElementById('entryReceiptArea');
  if (el) el.innerHTML = renderEntryReceiptSection();
}
function handleEntryReceiptUpload(e) {
  const f = e.target.files[0]; if (!f) return;
  const reader = new FileReader();
  reader.onload = async () => {
    entryReceiptDraft = await compressImageDataUrl(reader.result);
    entryReceiptFile = f; // kept for its name, used only when the actual upload happens at save time
    entryReceiptLink = null;
    entryReceiptUploadError = null;
    updateEntryReceiptSection();
  };
  reader.readAsDataURL(f);
}
function removeEntryReceipt() {
  entryReceiptLink = null;
  entryReceiptDraft = null;
  entryReceiptFile = null;
  entryReceiptUploadError = null;
  updateEntryReceiptSection();
}

function removeStoreLogo() {
  storeLogoDraft = null;
  storeLogoFile = null;
  storeLogoDriveUrl = null;
  storeLogoUploadError = null;
  updateStoreLogoSection();
}
function renderStoreLogoSection() {
  return `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px">
      <div class="photo-slot" style="width:90px;height:90px" onclick="document.getElementById('storeLogoInput').click()">
        ${storeLogoUploading ? `<i class="ti ti-loader-2"></i>` : (storeLogoDriveUrl ? `<img src="${storeLogoDriveUrl}" style="object-fit:contain">` : storeLogoDraft ? `<img src="${storeLogoDraft}" style="object-fit:contain">` : '<i class="ti ti-building-store" style="font-size:24px"></i>')}
      </div>
      ${(storeLogoDriveUrl || storeLogoDraft) && !storeLogoUploading ? `<button type="button" class="btn" style="width:auto;padding:8px 14px;background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="removeStoreLogo()">Remove</button>` : ''}
    </div>
    <p id="storeLogoStatus" style="font-size:11px;color:${storeLogoUploadError ? 'var(--red)' : 'var(--ink-soft)'};margin-bottom:12px">${storeLogoUploading ? 'Uploading to Drive…' : storeLogoDriveUrl ? 'Saved to Drive — visible on every device' : storeLogoDraft ? 'Not uploaded yet — saves to Drive when you tap Save store.' : (storeLogoUploadError ? 'Upload failed: ' + esc(storeLogoUploadError) : '')}</p>
    <input type="file" id="storeLogoInput" accept="image/*" style="display:none" onchange="handleStoreLogoUpload(event)">
  `;
}
function updateStoreLogoSection() {
  const el = document.getElementById('storeLogoArea');
  if (el) el.innerHTML = renderStoreLogoSection();
}
function handleStoreLogoUpload(e) {
  const f = e.target.files[0]; if (!f) return;
  const reader = new FileReader();
  reader.onload = async () => {
    storeLogoDraft = await compressImageDataUrl(reader.result);
    storeLogoFile = f;
    storeLogoDriveUrl = null;
    storeLogoUploadError = null;
    updateStoreLogoSection();
  };
  reader.readAsDataURL(f);
}
async function saveStoreForm() {
  const name = document.getElementById('store_name').value.trim();
  if (!name) { alert('Store needs a name.'); return; }
  const btn = document.getElementById('saveStoreBtn');
  if (storeLogoDraft && !storeLogoDriveUrl && !storeLogoUploading) {
    storeLogoUploading = true;
    updateStoreLogoSection();
    if (btn) { btn.disabled = true; btn.textContent = 'Uploading logo…'; }
    const result = await Sync.uploadPhoto(storeLogoDraft, 'Store Logos', (storeLogoFile && storeLogoFile.name) || name || 'logo');
    storeLogoUploading = false;
    if (result.ok) {
      storeLogoDriveUrl = result.url;
    } else {
      storeLogoUploadError = result.error;
      updateStoreLogoSection();
      if (btn) { btn.disabled = false; btn.textContent = 'Save store'; }
      alert(`The logo couldn't be uploaded: ${result.error}. Fix the connection and try Save again, or remove the logo to save without it.`);
      return;
    }
    updateStoreLogoSection();
  }
  if (storeLogoUploading && btn) { btn.disabled = true; btn.textContent = 'Finishing photo upload…'; }
  while (storeLogoUploading) { await new Promise((r) => setTimeout(r, 150)); }
  if (btn) { btn.disabled = false; btn.textContent = 'Save store'; }
  const payee = storeFormEditId ? await DB.get('payees', storeFormEditId) : { id: uid(), defaultCategoryId: null, defaultAmount: null };
  payee.name = name;
  payee.defaultAmount = parseFloat(document.getElementById('store_defaultAmount').value) || null;
  payee.logo = storeLogoDraft; // local-only instant preview, kept as an offline fallback
  payee.logoLink = document.getElementById('store_logoLink').value.trim() || storeLogoDriveUrl || '';
  payee.synced = false;
  await DB.put('payees', payee);
  const { logo, ...syncablePayee } = payee;
  Sync.pushEntry('Stores', syncablePayee).then(() => { payee.synced = true; DB.put('payees', payee); });
  if (storeFormReturnTo === 'add') {
    currentView = 'add'; route();
    setTimeout(() => { const sel = document.getElementById('f_store'); if (sel) { sel.value = payee.id; updateStoreButtonDisplay(); } }, 0);
  } else if (storeFormReturnTo === 'buildExpense') {
    currentView = 'addBuildExpense'; route();
    setTimeout(() => { selectBuildExpenseStore(payee.id); }, 0);
  } else {
    currentView = 'categories'; route();
  }
}

// Typing a negative amount usually means logging a return/refund against an existing
// purchase (often via Duplicate, which already carries over the original description).
// Prepends "Return: " once, preserving whatever's already there — never overwrites it.
function handleAmountInputForReturn() {
  const amountEl = document.getElementById('f_amount');
  const descEl = document.getElementById('f_description');
  if (!amountEl || !descEl) return;
  const val = parseFloat(amountEl.value);
  if (val < 0 && !descEl.value.startsWith('Return: ')) {
    descEl.value = 'Return: ' + descEl.value;
  }
}

async function saveEntry() {
  const btn = document.getElementById('saveEntryBtn');
  // If a receipt was picked but never actually uploaded (the normal case now — upload
  // is deferred to this exact moment), do that now, before anything else.
  if (entryReceiptDraft && !entryReceiptLink && !entryReceiptUploading) {
    entryReceiptUploading = true;
    updateEntryReceiptSection();
    if (btn) { btn.disabled = true; btn.textContent = 'Uploading receipt…'; }
    const result = await Sync.uploadPhoto(entryReceiptDraft, 'Finance Receipts', (entryReceiptFile && entryReceiptFile.name) || (document.getElementById('f_description')?.value || 'receipt').trim());
    entryReceiptUploading = false;
    if (result.ok) {
      entryReceiptLink = { url: result.url, viewUrl: result.viewUrl, isImage: result.isImage, column: 'Receipt' };
      if (btn) { btn.textContent = 'Saved to Drive ✓'; }
      await new Promise((r) => setTimeout(r, 300));
    } else {
      entryReceiptUploadError = result.error;
      updateEntryReceiptSection();
      if (btn) { btn.disabled = false; btn.textContent = 'Save entry'; }
      alert(`The receipt couldn't be uploaded: ${result.error}. Fix the connection and try Save again, or remove the receipt to save without it.`);
      return;
    }
    updateEntryReceiptSection();
  }
  if (entryReceiptUploading && btn) { btn.disabled = true; btn.textContent = 'Finishing photo upload…'; }
  while (entryReceiptUploading) { await new Promise((r) => setTimeout(r, 150)); }
  if (btn) { btn.disabled = false; btn.textContent = 'Save entry'; }
  const categoryId = document.getElementById('f_category').value;
  const storeId = document.getElementById('f_store').value;
  const amount = parseFloat(document.getElementById('f_amount').value) || 0;
  const date = document.getElementById('f_date').value || todayStr();
  const description = document.getElementById('f_description').value.trim();
  const type = window.__currentType || 'expense';
  if (!categoryId || !amount) { alert('Category and amount are required.'); return; }

  const catObj = (window.__categories || []).find((c) => c.id === categoryId);
  const payeeObj = storeId ? (await DB.getAll('payees')).find((p) => p.id === storeId) : null;
  const carId = document.getElementById('f_car') ? document.getElementById('f_car').value : null;
  const projectId = document.getElementById('f_project') ? document.getElementById('f_project').value : null;
  const carObj = carId ? (window.__cars || []).find((c) => c.id === carId) : null;
  const projectObj = projectId ? (window.__projects || []).find((p) => p.id === projectId) : null;
  const debtId = document.getElementById('f_debt') ? (document.getElementById('f_debt').value || null) : null;
  const debtObj = debtId ? (window.__debtsForEntry || []).find((d) => d.id === debtId) : null;
  const carSplitFinal = carSplitDraft.length ? carSplitDraft.filter((c) => c.checked).map((c) => ({ carId: c.carId, amount: c.amount })) : null;
  const carSplitNames = carSplitFinal ? carSplitFinal.map((s) => {
    const c = (window.__cars || []).find((c) => c.id === s.carId);
    return c ? c.name : s.carId;
  }).join(' & ') : '';

  const entry = {
    id: (duplicateSource && duplicateSource.__editId) || uid(),
    date, categoryId, storeId, amount, description, type,
    categoryName: catObj ? catObj.name : '',
    storeName: payeeObj ? payeeObj.name : '',
    carId, projectId,
    carName: carObj ? carObj.name : carSplitNames,
    projectName: projectObj ? projectObj.name : '',
    debtId, debtName: debtObj ? debtObj.name : (debtId && duplicateSource && duplicateSource.debtName) || '',
    transferDirection: type === 'transfer' ? (window.__transferDirection || 'out') : null,
    carSplit: carSplitFinal,
    receiptLink: entryReceiptLink || null,
    synced: false
  };
  // "Make this recurring": a schedule built from this exact entry — every field, the
  // car / project / split and the description included. This entry is occurrence #1,
  // so lastGeneratedDate starts at it (or at the latest date already passed, for a
  // backdated entry) and nothing gets logged twice.
  const isNewEntry = !(duplicateSource && duplicateSource.__editId);
  let recurringRule = null;
  if (isNewEntry && entryRecurringDraft && entryRecurringDraft.on && document.getElementById('entryRecurringArea')) {
    readEntryRecurringFields();
    const schedule = entryRecurringScheduleFor(date);
    const { lastGenerated } = entryRecurringNextDate(schedule, date);
    recurringRule = {
      id: uid(), ...schedule, lastGeneratedDate: lastGenerated,
      categoryId, categoryName: entry.categoryName,
      storeId: storeId || null, storeName: entry.storeName,
      amount, description, type,
      transferDirection: entry.transferDirection,
      carId: entry.carId || null, carName: entry.carId ? entry.carName : (entry.carSplit && entry.carSplit.length ? entry.carName : ''),
      projectId: entry.projectId || null, projectName: entry.projectName || '',
      carSplit: entry.carSplit && entry.carSplit.length ? entry.carSplit : null,
      debtId: entry.debtId || null, debtName: entry.debtName || '',
      createdFromEntryId: entry.id,
      synced: false
    };
    // Deliberately NOT tagging this entry with recurringId: the server skips notifying
    // for anything carrying one (it treats those as auto-generated), and this first
    // entry was added by hand — the other person should still hear about it.
  }
  await DB.put('entries', entry);
  if (recurringRule) {
    await DB.put('recurring', recurringRule);
    Sync.pushEntry('Recurring', recurringRule).then(() => DB.put('recurring', recurringRule));
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Saving to Sheet…'; }
  const pushed = await Sync.pushEntry('Finance', entry);
  duplicateSource = null; carSplitDraft = []; window.__transferDirection = null; entryRecurringDraft = null;
  entryReceiptFormFor = undefined; entryReceiptDraft = null; entryReceiptFile = null; entryReceiptLink = null; entryReceiptUploading = false; entryReceiptUploadError = null;
  if (!pushed) {
    // The entry IS safely saved on this device either way — nothing is lost — but the
    // Sheet push specifically didn't go through yet. Say so clearly rather than
    // silently navigating away as if everything succeeded; it'll retry automatically
    // in the background, but you should know it hasn't synced yet.
    if (btn) { btn.disabled = false; btn.textContent = 'Save entry'; }
    alert("Saved on this device, but couldn't reach your Sheet just now (check your connection). It'll sync automatically in the background — nothing is lost.");
    currentView = 'main';
    route();
    return;
  }
  if (btn) { btn.textContent = 'Saved ✓'; }
  await new Promise((r) => setTimeout(r, 350)); // brief, so "Saved" is actually visible before the page changes
  currentView = 'main';
  route();
}

// ---------- Categories & Stores manager ----------
let managerTab = 'categories';
let showHiddenCategories = false;
let showHiddenProjects = false;
async function renderCategoriesManager() {
  const allCategories = (await DB.getAll('categories')).sort((a, b) => a.name.localeCompare(b.name));
  const payees = (await DB.getAll('payees')).sort((a, b) => a.name.localeCompare(b.name));
  const allProjects = (await DB.getAll('projects')).sort((a, b) => a.name.localeCompare(b.name));
  const categories = showHiddenCategories ? allCategories : allCategories.filter((c) => !c.hidden);
  const hiddenCount = allCategories.filter((c) => c.hidden).length;
  const missingTypeCount = allCategories.filter((c) => !c.hidden && !c.type).length;
  const projects = showHiddenProjects ? allProjects : allProjects.filter((p) => !p.hidden);
  const hiddenProjectCount = allProjects.filter((p) => p.hidden).length;
  const list = managerTab === 'categories' ? categories : managerTab === 'payees' ? payees : projects;

  const addLabel = managerTab === 'categories' ? 'category' : managerTab === 'payees' ? 'store' : 'project';
  const addFn = managerTab === 'categories' ? 'goAddCategory()' : managerTab === 'payees' ? 'goAddStore()' : 'goAddProject()';

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Categories, Stores & Projects</span></div>
    <div class="chip-row">
      <button class="chip ${managerTab === 'categories' ? 'active' : ''}" onclick="switchManagerTab('categories')">Categories</button>
      <button class="chip ${managerTab === 'payees' ? 'active' : ''}" onclick="switchManagerTab('payees')">Stores</button>
      <button class="chip ${managerTab === 'projects' ? 'active' : ''}" onclick="switchManagerTab('projects')">Projects</button>
    </div>
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="${addFn}"><i class="ti ti-plus"></i> Add ${addLabel}</button>
    ${managerTab === 'categories' && missingTypeCount ? `<div class="card tight" style="background:var(--rose-soft);margin-bottom:8px"><span style="font-size:12px;color:var(--red)"><i class="ti ti-alert-triangle" style="vertical-align:-2px"></i> ${missingTypeCount} categor${missingTypeCount===1?'y has':'ies have'} no type set, so they won't auto-select Expense/Income/Transfer. Tap the flagged ${missingTypeCount===1?'one' : 'ones'} below to fix.</span></div>` : ''}
    ${managerTab === 'categories' && hiddenCount ? `<div class="list-row" onclick="showHiddenCategories=!showHiddenCategories;renderCategoriesManager()" style="margin-bottom:8px"><span style="font-size:12px;color:var(--ink-soft)">${showHiddenCategories ? 'Hide' : 'Show'} ${hiddenCount} hidden categor${hiddenCount===1?'y':'ies'}</span><i class="ti ti-chevron-${showHiddenCategories?'down':'right'}"></i></div>` : ''}
    ${managerTab === 'projects' && hiddenProjectCount ? `<div class="list-row" onclick="showHiddenProjects=!showHiddenProjects;renderCategoriesManager()" style="margin-bottom:8px"><span style="font-size:12px;color:var(--ink-soft)">${showHiddenProjects ? 'Hide' : 'Show'} ${hiddenProjectCount} hidden project${hiddenProjectCount===1?'':'s'}</span><i class="ti ti-chevron-${showHiddenProjects?'down':'right'}"></i></div>` : ''}
    <div>${list.map((item) => managerTab === 'categories' ? renderCategoryListRow(item) : managerTab === 'payees' ? renderPayeeListRow(item) : renderProjectListRow(item)).join('') || '<div class="empty-state">Nothing yet.</div>'}</div>
  `;
}
function switchManagerTab(t) { managerTab = t; renderCategoriesManager(); }

function renderCategoryListRow(c) {
  const missingType = !c.hidden && !c.type;
  return `<div class="list-row" onclick="${c.hidden ? `restoreCategory('${c.id}')` : `goEditCategory('${c.id}')`}" style="${c.hidden ? 'opacity:0.55' : ''}${missingType ? ';outline:1.5px solid var(--red);border-radius:10px' : ''}">
    <div style="display:flex;align-items:center"><div class="icon-badge" style="background:var(--gold-soft)"><i class="ti ${c.icon || 'ti-tag'}"></i></div><span>${esc(c.name)}${c.hidden ? ' (hidden)' : ''}</span></div>
    <span style="font-size:11px;color:${missingType ? 'var(--red)' : 'var(--ink-soft)'};text-transform:capitalize">${c.hidden ? 'Tap to restore' : (missingType ? '⚠ No type set' : (c.type + (c.excludeFromTotals ? ' · excluded' : '')))}</span>
  </div>`;
}
async function restoreCategory(id) {
  const cat = await DB.get('categories', id);
  cat.hidden = false;
  cat.synced = false;
  await DB.put('categories', cat);
  Sync.pushEntry('Categories', cat).then(() => DB.put('categories', cat));
  renderCategoriesManager();
}
function renderPayeeListRow(p) {
  return `<div class="list-row" onclick="goEditStore('${p.id}')">
    <div style="display:flex;align-items:center"><div class="icon-badge" style="background:var(--surface)">${payeeLogoUrl(p) ? `<img src="${payeeLogoUrl(p)}" style="width:100%;height:100%;object-fit:contain;background:var(--surface-raised);border-radius:8px">` : '<i class="ti ti-building-store"></i>'}</div><span>${esc(p.name)}</span></div>
  </div>`;
}

function renderProjectListRow(p) {
  return `<div class="list-row" onclick="${p.hidden ? `restoreProject('${p.id}')` : `goEditProject('${p.id}')`}" style="${p.hidden?'opacity:0.55':''}">
    <div style="display:flex;align-items:center"><div class="icon-badge" style="background:var(--gold-soft)"><i class="ti ti-tools"></i></div><span>${esc(p.name)}${p.hidden?' (hidden)':''}</span></div>
    <span style="font-size:11px;color:var(--ink-soft)">${p.hidden?'Tap to restore':''}</span>
  </div>`;
}
let projectFormEditId = null;
function goAddProject() { projectFormEditId = null; currentView = 'projectForm'; route(); }
function goEditProject(id) { projectFormEditId = id; currentView = 'projectForm'; route(); }
async function renderProjectForm() {
  const existing = projectFormEditId ? await DB.get('projects', projectFormEditId) : null;
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="managerTab='projects';currentView='categories';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${existing ? 'Edit' : 'Add'} project</span></div>
    <div class="field" style="margin-bottom:20px"><label class="field-label">Name</label><input id="project_name" placeholder="e.g. Backyard" value="${existing ? esc(existing.name) : ''}"></div>
    <button class="btn btn-primary" onclick="saveProjectForm()">Save project</button>
    ${existing ? `<button class="btn" style="margin-top:10px;background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="hideProject('${existing.id}')">Hide from lists</button>` : ''}
  `;
}
async function saveProjectForm() {
  const name = document.getElementById('project_name').value.trim();
  if (!name) { alert('Project needs a name.'); return; }
  const p = projectFormEditId ? await DB.get('projects', projectFormEditId) : { id: uid(), hidden: false };
  p.name = name;
  p.synced = false;
  await DB.put('projects', p);
  Sync.pushEntry('Projects', p).then(() => DB.put('projects', p));
  managerTab = 'projects'; currentView = 'categories'; route();
}
async function hideProject(id) {
  if (!confirm('Hide this project from lists? Past entries that used it are unaffected.')) return;
  const p = await DB.get('projects', id);
  p.hidden = true; p.synced = false;
  await DB.put('projects', p);
  Sync.pushEntry('Projects', p).then(() => DB.put('projects', p));
  managerTab = 'projects'; currentView = 'categories'; route();
}
async function restoreProject(id) {
  const p = await DB.get('projects', id);
  p.hidden = false; p.synced = false;
  await DB.put('projects', p);
  Sync.pushEntry('Projects', p).then(() => DB.put('projects', p));
  renderCategoriesManager();
}

// ---------- Init ----------
async function init() {
  renderHeader();
  Sync.onStatusChange(renderSyncPill);
  await Sync.refreshStatus();
  route(); // render immediately with whatever's already local — don't block startup on the network
  Sync.startPolling();
  // The launch sync is a visible run: it shows its progress in the pill from the start
  // (old data → contacting → downloading → updating → recurring → sending → result).
  Sync.beginRun({ visible: true });
  Sync.pullAll().then(async () => {
    // Only NOW — after a real pull attempt — check whether default categories/stores/etc
    // are actually needed. This used to run before the first pull ever had a chance to
    // bring down real data, which meant any device with a temporarily-empty local cache
    // (a cleared browser, a fresh sign-in, anything) looked identical to "genuinely new
    // user" and got seeded with fresh duplicate defaults — which is what caused the
    // repeated category duplication in the Sheet. Now it only seeds if the Sheet itself
    // genuinely had nothing to offer.
    await seedIfEmpty();
    const generated = await processRecurringEntries(); // pull first, so we see any occurrence the Apps Script trigger already generated server-side
    // Push anything this device saved while offline. Skipped when recurring entries were
    // just generated — those are already on their way via their own pushEntry calls,
    // and pushing them a second time in parallel is how duplicate rows happen.
    if (!generated) await Sync.retryAllPending();
    await Sync.endRun();
    if (currentView === 'main') route();
  }).catch(() => Sync.endRun());
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
    // Tapping a notification focuses this window rather than opening a second copy,
    // so the service worker tells us which tab to show once we're back in front.
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'notification-tab' && e.data.tab) goTab(e.data.tab);
    });
  }
  // Opened cold from a notification tap.
  const tabParam = new URLSearchParams(location.search).get('tab');
  if (tabParam) goTab(tabParam);
  // A push token can be rotated by the browser at any time; re-checking on start
  // keeps the stored one current so notifications don't quietly stop months later.
  if (typeof Notify !== 'undefined') Notify.refreshTokenIfOn();
}
// The app doesn't start until Auth confirms a signed-in, approved Google account —
// this is the actual access control. Everything before this point (loading the page
// shell, the sign-in screen itself) works without it; nothing that touches your data
// does.
Auth.init(() => init());

// Mobile keyboards don't shrink the page's layout viewport in most browsers — they just
// overlay it — so a modal positioned with plain "inset:0" ends up flush against the full
// screen bottom, hidden underneath the keyboard, instead of sitting above it. The
// VisualViewport API reports the actually-visible area, so we mirror it into two CSS
// vars (--vvh, --vvtop) that .modal-backdrop uses instead of 100vh/0, keeping any open
// picker sheet (store, category, etc) fully visible and tappable while typing.
function syncViewportHeight() {
  if (!window.visualViewport) return;
  document.documentElement.style.setProperty('--vvh', window.visualViewport.height + 'px');
  document.documentElement.style.setProperty('--vvtop', window.visualViewport.offsetTop + 'px');
}
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncViewportHeight);
  window.visualViewport.addEventListener('scroll', syncViewportHeight);
  syncViewportHeight();
}

// ============ JAZZ MODULE ============
let jazzDuplicate = null;
let jazzPhotoDrafts = [];

function goJazzMain() { currentView = 'main'; route(); }
function goJazzReport() { currentView = 'report'; route(); }

// Every photo across every Jazz issue, newest first, grouped by month. Tapping one
// opens the entry it belongs to — the point is finding "that picture of his ear"
// without remembering which month it was.
async function renderJazzPhotos() {
  const issues = (await DB.getAll('jazzIssues')).filter((i) => !i.deleted);
  const typeById = Object.fromEntries((await DB.getAll('issueTypes')).map((t) => [t.id, t]));
  const photos = [];
  issues.forEach((issue) => {
    const label = (typeById[issue.typeId] || {}).name || 'Issue';
    (issue.photoLinks || []).forEach((link) => {
      // PDFs and other attachments have no thumbnail to show, so the gallery sticks
      // to real images; they're still on the entry itself.
      if (!link || !link.isImage || !link.url) return;
      photos.push({ url: link.url, date: issue.startDate, label, onclick: `openIssue('${issue.id}')` });
    });
    // Photos attached to an update belong in here too, dated by the update rather
    // than by when the issue started.
    (issue.updates || []).forEach((u) => {
      (u.photoLinks || []).forEach((link) => {
        if (!link || !link.isImage || !link.url) return;
        photos.push({ url: link.url, date: u.date || issue.startDate, label, onclick: `openIssue('${issue.id}')` });
      });
    });
  });
  $main.innerHTML = renderPhotoGallery(photos, 'Jazz photos', 'goJazzMain()', 'No photos yet. Add one to an issue and it\'ll show up here.');
}

// Shared by both galleries: group by month, caption each thumbnail with what it
// belongs to, and make the whole tile the tap target.
function renderPhotoGallery(photos, title, backAction, emptyText) {
  photos.sort((a, b) => b.date.localeCompare(a.date));
  const byMonth = {};
  photos.forEach((p) => { const key = (p.date || '').slice(0, 7); (byMonth[key] = byMonth[key] || []).push(p); });
  const months = Object.keys(byMonth).sort().reverse();
  return `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="${backAction}"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${title}</span></div>
    ${photos.length ? months.map((m) => `
      <p class="section-label settings-group">${monthLabelOf(m)}</p>
      <div class="gallery-grid">
        ${byMonth[m].map((p) => `
          <div class="gallery-tile" onclick="${p.onclick}">
            <img src="${p.url}" loading="lazy" alt="${esc(p.label)}">
            <span class="gallery-caption">${esc(p.label)} · ${fmtDate(p.date)}</span>
          </div>`).join('')}
      </div>`).join('') : `<div class="empty-state">${emptyText}</div>`}
  `;
}

function monthLabelOf(key) {
  if (!key) return 'Undated';
  const d = new Date(key + '-01T00:00:00');
  return d.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
}

async function renderJazzMain() {
  const issues = (await DB.getAll('jazzIssues')).sort((a, b) => b.startDate.localeCompare(a.startDate));
  const weighIns = (await getActiveWeightEntries()).filter((w) => w.subject === 'jazz').sort((a, b) => b.date.localeCompare(a.date));
  const issueTypes = await DB.getAll('issueTypes');
  const typeById = Object.fromEntries(issueTypes.map((t) => [t.id, t]));

  const ongoingCount = issues.filter((i) => i.status === 'ongoing').length;
  const latestWeight = weighIns[0] ? weighIns[0].value + ' lbs' : '—';

  const items = [
    ...issues.map((i) => ({ kind: 'issue', date: i.startDate, data: i })),
    ...weighIns.map((w) => ({ kind: 'weight', date: w.date, data: w }))
  ].sort((a, b) => b.date.localeCompare(a.date));

  const byDay = {};
  items.forEach((it) => { (byDay[it.date] = byDay[it.date] || []).push(it); });
  const days = Object.keys(byDay).sort().reverse();

  $main.innerHTML = `
    <div class="stat-grid">
      <div class="stat"><p class="label">Current weight</p><p class="value">${latestWeight}</p></div>
      <div class="stat" style="background:${ongoingCount ? 'var(--gold-soft)' : 'var(--surface-raised)'}"><p class="label" style="color:${ongoingCount ? '#8a6412' : 'var(--ink-soft)'}">Ongoing issues</p><p class="value" style="color:${ongoingCount ? '#8a6412' : 'var(--ink)'}">${ongoingCount}</p></div>
    </div>
    <div style="display:flex;gap:8px;margin-bottom:14px"><button class="btn" style="flex:1;padding:12px 6px" onclick="goJazzReport()"><i class="ti ti-chart-bar"></i> Report</button><button class="btn" style="flex:1;padding:12px 6px" onclick="currentView='jazzPhotos';route()"><i class="ti ti-photo"></i> Photos</button><button class="btn" style="flex:1;padding:12px 6px" onclick="logJazzWeighIn()"><i class="ti ti-scale"></i> Weigh-in</button></div>
    <div class="search-box"><i class="ti ti-search"></i><input id="jazzSearch" placeholder="Search issues, meds, notes..."></div>
    ${collapseAllControls('jazzList')}
    <div id="jazzList">${days.length ? days.map((d, i) => renderJazzDayGroup(d, byDay[d], typeById, dayOpenByDefault(i, byDay[d], jazzItemOngoing))).join('') : '<div class="empty-state">Nothing logged yet. Tap + to add an issue or weigh-in.</div>'}</div>
  `;
  document.getElementById('jazzSearch').addEventListener('input', (e) => filterJazz(e.target.value, days, byDay, typeById));
}

function jazzItemName(it, typeById) {
  if (it.kind === 'weight') return 'Weigh-in';
  return (typeById[it.data.typeId] || {}).name || 'Issue';
}
function jazzItemOngoing(it) {
  return it.kind === 'issue' && it.data.status === 'ongoing';
}

function renderJazzDayGroup(date, dayItems, typeById, openByDefault) {
  const open = openByDefault !== false;
  const summary = daySummaryLabel(dayItems, (it) => jazzItemName(it, typeById));
  const hasOngoing = dayItems.some(jazzItemOngoing);
  return `
    <div class="section-title" style="cursor:pointer" onclick="toggleCollapse(this)">
      <span>${fmtDateYear(date)} <i class="ti collapse-chevron ti-chevron-${open ? 'down' : 'right'}" style="font-size:11px;vertical-align:-1px"></i>${summary ? `<span class="day-summary"> · ${esc(summary)}</span>` : ''}</span>
      <span>${hasOngoing ? '<span class="pill-sm pill-ongoing">Ongoing</span>' : ''}</span>
    </div>
    <div class="collapse-body" style="display:${open ? 'block' : 'none'}">${dayItems.map((it) => renderJazzItem(it, typeById)).join('')}</div>
  `;
}

function renderJazzItem(it, typeById) {
  if (it.kind === 'weight') {
    return `<div class="entry-row"><div class="entry-icon"><i class="ti ti-scale" style="color:var(--ink-soft)"></i></div>
      <div class="entry-body"><div class="entry-top"><span class="entry-title">Weigh-in</span><span class="entry-value">${it.data.value} lbs</span></div>${it.data.note ? `<div class="entry-desc">${esc(it.data.note)}</div>` : ''}</div></div>`;
  }
  const issue = it.data;
  const type = typeById[issue.typeId] || {};
  const firstPhoto = issue.photoLinks && issue.photoLinks.find((p) => p.isImage);
  return `<div class="entry-row" onclick="openIssue('${issue.id}')">
    <div class="entry-icon" style="width:60px;height:60px;border-radius:12px">${firstPhoto ? `<img src="${firstPhoto.url}" style="width:100%;height:100%;object-fit:cover;border-radius:12px">` : `<i class="ti ${type.icon || 'ti-stethoscope'}" style="color:var(--rose);font-size:22px"></i>`}</div>
    <div class="entry-body">
      <div class="entry-top"><span class="entry-title">${esc(type.name || 'Issue')}</span><span class="pill-sm ${issue.status === 'ongoing' ? 'pill-ongoing' : 'pill-resolved'}">${issue.status === 'ongoing' ? 'Ongoing' : 'Resolved'}</span></div>
      <div class="entry-meta">${issue.severity}${issue.medGiven ? ' · meds given' : ''}${issue.vetVisit ? ' · vet visit' : ''}${issue.medCost || issue.vetCost ? ' · ' + fmtMoney((issue.medCost||0)+(issue.vetCost||0)) : ''}</div>
      ${issue.description ? `<div class="entry-desc">${esc(issue.description)}</div>` : ''}
    </div>
  </div>`;
}

function filterJazz(q, days, byDay, typeById) {
  q = q.trim().toLowerCase();
  const list = document.getElementById('jazzList');
  if (!q) { list.innerHTML = days.map((d, i) => renderJazzDayGroup(d, byDay[d], typeById, dayOpenByDefault(i, byDay[d], jazzItemOngoing))).join(''); return; }
  const filtered = {};
  days.forEach((d) => {
    const m = byDay[d].filter((it) => {
      if (it.kind === 'weight') return ('weigh-in ' + (it.data.note||'')).toLowerCase().includes(q);
      const type = typeById[it.data.typeId] || {};
      return `${type.name||''} ${it.data.description||''} ${it.data.medName||''}`.toLowerCase().includes(q);
    });
    if (m.length) filtered[d] = m;
  });
  const keys = Object.keys(filtered);
  list.innerHTML = keys.length ? keys.map((d, i) => renderJazzDayGroup(d, filtered[d], typeById, true)).join('') : '<div class="empty-state">No matches.</div>';
}

async function renderAddIssue() {
  const issueTypes = (await DB.getAll('issueTypes')).filter((t) => !t.hidden && !t.deleted);
  const vetClinics = await DB.getAll('vetClinics');
  const pastIssues = await DB.getAll('jazzIssues');
  const medHistory = [...new Set(pastIssues.map((i) => i.medName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const src = jazzDuplicate;

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goJazzMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${src && src.__editId ? 'Edit' : 'Log an'} issue</span></div>
    <div class="field"><label class="field-label">Started</label><input type="date" id="j_date" value="${src ? src.startDate : todayStr()}"></div>
    <div class="field"><label class="field-label">Issue type</label>
      <button type="button" class="btn" style="text-align:left" onclick="openIssueTypePickerModal()"><span id="j_typeButtonContent">Select…</span></button>
      <input type="hidden" id="j_type" value="${src && src.typeId ? src.typeId : ''}">
    </div>
    <label class="field-label">Severity</label>
    <div class="btn-toggle-row" id="severityToggle">
      <button class="btn-toggle" onclick="selectSeverity(this,'Mild')">Mild</button>
      <button class="btn-toggle" onclick="selectSeverity(this,'Moderate')">Moderate</button>
      <button class="btn-toggle" onclick="selectSeverity(this,'Severe')">Severe</button>
    </div>
    <label class="field-label">Status</label>
    <div class="btn-toggle-row" id="statusToggle">
      <button class="btn-toggle" onclick="selectStatus(this,'ongoing')">Ongoing</button>
      <button class="btn-toggle" onclick="selectStatus(this,'resolved')">Resolved</button>
    </div>
    <div class="field"><label class="field-label">Description</label><textarea id="j_description" placeholder="What's happening, when it started, any pattern...">${src ? esc(src.description||'') : ''}</textarea></div>

    <div class="field-row" style="margin-bottom:14px">
      <div><label class="field-label">Weather</label><select id="j_weather">${['Sunny','Cloudy','Rainy','Snowing'].map((w) => `<option ${src && src.weather===w?'selected':''}>${w}</option>`).join('')}</select></div>
      <div><label class="field-label">Stool</label><select id="j_stool">${['Normal','Diarrhea'].map((s) => `<option ${src && src.stool===s?'selected':''}>${s}</option>`).join('')}</select></div>
    </div>
    <label class="field-label">Snow covered</label>
    <div class="btn-toggle-row" id="snowToggle">
      <button class="btn-toggle" onclick="selectSnow(this,false)">No</button>
      <button class="btn-toggle" onclick="selectSnow(this,true)">Yes</button>
    </div>

    <div class="card tight" style="background:var(--surface)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <label class="field-label" style="margin:0">Medication given</label>
        <button type="button" class="chip" id="medToggle" onclick="toggleMed()">${src && src.medGiven ? 'Yes' : 'No'}</button>
      </div>
      <div id="medFields" style="display:${src && src.medGiven ? 'block' : 'none'}">
        <div style="display:flex;gap:6px;margin-bottom:8px">
          <select id="j_medName" style="flex:1">
            ${medHistory.map((m) => `<option ${src && src.medName===m?'selected':''}>${esc(m)}</option>`).join('')}
            ${src && src.medName && !medHistory.includes(src.medName) ? `<option selected>${esc(src.medName)}</option>` : ''}
          </select>
          <button type="button" class="btn" style="width:44px;flex-shrink:0;padding:0" onclick="openMedicationModal()"><i class="ti ti-plus"></i></button>
        </div>
        <input id="j_medCost" type="number" step="0.01" placeholder="Cost (optional)" value="${src && src.medCost ? src.medCost : ''}">
      </div>
    </div>

    <div class="card tight" style="background:var(--surface)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <label class="field-label" style="margin:0">Vet visit linked</label>
        <button type="button" class="chip" id="vetToggle" onclick="toggleVet()">${src && src.vetVisit ? 'Yes' : 'No'}</button>
      </div>
      <div id="vetFields" style="display:${src && src.vetVisit ? 'block' : 'none'}">
        <div style="display:flex;gap:6px;margin-bottom:8px">
          <select id="j_vetClinic" style="flex:1">
            ${vetClinics.map((c) => `<option value="${c.id}" ${src && src.vetClinicId===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}
          </select>
          <button type="button" class="btn" style="width:44px;flex-shrink:0;padding:0" onclick="openVetClinicModal()"><i class="ti ti-plus"></i></button>
        </div>
        <input id="j_vetCost" type="number" step="0.01" placeholder="Cost (optional)" value="${src && src.vetCost ? src.vetCost : ''}">
      </div>
    </div>

    ${renderExistingLinksGrid(src && src.photoLinks, 'jazz', 'Existing photos (tap × to remove)')}
    <label class="field-label">Add photos</label>
    <div class="photo-grid" id="jazzPhotoGrid">${renderPhotoGrid(jazzPhotoDrafts, 'jazz')}</div>

    <button class="btn btn-primary" id="saveIssueBtn" onclick="saveIssue()">${src && src.__editId ? 'Save changes' : 'Save entry'}</button>
  `;
  selectSeverity(document.querySelector('#severityToggle .btn-toggle'), src ? src.severity : 'Mild');
  selectStatus(document.querySelector('#statusToggle .btn-toggle'), src ? src.status : 'ongoing');
  selectSnow(document.querySelector('#snowToggle .btn-toggle'), src ? !!src.snowCovered : false);
  window.__medGiven = src ? !!src.medGiven : false;
  window.__vetVisit = src ? !!src.vetVisit : false;
  window.__issueTypesCache = issueTypes;
  updateIssueTypeButtonDisplay();
  if (src && src.__editId) {
    // Correctly select the matching toggle button (not always the first) when editing
    const sevIdx = { Mild: 0, Moderate: 1, Severe: 2 }[src.severity] || 0;
    selectSeverity(document.querySelectorAll('#severityToggle .btn-toggle')[sevIdx], src.severity);
    const statIdx = src.status === 'resolved' ? 1 : 0;
    selectStatus(document.querySelectorAll('#statusToggle .btn-toggle')[statIdx], src.status);
    const snowIdx = src.snowCovered ? 1 : 0;
    selectSnow(document.querySelectorAll('#snowToggle .btn-toggle')[snowIdx], !!src.snowCovered);
  }
}

function selectSeverity(btn, val) { btn.parentElement.querySelectorAll('.btn-toggle').forEach((b) => b.classList.remove('active-neutral')); if (btn) btn.classList.add('active-neutral'); window.__severity = val; }
function selectStatus(btn, val) { btn.parentElement.querySelectorAll('.btn-toggle').forEach((b) => b.classList.remove('active-neutral')); if (btn) btn.classList.add('active-neutral'); window.__status = val; }
function selectSnow(btn, val) { btn.parentElement.querySelectorAll('.btn-toggle').forEach((b) => b.classList.remove('active-neutral')); if (btn) btn.classList.add('active-neutral'); window.__snowCovered = val; }
function toggleMed() { window.__medGiven = !window.__medGiven; document.getElementById('medToggle').textContent = window.__medGiven ? 'Yes' : 'No'; document.getElementById('medFields').style.display = window.__medGiven ? 'block' : 'none'; }
function openMedicationModal() {
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:6px">Add medication</p>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:14px">Include dosage/frequency if useful, e.g. "Apoquel (1 tab, twice daily)". It'll be remembered for next time.</p>
    <div class="field"><label class="field-label">Name</label><input id="med_name" placeholder="Medication name"></div>
    <button class="btn btn-primary" onclick="saveMedicationInline()">Add</button>
  `;
  openModal();
}
function saveMedicationInline() {
  const name = document.getElementById('med_name').value.trim();
  if (!name) { alert('Name is required.'); return; }
  closeModal();
  const sel = document.getElementById('j_medName');
  if (sel) {
    const opt = document.createElement('option');
    opt.value = name; opt.textContent = name;
    sel.appendChild(opt);
    sel.value = name;
  }
}
function toggleVet() { window.__vetVisit = !window.__vetVisit; document.getElementById('vetToggle').textContent = window.__vetVisit ? 'Yes' : 'No'; document.getElementById('vetFields').style.display = window.__vetVisit ? 'block' : 'none'; }

function openVetClinicModal() {
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:16px">Add vet clinic</p>
    <div class="field"><label class="field-label">Name</label><input id="vc_name" placeholder="e.g. Carleton Place Veterinary Hospital"></div>
    <button class="btn btn-primary" onclick="saveVetClinic()">Save</button>
  `;
  openModal();
}
async function saveVetClinic() {
  const name = document.getElementById('vc_name').value.trim();
  if (!name) { alert('Name is required.'); return; }
  const c = { id: uid(), name, synced: false };
  await DB.put('vetClinics', c);
  Sync.pushEntry('VetClinics', c).then(() => DB.put('vetClinics', c));
  closeModal();
  renderAddIssue().then(() => {
    const btn = document.getElementById('vetToggle');
    if (btn && btn.textContent !== 'Yes') toggleVet();
    const sel = document.getElementById('j_vetClinic'); if (sel) sel.value = c.id;
  });
}

function renderPhotoGrid(drafts, prefix) {
  const statuses = photoUploadStatus[prefix] || [];
  const errors = photoUploadErrors[prefix] || [];
  let html = drafts.map((d, i) => {
    const failed = statuses[i] === 'failed';
    const isMain = i === 0;
    // A PDF has no picture to preview, so it shows as a file tile instead of a
    // broken image — the upload and the saved link work exactly the same either way.
    const isImageDraft = String(d).startsWith('data:image/');
    return `<div class="photo-slot" style="position:relative">
      ${isImageDraft ? `<img src="${d}">` : `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:100%;width:100%;background:var(--surface-raised)"><i class="ti ti-file-type-pdf" style="font-size:26px;color:var(--red)"></i><span style="font-size:9px;font-weight:700;color:var(--ink-soft)">PDF</span></div>`}
      ${!isMain ? `<button type="button" title="Set as main photo" onclick="setMainDraftPhoto('${prefix}',${i})" style="position:absolute;top:4px;left:4px;width:22px;height:22px;border-radius:50%;background:rgba(43,38,64,0.75);border:none;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0"><i class="ti ti-star" style="color:white;font-size:12px"></i></button>` : `<div title="Main photo — shown in lists" style="position:absolute;top:4px;left:4px;width:22px;height:22px;border-radius:50%;background:var(--gold);display:flex;align-items:center;justify-content:center"><i class="ti ti-star-filled" style="color:white;font-size:12px"></i></div>`}
      <button type="button" title="Remove" onclick="removeDraftPhoto('${prefix}',${i})" style="position:absolute;bottom:4px;right:4px;width:22px;height:22px;border-radius:50%;background:rgba(43,38,64,0.75);border:none;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0"><i class="ti ti-x" style="color:white;font-size:13px"></i></button>
      ${failed ? `<button type="button" onclick="alert('Upload failed: ${esc((errors[i] || 'unknown reason').replace(/'/g, "\\'"))}')" title="Tap for the reason" style="position:absolute;top:4px;right:4px;width:20px;height:20px;border-radius:50%;background:var(--red);border:none;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0"><i class="ti ti-alert-triangle" style="color:white;font-size:12px"></i></button>` : ''}
    </div>`;
  }).join('');
  const maxDrafts = prefix === 'noahVisit' ? 10 : 6; // a visit often comes with a few report pages as well as photos
  if (drafts.length < maxDrafts) html += `<div class="photo-slot" onclick="document.getElementById('${prefix}FileInput').click()"><i class="ti ti-plus"></i></div>`;
  html += `<input type="file" id="${prefix}FileInput" accept="image/*,.pdf" multiple style="display:none" onchange="handlePhotoUpload(event,'${prefix}')">`;
  return html;
}
function getPhotoDraftArray(prefix) {
  if (prefix === 'jazz') return jazzPhotoDrafts;
  if (prefix === 'docs') return docFileDrafts;
  if (prefix === 'buildTop') return buildTopPhotoDrafts;
  if (prefix === 'buildSub') return buildSubPhotoDrafts;
  if (prefix === 'buildExp') return buildExpPhotoDrafts;
  if (prefix === 'noahIssue') return noahIssuePhotoDrafts;
  if (prefix === 'noahMilestone') return noahMilestonePhotoDrafts;
  if (prefix === 'jazzUpdate') return jazzUpdatePhotoDrafts;
  if (prefix === 'noahUpdate') return noahUpdatePhotoDrafts;
  if (prefix === 'noahVisit') return noahVisitPhotoDrafts;
  return garagePhotoDrafts; // 'garage' (add vehicle) and 'garage2' (add cost) share the same draft array, cleared on save
}
// Which Drive folder each context's uploads land in. 'docs' isn't listed here since its
// folder name is dynamic (whatever the person is naming/renaming their Documents folder
// to) rather than fixed — see handlePhotoUpload below.
const PHOTO_LINK_CONTEXT = {
  jazz: { folder: 'Jazz Photos' },
  garage: { folder: 'Vehicle Photos' },
  garage2: { folder: 'Garage Receipts' },
  buildTop: { folder: 'Build Photos' },
  buildSub: { folder: 'Build Photos' },
  buildExp: { folder: 'Build Receipts' },
  noahIssue: { folder: 'Noah Photos' },
  noahMilestone: { folder: 'Noah Photos' },
  jazzUpdate: { folder: 'Jazz Photos' },
  noahUpdate: { folder: 'Noah Photos' },
  noahVisit: { folder: 'Noah Visits' }
};
let pendingPhotoUploads = { jazz: [], garage: [], garage2: [], docs: [], buildTop: [], buildSub: [], buildExp: [], noahIssue: [], noahMilestone: [], jazzUpdate: [], noahUpdate: [], noahVisit: [] }; // in-flight upload promises, per context — Save must await these before finishing
let photoUploadStatus = { jazz: [], garage: [], garage2: [], docs: [], buildTop: [], buildSub: [], buildExp: [], noahIssue: [], noahMilestone: [], jazzUpdate: [], noahUpdate: [], noahVisit: [] }; // parallel to each context's draft array: 'pending' | 'ok' | 'failed'
let photoUploadErrors = { jazz: [], garage: [], garage2: [], docs: [], buildTop: [], buildSub: [], buildExp: [], noahIssue: [], noahMilestone: [], jazzUpdate: [], noahUpdate: [], noahVisit: [] }; // parallel too — the actual reason, so it's reportable without a dev console
// Kept index-aligned with the draft array (photoUploadLinks[prefix][i] corresponds to
// drafts[i]), so removing or reordering a photo can't accidentally mix up which link
// belongs to which preview — a real bug in the earlier version, where links were just
// appended in whatever order uploads happened to finish, not the order shown on screen.
let photoUploadLinks = { jazz: [], garage: [], garage2: [], docs: [], buildTop: [], buildSub: [], buildExp: [], noahIssue: [], noahMilestone: [], jazzUpdate: [], noahUpdate: [], noahVisit: [] };

// Shrinks a photo to a reasonable size before it ever gets uploaded — a modern phone
// photo is routinely 3-5MB, sent as one uncompressed request that's genuinely prone to
// timing out on weak signal. Resizing to a sane max dimension and re-compressing as JPEG
// typically brings that down to a few hundred KB, which is far more resilient. PDFs pass
// through untouched, since this only applies to actual images.
function compressImageDataUrl(dataUrl, maxDim = 1600, quality = 0.82) {
  return new Promise((resolve) => {
    if (!dataUrl.startsWith('data:image/')) { resolve(dataUrl); return; }
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width > height) { height = Math.round(height * maxDim / width); width = maxDim; }
        else { width = Math.round(width * maxDim / height); height = maxDim; }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => resolve(dataUrl); // fall back to the original rather than lose the photo
    img.src = dataUrl;
  });
}

function handlePhotoUpload(e, prefix) {
  const files = Array.from(e.target.files);
  const target = getPhotoDraftArray(prefix);
  const ctx = PHOTO_LINK_CONTEXT[prefix];
  const uploadFolder = prefix === 'docs' ? (currentDocFolderName.trim() || 'Uncategorized') : (ctx && ctx.folder);
  const uploadRoot = prefix === 'docs' ? 'Homebase Documents' : undefined;
  let remaining = files.length;
  files.forEach((f) => {
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = await compressImageDataUrl(reader.result);
      const idx = target.length;
      target.push(dataUrl);
      if (photoUploadStatus[prefix]) photoUploadStatus[prefix][idx] = 'pending';
      if (prefix === 'docs') docFileNameOverrides[idx] = f.name ? f.name.replace(/\.[^/.]+$/, '') : 'Untitled'; // strip extension — it's implied by the type badge
      if (--remaining === 0) { const g = document.getElementById(prefix + 'PhotoGrid'); if (g) g.innerHTML = prefix === 'docs' ? renderDocNewFilesGrid() : renderPhotoGrid(target, prefix); }
      if (uploadFolder) {
        const uploadPromise = Sync.uploadPhoto(dataUrl, uploadFolder, f.name || 'photo', uploadRoot).then((result) => {
          if (result.ok) {
            if (photoUploadLinks[prefix]) photoUploadLinks[prefix][idx] = { url: result.url, viewUrl: result.viewUrl, isImage: result.isImage, name: f.name || '' };
            if (photoUploadStatus[prefix]) photoUploadStatus[prefix][idx] = 'ok';
          } else {
            if (photoUploadStatus[prefix]) photoUploadStatus[prefix][idx] = 'failed';
            if (photoUploadErrors[prefix]) photoUploadErrors[prefix][idx] = result.error;
          }
          const g = document.getElementById(prefix + 'PhotoGrid');
          if (g) g.innerHTML = prefix === 'docs' ? renderDocNewFilesGrid() : renderPhotoGrid(target, prefix);
        });
        if (pendingPhotoUploads[prefix]) pendingPhotoUploads[prefix].push(uploadPromise);
      }
    };
    reader.readAsDataURL(f);
  });
}
// Removes a photo you've picked but haven't saved yet — works whether it's still
// uploading, already uploaded, or failed. This is also how you recover from a failed
// upload: remove it, then add the photo again for a fresh attempt.
function removeDraftPhoto(prefix, index) {
  const target = getPhotoDraftArray(prefix);
  target.splice(index, 1);
  if (photoUploadStatus[prefix]) photoUploadStatus[prefix].splice(index, 1);
  if (photoUploadLinks[prefix]) photoUploadLinks[prefix].splice(index, 1);
  if (photoUploadErrors[prefix]) photoUploadErrors[prefix].splice(index, 1);
  if (prefix === 'docs') docFileNameOverrides.splice(index, 1);
  const g = document.getElementById(prefix + 'PhotoGrid');
  if (g) g.innerHTML = prefix === 'docs' ? renderDocNewFilesGrid() : renderPhotoGrid(target, prefix);
}
// Moves a photo to the front — the first photo is what shows as the "main" one in lists.
function setMainDraftPhoto(prefix, index) {
  const target = getPhotoDraftArray(prefix);
  const arrays = [target, photoUploadStatus[prefix], photoUploadLinks[prefix], photoUploadErrors[prefix]];
  arrays.forEach((arr) => { if (arr && arr.length > index) { const [item] = arr.splice(index, 1); arr.unshift(item); } });
  const g = document.getElementById(prefix + 'PhotoGrid');
  if (g) g.innerHTML = renderPhotoGrid(target, prefix);
}
// Returns how many photos in this context failed to reach Drive — callers use this right
// before saving to warn the person instead of silently saving with a gap in photoLinks.
function countFailedUploads(prefix) {
  return (photoUploadStatus[prefix] || []).filter((s) => s === 'failed').length;
}
// Call before finalizing a save — waits for any still-uploading photos in this context
// so the saved record's photoLinks reflects everything, not just whatever had finished
// by the moment Save was tapped. Also clears the tracking list once done.
async function waitForPendingUploads(prefix) {
  const pending = pendingPhotoUploads[prefix] || [];
  if (pending.length) await Promise.all(pending);
  pendingPhotoUploads[prefix] = [];
}

// Shared "view existing photos / remove one / add new ones" manager for the three
// multi-photo forms (Jazz issue, Vehicle, Garage cost). Tracks which existing link
// indices got removed in THIS edit session — the actual removal only takes effect
// when the form is saved, so backing out is always safe.
let existingLinksRemoved = { jazz: [], vehicle: [], cost: [], docFolder: [], buildTop: [], buildSub: [], buildExp: [], noahIssue: [], noahMilestone: [], jazzUpdate: [], noahUpdate: [], noahVisit: [] };

// Clears every parallel array for one photo context in a single call. Opening a fresh
// form has to reset all four or a previous form's links leak into the new record —
// easy to get wrong one line at a time, which is why Noah's screens call this instead.
function resetPhotoContext(prefix) {
  photoUploadLinks[prefix] = [];
  pendingPhotoUploads[prefix] = [];
  photoUploadStatus[prefix] = [];
  photoUploadErrors[prefix] = [];
  existingLinksRemoved[prefix] = [];
}

function renderExistingLinksGrid(links, context, label) {
  if (!links || !links.length) return '';
  const visible = links.map((l, i) => ({ l, i })).filter(({ i }) => !existingLinksRemoved[context].includes(i));
  if (!visible.length) return '';
  return `
    <label class="field-label">${label}</label>
    <div class="photo-grid" style="margin-bottom:14px">
      ${visible.map(({ l, i }) => `
        <div class="photo-slot" style="position:relative">
          ${l.isImage
            ? `<a href="${l.viewUrl || l.url}" target="_blank" rel="noopener"><img src="${l.url}"></a>`
            : `<a href="${l.viewUrl || l.url}" target="_blank" rel="noopener" style="display:flex;align-items:center;justify-content:center;height:100%;background:var(--surface)"><i class="ti ti-file-text" style="font-size:24px;color:var(--ink-soft)"></i></a>`}
          <div onclick="removeExistingLink('${context}', ${i})" style="position:absolute;top:4px;right:4px;width:22px;height:22px;border-radius:50%;background:rgba(43,38,64,0.75);display:flex;align-items:center;justify-content:center;cursor:pointer"><i class="ti ti-x" style="color:white;font-size:13px"></i></div>
        </div>
      `).join('')}
    </div>
  `;
}
function removeExistingLink(context, index) {
  existingLinksRemoved[context].push(index);
  if (context === 'jazz') renderAddIssue();
  else if (context === 'vehicle') renderAddVehicle();
  else if (context === 'cost') renderAddCost();
  else if (context === 'docFolder') renderDocFolderForm();
  else if (context === 'buildTop') renderAddBuild();
  else if (context === 'buildSub') renderAddSubBuild();
  else if (context === 'buildExp') renderAddBuildExpense();
  else if (context === 'noahIssue') renderAddNoahIssue();
  else if (context === 'noahMilestone') renderAddNoahMilestone();
  else if (context === 'jazzUpdate') { captureJazzUpdateDraft(); renderAddJazzUpdate(); }
  else if (context === 'noahUpdate') { captureNoahUpdateDraft(); renderAddNoahUpdate(); }
  else if (context === 'noahVisit') renderAddNoahVisit();
}
function keptExistingLinks(links, context) {
  if (!links) return [];
  return links.filter((_, i) => !existingLinksRemoved[context].includes(i));
}

const ISSUE_ICON_CHOICES = ['ti-stethoscope', 'ti-droplet', 'ti-brain', 'ti-eye', 'ti-ear', 'ti-bone', 'ti-nose', 'ti-bug'];
let issueTypeModalEditId = null;
let issueTypeModalIcon = 'ti-stethoscope';
let issueTypeModalReturnToAdd = false;

function openIssueTypeModal(returnToAdd) {
  issueTypeModalEditId = null;
  issueTypeModalIcon = 'ti-stethoscope';
  issueTypeModalReturnToAdd = !!returnToAdd;
  renderIssueTypeModal();
  openModal();
}
async function editIssueTypeModal(id) {
  issueTypeModalEditId = id;
  const t = await DB.get('issueTypes', id);
  issueTypeModalIcon = t.icon || 'ti-stethoscope';
  issueTypeModalReturnToAdd = false;
  renderIssueTypeModal();
  openModal();
}
async function renderIssueTypeModal() {
  const existing = issueTypeModalEditId ? await DB.get('issueTypes', issueTypeModalEditId) : null;
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:16px">${existing ? 'Edit' : 'Add'} issue type</p>
    <div class="field"><label class="field-label">Name</label><input id="itype_name" placeholder="e.g. Skin" value="${existing ? esc(existing.name) : ''}"></div>
    <label class="field-label">Icon</label>
    <div id="itypeIconPicker" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px">
      ${ISSUE_ICON_CHOICES.map((ic) => `<button type="button" onclick="selectIssueTypeIcon('${ic}', event)" style="width:38px;height:38px;border-radius:10px;display:flex;align-items:center;justify-content:center;border:1px solid var(--line);background:${ic === issueTypeModalIcon ? 'var(--rose-soft)' : 'var(--surface-raised)'}"><i class="ti ${ic}"></i></button>`).join('')}
    </div>
    <button class="btn btn-primary" id="saveIssueTypeBtn" style="margin-bottom:10px" onclick="saveIssueTypeModal()">Save</button>
    ${existing ? `<button class="btn" style="margin-bottom:10px;background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="hideIssueTypeModal('${existing.id}')">Hide from list</button>` : ''}
    <button class="btn" onclick="closeModal()">Cancel</button>
  `;
}
function selectIssueTypeIcon(ic, evt) {
  issueTypeModalIcon = ic;
  document.querySelectorAll('#itypeIconPicker button').forEach((b) => { b.style.background = 'var(--surface-raised)'; });
  if (evt && evt.currentTarget) evt.currentTarget.style.background = 'var(--rose-soft)';
}
let issueTypeSaving = false;
async function saveIssueTypeModal() {
  if (issueTypeSaving) return;
  const name = document.getElementById('itype_name').value.trim();
  if (!name) { alert('Issue type needs a name.'); return; }
  const all = await DB.getAll('issueTypes');
  const dupe = all.find((t) => !t.hidden && t.name.trim().toLowerCase() === name.toLowerCase() && t.id !== issueTypeModalEditId);
  if (dupe && !confirm(`"${dupe.name}" already exists as an issue type. Add another one with the same name anyway?`)) return;
  issueTypeSaving = true;
  const btn = document.getElementById('saveIssueTypeBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  const t = issueTypeModalEditId ? await DB.get('issueTypes', issueTypeModalEditId) : { id: uid(), hidden: false };
  t.name = name;
  t.icon = issueTypeModalIcon;
  t.synced = false;
  await DB.put('issueTypes', t);
  Sync.pushEntry('IssueTypes', t).then(() => DB.put('issueTypes', t));
  issueTypeSaving = false;
  closeModal();
  if (issueTypeModalReturnToAdd) {
    renderAddIssue().then(() => { const sel = document.getElementById('j_type'); if (sel) sel.value = t.id; });
  } else if (moreView === 'issueTypes') {
    renderIssueTypesManager();
  }
}
async function hideIssueTypeModal(id) {
  if (!confirm('Hide this issue type from lists? Past issues that used it are unaffected.')) return;
  const t = await DB.get('issueTypes', id);
  t.hidden = true;
  t.synced = false;
  await DB.put('issueTypes', t);
  Sync.pushEntry('IssueTypes', t).then(() => DB.put('issueTypes', t));
  closeModal();
  if (moreView === 'issueTypes') renderIssueTypesManager();
}

let showHiddenIssueTypes = false;
// Finds groups of same-named (case-insensitive, trimmed) records in a store, keeps ONE
// per group as the "keeper" (preferring a non-hidden one, then whichever one is already
// referenced by the most dependent records, to minimize how many need rewriting), points
// every dependent record's reference field at the keeper instead, and only THEN deletes
// the now-unreferenced duplicates for real — not just hides them. Reused for Jazz issue
// types, Garage expense types, and Garage repair types; `dependents` describes every
// place that stores an ID pointing at this entity.
async function mergeDuplicatesByName(store, sheetName, dependents) {
  const all = await DB.getAll(store);
  const active = all.filter((r) => !r.deleted);
  const groups = {};
  active.forEach((r) => {
    const key = (r.name || '').trim().toLowerCase();
    if (!key) return;
    (groups[key] = groups[key] || []).push(r);
  });

  let mergedGroups = 0, reassignedRecords = 0, deletedDuplicates = 0;

  for (const key of Object.keys(groups)) {
    const group = groups[key];
    if (group.length < 2) continue;

    // Count how many dependent records currently reference each candidate, so the
    // keeper is whichever one needs the FEWEST records rewritten — pure efficiency,
    // doesn't change the outcome, just less work done.
    const refCounts = {};
    for (const cand of group) refCounts[cand.id] = 0;
    for (const dep of dependents) {
      const records = await DB.getAll(dep.store);
      records.forEach((rec) => { if (refCounts[rec[dep.field]] !== undefined) refCounts[rec[dep.field]]++; });
    }
    group.sort((a, b) => {
      if (!!a.hidden !== !!b.hidden) return a.hidden ? 1 : -1; // prefer a visible one as keeper
      return (refCounts[b.id] || 0) - (refCounts[a.id] || 0);
    });
    const keeper = group[0];
    const dupes = group.slice(1);
    if (!dupes.length) continue;
    mergedGroups++;

    for (const dep of dependents) {
      const records = await DB.getAll(dep.store);
      for (const rec of records) {
        if (dupes.some((d) => d.id === rec[dep.field])) {
          rec[dep.field] = keeper.id;
          rec.synced = false;
          await DB.put(dep.store, rec);
          Sync.pushEntry(dep.sheet, rec).then(() => { rec.synced = true; DB.put(dep.store, rec); });
          reassignedRecords++;
        }
      }
    }

    // Keeper stays visible even if it happened to be a hidden copy that just won on
    // reference count — a merge shouldn't leave the survivor invisible.
    if (keeper.hidden) { keeper.hidden = false; keeper.synced = false; await DB.put(store, keeper); Sync.pushEntry(sheetName, keeper).then(() => DB.put(store, keeper)); }

    for (const dupe of dupes) {
      dupe.deleted = true;
      dupe.synced = false;
      await DB.put(store, dupe);
      Sync.pushEntry(sheetName, dupe).then(() => DB.put(store, dupe));
      deletedDuplicates++;
    }
  }

  return { mergedGroups, reassignedRecords, deletedDuplicates };
}

async function cleanUpIssueTypeDuplicates() {
  if (!confirm('Merge duplicate issue types (same name)? Any Jazz entries using a duplicate get moved to the one kept, then the extras are permanently deleted — not just hidden.')) return;
  const result = await mergeDuplicatesByName('issueTypes', 'IssueTypes', [{ store: 'jazzIssues', field: 'typeId', sheet: 'Jazz' }]);
  alert(result.mergedGroups ? `Done. Merged ${result.mergedGroups} duplicate name${result.mergedGroups===1?'':'s'}, moved ${result.reassignedRecords} Jazz entr${result.reassignedRecords===1?'y':'ies'}, removed ${result.deletedDuplicates} duplicate type${result.deletedDuplicates===1?'':'s'}.` : 'No duplicates found — nothing to merge.');
  renderIssueTypesManager();
}

async function cleanUpExpenseRepairDuplicates() {
  if (!confirm('Merge duplicate expense AND repair types (same name)? Any Garage costs using a duplicate get moved to the one kept, then the extras are permanently deleted — not just hidden.')) return;
  const expenseResult = await mergeDuplicatesByName('expenseTypes', 'ExpenseTypes', [{ store: 'garageCosts', field: 'expenseTypeId', sheet: 'GarageCosts' }]);
  const repairResult = await mergeDuplicatesByName('repairTypes', 'RepairTypes', [{ store: 'garageCosts', field: 'repairTypeId', sheet: 'GarageCosts' }]);
  const totalGroups = expenseResult.mergedGroups + repairResult.mergedGroups;
  const totalReassigned = expenseResult.reassignedRecords + repairResult.reassignedRecords;
  const totalDeleted = expenseResult.deletedDuplicates + repairResult.deletedDuplicates;
  alert(totalGroups ? `Done. Merged ${totalGroups} duplicate name${totalGroups===1?'':'s'} across expense/repair types, moved ${totalReassigned} garage cost${totalReassigned===1?'':'s'}, removed ${totalDeleted} duplicate type${totalDeleted===1?'':'s'}.` : 'No duplicates found — nothing to merge.');
  renderExpenseRepairManager();
}

async function renderIssueTypesManager() {
  const all = (await DB.getAll('issueTypes')).filter((t) => !t.deleted).sort((a, b) => a.name.localeCompare(b.name));
  const list = showHiddenIssueTypes ? all : all.filter((t) => !t.hidden);
  const hiddenCount = all.filter((t) => t.hidden).length;
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMoreMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Issue types</span></div>
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="openIssueTypeModal(false)"><i class="ti ti-plus"></i> Add issue type</button>
    <button class="btn" style="margin-bottom:14px" onclick="cleanUpIssueTypeDuplicates()"><i class="ti ti-git-merge"></i> Merge duplicate names</button>
    ${hiddenCount ? `<div class="list-row" onclick="showHiddenIssueTypes=!showHiddenIssueTypes;renderIssueTypesManager()" style="margin-bottom:8px"><span style="font-size:12px;color:var(--ink-soft)">${showHiddenIssueTypes?'Hide':'Show'} ${hiddenCount} hidden</span><i class="ti ti-chevron-${showHiddenIssueTypes?'down':'right'}"></i></div>` : ''}
    <div>${list.map((t) => `<div class="list-row" style="${t.hidden?'opacity:0.55':''}" onclick="${t.hidden ? `restoreIssueType('${t.id}')` : `editIssueTypeModal('${t.id}')`}"><span><i class="ti ${t.icon||'ti-stethoscope'}"></i> ${esc(t.name)}${t.hidden?' (hidden)':''}</span><i class="ti ti-chevron-right"></i></div>`).join('') || '<div class="empty-state">None yet.</div>'}</div>
  `;
}
async function restoreIssueType(id) {
  const t = await DB.get('issueTypes', id);
  t.hidden = false;
  t.synced = false;
  await DB.put('issueTypes', t);
  Sync.pushEntry('IssueTypes', t).then(() => DB.put('issueTypes', t));
  renderIssueTypesManager();
}

async function saveIssue() {
  const btn = document.getElementById('saveIssueBtn');
  const originalBtnText = (jazzDuplicate && jazzDuplicate.__editId) ? 'Save changes' : 'Save entry';
  if (pendingPhotoUploads.jazz && pendingPhotoUploads.jazz.length && btn) {
    btn.disabled = true; btn.textContent = 'Finishing photo upload…';
  }
  await waitForPendingUploads('jazz');
  if (btn) { btn.disabled = false; btn.textContent = originalBtnText; }
  const failedCount = countFailedUploads('jazz');
  if (failedCount > 0) {
    const proceed = confirm(`${failedCount} photo${failedCount===1?'':'s'} couldn't reach Drive (check your connection) and will only be visible on this device. Save anyway? Cancel to try uploading again first.`);
    if (!proceed) return;
  }
  const typeId = document.getElementById('j_type').value;
  const startDate = document.getElementById('j_date').value || todayStr();
  const isEdit = jazzDuplicate && jazzDuplicate.__editId;
  const issue = {
    id: isEdit ? jazzDuplicate.__editId : uid(),
    typeId, startDate,
    endDate: isEdit ? jazzDuplicate.endDate : null,
    severity: window.__severity || 'Mild', status: window.__status || 'ongoing',
    description: document.getElementById('j_description').value.trim(),
    weather: document.getElementById('j_weather').value,
    snowCovered: !!window.__snowCovered,
    stool: document.getElementById('j_stool').value,
    medGiven: !!window.__medGiven,
    medName: window.__medGiven ? document.getElementById('j_medName').value : '',
    medCost: window.__medGiven ? parseFloat(document.getElementById('j_medCost').value) || 0 : 0,
    vetVisit: !!window.__vetVisit,
    vetClinicId: window.__vetVisit ? document.getElementById('j_vetClinic').value : null,
    vetCost: window.__vetVisit ? parseFloat(document.getElementById('j_vetCost').value) || 0 : 0,
    photos: [...jazzPhotoDrafts],
    photoLinks: [...keptExistingLinks(isEdit && jazzDuplicate.photoLinks ? jazzDuplicate.photoLinks : [], 'jazz'), ...photoUploadLinks.jazz.filter(Boolean)],
    updates: isEdit ? jazzDuplicate.updates || [] : [],
    synced: false
  };
  await DB.put('jazzIssues', issue);
  Sync.pushEntry('Jazz', issue).then(() => DB.put('jazzIssues', issue));
  jazzPhotoDrafts = []; photoUploadLinks.jazz = []; existingLinksRemoved.jazz = []; window.__medGiven = false; window.__vetVisit = false; window.__snowCovered = false; jazzDuplicate = null;
  currentView = isEdit ? 'issueDetail' : 'main';
  if (isEdit) currentIssueId = issue.id;
  route();
}
function editIssue(id) {
  DB.get('jazzIssues', id).then((issue) => {
    jazzDuplicate = { ...issue, __editId: issue.id };
    jazzPhotoDrafts = []; photoUploadLinks.jazz = []; pendingPhotoUploads.jazz = []; photoUploadStatus.jazz = []; photoUploadErrors.jazz = []; existingLinksRemoved.jazz = [];
    currentView = 'addIssue'; route();
  });
}

let currentIssueId = null;
function openIssue(id) { currentIssueId = id; currentView = 'issueDetail'; route(); }

async function renderIssueDetail() {
  const issue = await DB.get('jazzIssues', currentIssueId);
  const types = await DB.getAll('issueTypes');
  const type = types.find((t) => t.id === issue.typeId) || {};
  const days = Math.max(1, Math.round((new Date(issue.endDate || todayStr()) - new Date(issue.startDate)) / 86400000) + 1);

  $main.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <div class="back" style="cursor:pointer" onclick="goJazzMain()"><i class="ti ti-arrow-left"></i> <i class="ti ${type.icon||'ti-stethoscope'}" style="margin-left:8px"></i> <span style="font-family:'Fraunces',serif;font-size:16px;margin-left:6px">${esc(type.name||'Issue')}</span></div>
      <span class="pill-sm ${issue.status === 'ongoing' ? 'pill-ongoing' : 'pill-resolved'}">${issue.status === 'ongoing' ? 'Ongoing' : 'Resolved'}</span>
    </div>
    <p style="font-size:11px;color:var(--ink-soft);margin-bottom:16px">Started ${fmtDate(issue.startDate)} · ${days} day${days===1?'':'s'} so far</p>

    <div class="thread-item"><p class="meta">${fmtDate(issue.startDate)} · ${issue.severity}</p><p class="note">${esc(issue.description||'')}</p>${issue.medGiven ? `<p class="meta">Medication: ${esc(issue.medName)}</p>` : ''}${issue.weather || issue.stool || issue.snowCovered ? `<p class="meta">${[issue.weather, issue.snowCovered ? 'Snow covered' : '', issue.stool ? 'Stool: ' + issue.stool : ''].filter(Boolean).join(' · ')}</p>` : ''}</div>
    ${renderLinkPreviewList(issue.photoLinks, 'Photo')}
    ${updatesHeading((issue.updates || []).length, 'goAddJazzUpdate()')}
    ${(issue.updates || []).length
      ? issue.updates.map((u, i) => renderUpdateThreadItem(u, fmtDate(u.date) + ' · ' + (u.severity || ''), `editJazzUpdate(${i})`)).join('')
      : '<p style="font-size:12px;color:var(--ink-soft);margin-bottom:14px">No updates yet.</p>'}

    <button class="btn" style="margin-bottom:10px" onclick="goAddJazzUpdate()"><i class="ti ti-plus"></i> Add update</button>
    <button class="btn" style="margin-bottom:10px" onclick="editIssue('${issue.id}')"><i class="ti ti-edit"></i> Edit</button>
    ${issue.status === 'ongoing' ? `<button class="btn" style="background:var(--sage-soft);color:#0F6E56;border-color:var(--sage)" onclick="markIssueResolved()"><i class="ti ti-check"></i> Mark resolved</button>` : ''}
  `;
}

// An update used to be two browser prompts, then a popup sheet. It's a full page
// now: prompts can't hold a line break and often don't appear at all in an installed
// PWA, and a sheet is a cramped place to attach photos to.
//
// The same page edits an existing update — see the matching note on Noah's version in
// noah.js for why an edit tracks the update's original contents as well as its position.
let jazzUpdatePhotoDrafts = [];
let jazzUpdateEditIndex = null; // null = adding a new update
let jazzUpdateEditOriginal = null;
let jazzUpdateDraft = null;

function goAddJazzUpdate() {
  jazzUpdatePhotoDrafts = [];
  resetPhotoContext('jazzUpdate');
  jazzUpdateEditIndex = null; jazzUpdateEditOriginal = null; jazzUpdateDraft = null;
  currentView = 'addJazzUpdate';
  route();
}

async function editJazzUpdate(index) {
  const issue = await DB.get('jazzIssues', currentIssueId);
  const u = issue && (issue.updates || [])[index];
  if (!u) return;
  jazzUpdatePhotoDrafts = [];
  resetPhotoContext('jazzUpdate');
  jazzUpdateEditIndex = index;
  jazzUpdateEditOriginal = JSON.stringify(u);
  jazzUpdateDraft = JSON.parse(JSON.stringify(u));
  currentView = 'addJazzUpdate';
  route();
}

// Keeps what's been typed when removing a photo redraws the page.
function captureJazzUpdateDraft() {
  if (jazzUpdateEditIndex === null || !jazzUpdateDraft || !document.getElementById('ju_date')) return;
  jazzUpdateDraft.date = document.getElementById('ju_date').value;
  jazzUpdateDraft.severity = window.__jazzUpdateSeverity || jazzUpdateDraft.severity;
  jazzUpdateDraft.note = document.getElementById('ju_note').value;
}

async function renderAddJazzUpdate() {
  const issue = await DB.get('jazzIssues', currentIssueId);
  if (!issue) { currentView = 'main'; return route(); }
  const types = await DB.getAll('issueTypes');
  const type = types.find((t) => t.id === issue.typeId) || {};
  const editing = jazzUpdateEditIndex !== null && jazzUpdateDraft;
  const d = editing ? jazzUpdateDraft : {};
  const severity = editing ? (d.severity || 'Mild') : (issue.severity || 'Mild');

  $main.innerHTML = `
    <div class="back" style="margin-bottom:6px;cursor:pointer" onclick="currentView='issueDetail';route()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${editing ? 'Edit update' : 'Add update'}</span></div>
    <p style="font-size:11px;color:var(--ink-soft);margin-bottom:16px">${esc(type.name || 'Issue')} · started ${fmtDate(issue.startDate)}</p>

    <div class="field"><label class="field-label">Date</label><input type="date" id="ju_date" value="${editing ? esc(d.date || '') : todayStr()}"></div>
    <label class="field-label">Severity now</label>
    <div class="btn-toggle-row" id="jazzUpdateSeverity">
      <button class="btn-toggle" onclick="selectJazzUpdateSeverity(this,'Mild')">Mild</button>
      <button class="btn-toggle" onclick="selectJazzUpdateSeverity(this,'Moderate')">Moderate</button>
      <button class="btn-toggle" onclick="selectJazzUpdateSeverity(this,'Severe')">Severe</button>
    </div>
    <div class="field"><label class="field-label">Notes</label><textarea id="ju_note" placeholder="How he's doing, what changed...">${editing ? esc(d.note || d.text || '') : ''}</textarea></div>
    ${editing ? renderExistingLinksGrid(d.photoLinks, 'jazzUpdate', 'Existing photos (tap × to remove)') : ''}
    <label class="field-label">Add photos</label>
    <div class="photo-grid" id="jazzUpdatePhotoGrid">${renderPhotoGrid(jazzUpdatePhotoDrafts, 'jazzUpdate')}</div>
    <button class="btn btn-primary" id="saveJazzUpdateBtn" style="margin-bottom:10px" onclick="saveJazzUpdate()">${editing ? 'Save changes' : 'Save update'}</button>
    ${editing ? `<button class="btn" style="color:var(--red);border-color:var(--red-soft)" onclick="deleteJazzUpdate()"><i class="ti ti-trash"></i> Delete update</button>` : ''}
  `;
  const sevIdx = { Mild: 0, Moderate: 1, Severe: 2 }[severity] || 0;
  selectJazzUpdateSeverity(document.querySelectorAll('#jazzUpdateSeverity .btn-toggle')[sevIdx], severity);
}
function selectJazzUpdateSeverity(btn, val) {
  if (!btn) return;
  btn.parentElement.querySelectorAll('.btn-toggle').forEach((b) => b.classList.remove('active-neutral'));
  btn.classList.add('active-neutral');
  window.__jazzUpdateSeverity = val;
}

async function saveJazzUpdate() {
  const editing = jazzUpdateEditIndex !== null;
  const btn = document.getElementById('saveJazzUpdateBtn');
  if (pendingPhotoUploads.jazzUpdate && pendingPhotoUploads.jazzUpdate.length && btn) { btn.disabled = true; btn.textContent = 'Finishing photo upload…'; }
  await waitForPendingUploads('jazzUpdate');
  if (btn) { btn.disabled = false; btn.textContent = editing ? 'Save changes' : 'Save update'; }
  const note = document.getElementById('ju_note').value.trim();
  const severity = window.__jazzUpdateSeverity || 'Mild';
  const keptPhotos = editing && jazzUpdateDraft ? keptExistingLinks(jazzUpdateDraft.photoLinks || [], 'jazzUpdate') : [];
  const photoLinks = [...keptPhotos, ...photoUploadLinks.jazzUpdate.filter(Boolean)];
  if (!note && !photoLinks.length) {
    alert(editing ? 'This update would be empty. Add a note or photo back, or use Delete update instead.' : 'Add a note or a photo first.');
    return;
  }
  const issue = await DB.get('jazzIssues', currentIssueId);
  issue.updates = issue.updates || [];
  const update = { date: document.getElementById('ju_date').value || todayStr(), severity, note, photoLinks };
  if (editing) {
    const at = locateEditedUpdate(issue.updates, jazzUpdateEditIndex, jazzUpdateEditOriginal);
    if (at === -1) { alert('This update was changed on another device while you were editing. Go back, reopen it and try again.'); return; }
    const merged = { ...issue.updates[at], ...update };
    delete merged.text; // older updates kept the note as "text"; it's "note" from here on
    issue.updates[at] = merged;
  } else {
    issue.updates.push(update);
  }
  // The list should show where things stand now (the newest update), not day one —
  // and editing an older update doesn't change that.
  issue.severity = issue.updates[issue.updates.length - 1].severity || issue.severity;
  // MUST be set before the local save: the pull only leaves a record alone when it's
  // marked unsynced. Without this, a background pull landing before the push finished
  // overwrote the issue with the Sheet's older copy and the update just disappeared.
  issue.synced = false;
  await DB.put('jazzIssues', issue);
  Sync.pushEntry('Jazz', issue).then(() => DB.put('jazzIssues', issue));
  jazzUpdatePhotoDrafts = [];
  resetPhotoContext('jazzUpdate');
  jazzUpdateEditIndex = null; jazzUpdateEditOriginal = null; jazzUpdateDraft = null;
  currentView = 'issueDetail';
  route();
}

async function deleteJazzUpdate() {
  if (jazzUpdateEditIndex === null) return;
  if (!confirm('Delete this update? It\'s removed from the issue everywhere, including the Sheet (the old version stays in Jazz Changes).')) return;
  const issue = await DB.get('jazzIssues', currentIssueId);
  if (!issue) return;
  issue.updates = issue.updates || [];
  const at = locateEditedUpdate(issue.updates, jazzUpdateEditIndex, jazzUpdateEditOriginal);
  if (at === -1) { alert('This update was changed on another device while you were editing. Go back, reopen it and try again.'); return; }
  issue.updates.splice(at, 1);
  if (issue.updates.length) issue.severity = issue.updates[issue.updates.length - 1].severity || issue.severity;
  issue.synced = false;
  await DB.put('jazzIssues', issue);
  Sync.pushEntry('Jazz', issue).then(() => DB.put('jazzIssues', issue));
  jazzUpdatePhotoDrafts = [];
  resetPhotoContext('jazzUpdate');
  jazzUpdateEditIndex = null; jazzUpdateEditOriginal = null; jazzUpdateDraft = null;
  currentView = 'issueDetail';
  route();
}
async function markIssueResolved() {
  const issue = await DB.get('jazzIssues', currentIssueId);
  issue.status = 'resolved'; issue.endDate = todayStr();
  issue.synced = false; // same reason as above — otherwise a pull can undo the resolve
  await DB.put('jazzIssues', issue);
  Sync.pushEntry('Jazz', issue).then(() => DB.put('jazzIssues', issue));
  renderIssueDetail();
}

async function renderJazzReport() {
  const issues = await DB.getAll('jazzIssues');
  const types = await DB.getAll('issueTypes');
  const typeById = Object.fromEntries(types.map((t) => [t.id, t]));
  const ongoing = issues.filter((i) => i.status === 'ongoing').length;
  const medCosts = issues.reduce((s, i) => s + (i.medCost || 0), 0);
  const vetCosts = issues.reduce((s, i) => s + (i.vetCost || 0), 0);
  const byType = {}; // keyed by typeId, not name, so duplicate-named types never get merged together
  issues.forEach((i) => { byType[i.typeId] = (byType[i.typeId] || 0) + 1; });

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goJazzMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Jazz's report</span></div>
    <div class="stat-grid">
      <div class="stat"><p class="label">Issues logged</p><p class="value">${issues.length}</p></div>
      <div class="stat" style="background:${ongoing?'var(--gold-soft)':'var(--surface-raised)'}"><p class="label">Ongoing</p><p class="value">${ongoing}</p></div>
    </div>
    <div class="stat-grid">
      <div class="stat"><p class="label">Med costs</p><p class="value">${fmtMoney(medCosts)}</p></div>
      <div class="stat"><p class="label">Vet costs</p><p class="value">${fmtMoney(vetCosts)}</p></div>
    </div>
    <p class="section-label">Issues by type</p>
    ${Object.keys(byType).length ? Object.entries(byType).sort((a,b)=>b[1]-a[1]).map(([tid,c]) => `<div class="list-row" onclick="selectJazzReportType('${tid}')"><span>${esc((typeById[tid]||{}).name || 'Other')}</span><span>${c}</span></div>`).join('') : '<div class="empty-state">No issues logged yet.</div>'}
  `;
}
async function selectJazzReportType(typeId) {
  const issues = (await DB.getAll('jazzIssues')).filter((i) => i.typeId === typeId).sort((a, b) => b.startDate.localeCompare(a.startDate));
  const types = await DB.getAll('issueTypes');
  const typeName = (types.find((t) => t.id === typeId) || {}).name || 'Issues';
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:14px">${esc(typeName)} · ${issues.length} logged</p>
    <div class="check-list" style="max-height:65vh">
      ${issues.map((i) => `
        <div class="list-row" onclick="closeModal();openIssue('${i.id}')" style="display:block;padding:10px 0">
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <span style="font-size:13px;font-weight:600">${fmtDateFull(i.startDate)}</span>
            <span class="pill-sm ${i.status === 'ongoing' ? 'pill-ongoing' : 'pill-resolved'}">${i.status === 'ongoing' ? 'Ongoing' : 'Resolved'}</span>
          </div>
          ${i.description ? `<p style="font-size:12px;color:var(--ink-soft);margin:2px 0 0">${esc(i.description)}</p>` : ''}
        </div>
      `).join('') || '<div class="empty-state">None found.</div>'}
    </div>
  `;
  openModal();
}

// ============ WEIGHT MODULE (family) ============
let weightPerson = 'Nassim'; // real names used directly, since multiple people may use the same app/device
// "Change since" period — drives the delta card AND the chart, so there's one set of controls.
// '1m' | '3m' | '6m' | 'ytd' | '1y' | 'all' | 'pick'
let weightSince = 'ytd';
let weightPickDate = null; // YYYY-MM-DD, only used when weightSince === 'pick'

let weightChartInstance = null;

function goWeightMain() { currentView = 'main'; route(); }
function selectWeightPerson(person) { weightPerson = person; renderWeightMain(); }
function setWeightSince(s) { weightSince = s; renderWeightMain(); }
function setWeightPickDate(v) { if (v) { weightPickDate = v; renderWeightMain(); } }

function weightIsoLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function weightMonthsAgo(n) { const d = new Date(); d.setMonth(d.getMonth() - n); return weightIsoLocal(d); }

// The date the chosen period starts on, as YYYY-MM-DD (null = from the very first entry)
function weightSinceTarget() {
  switch (weightSince) {
    case '1m': return weightMonthsAgo(1);
    case '3m': return weightMonthsAgo(3);
    case '6m': return weightMonthsAgo(6);
    case 'ytd': return `${new Date().getFullYear()}-01-01`;
    case '1y': return weightMonthsAgo(12);
    case 'pick': return weightPickDate || weightMonthsAgo(3);
    default: return null;
  }
}

function fmtWeightDelta(d) { return `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(1)} lbs`; }
function weightDeltaColor(d) { return d <= 0 ? '#0F6E56' : 'var(--red)'; }

async function renderWeightMain() {
  const all = (await getActiveWeightEntries()).filter((w) => w.subject === weightPerson.toLowerCase());
  const asc = [...all].sort((a, b) => a.date.localeCompare(b.date));
  const sorted = [...asc].reverse();
  const latest = sorted[0];
  const prev = sorted[1];
  const diff = latest && prev ? +(latest.value - prev.value).toFixed(1) : null;

  // Baseline = the weigh-in closest to the chosen date (ties go to the earlier one),
  // so "Since Jan 1" uses Jan 4 rather than a Dec 20 reading from two weeks before.
  const target = weightSinceTarget();
  let base = null;
  if (asc.length) {
    if (!target) base = asc[0];
    else {
      const t = new Date(target).getTime();
      base = asc.reduce((best, w) => Math.abs(new Date(w.date) - t) < Math.abs(new Date(best.date) - t) ? w : best, asc[0]);
    }
  }
  const baseGapDays = base && target ? Math.round(Math.abs(new Date(base.date) - new Date(target)) / 86400000) : 0;
  const delta = base && latest && base !== latest ? +(latest.value - base.value).toFixed(1) : null;
  const days = base && latest ? Math.round((new Date(latest.date) - new Date(base.date)) / 86400000) : 0;
  const weeks = days / 7;
  const inRange = base ? asc.filter((w) => w.date >= base.date) : [];

  const sinceChips = [['1m', '1M'], ['3m', '3M'], ['6m', '6M'], ['ytd', 'Since Jan 1'], ['1y', '1Y'], ['all', 'All'], ['pick', 'Pick date']];

  $main.innerHTML = `
    <div class="btn-toggle-row">
      <button class="btn-toggle ${weightPerson==='Nassim'?'active-neutral':''}" onclick="selectWeightPerson('Nassim')">Nassim</button>
      <button class="btn-toggle ${weightPerson==='Safia'?'active-neutral':''}" onclick="selectWeightPerson('Safia')">Safia</button>
    </div>

    <div class="stat-grid" style="margin-bottom:12px">
      <div class="stat"><p class="label">Latest${latest ? ' · ' + fmtDate(latest.date) : ''}</p><p class="value" style="font-size:22px">${latest ? latest.value + ' lbs' : '—'}</p></div>
      <div class="stat"><p class="label">Since last weigh-in</p><p class="value" style="font-size:22px;color:${diff !== null ? weightDeltaColor(diff) : 'var(--ink)'}">${diff !== null ? fmtWeightDelta(diff) : '—'}</p></div>
    </div>

    <div class="card" style="margin-bottom:20px">
      <p class="label" style="font-size:11px;color:var(--ink-soft);margin:0 0 8px">Change since</p>
      <div class="chip-row">
        ${sinceChips.map(([k, l]) => `<button class="chip ${weightSince===k?'active':''}" onclick="setWeightSince('${k}')">${l}</button>`).join('')}
      </div>
      ${weightSince === 'pick' ? `<div class="field" style="margin-bottom:12px"><input type="date" value="${target}" max="${todayStr()}" onchange="setWeightPickDate(this.value)"></div>` : ''}
      ${delta !== null ? `
        <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap">
          <span style="font-size:28px;font-weight:600;color:${weightDeltaColor(delta)}">${fmtWeightDelta(delta)}</span>
          <span style="font-size:13px;color:var(--ink-soft)">${delta < 0 ? 'lost' : delta > 0 ? 'gained' : 'no change'}${weeks >= 1 ? ` · ~${Math.abs(delta / weeks).toFixed(2)} lbs/wk` : ''}</span>
        </div>
        <p style="font-size:13px;color:var(--ink-soft);margin:4px 0 0">${base.value} lbs on ${fmtDateYear(base.date)} → ${latest.value} lbs on ${fmtDateYear(latest.date)}${weeks >= 1 ? ` (${Math.round(weeks)} ${Math.round(weeks) === 1 ? 'wk' : 'wks'})` : ` (${days} days)`}</p>
        ${baseGapDays > 14 ? `<p style="font-size:12px;color:var(--ink-soft);margin:4px 0 0">Closest weigh-in to ${fmtDateYear(target)} is ${baseGapDays} days away.</p>` : ''}
      ` : `<p style="font-size:13px;color:var(--ink-soft);margin:0">${latest ? 'No earlier weigh-in to compare in this period.' : 'No entries yet.'}</p>`}
      <div style="position:relative;width:100%;height:170px;margin-top:12px">
        ${inRange.length >= 2 ? '<canvas id="weightChart"></canvas>' : '<div class="empty-state">Log at least 2 entries in this period to see a trend.</div>'}
      </div>
    </div>

    <p class="section-label">History</p>
    ${sorted.length ? (() => {
      const byMonth = {};
      sorted.forEach((w) => { const mk = monthKey(w.date); (byMonth[mk] = byMonth[mk] || []).push(w); });
      const months = Object.keys(byMonth).sort().reverse();
      const controls = months.length > 1 ? collapseAllControls('weightList') : '';
      const body = months.map((mk, i) => {
        const label = new Date(mk + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
        const monthEntries = byMonth[mk]; // newest first
        // Month change = this month's last weigh-in vs the previous month's last weigh-in
        // (or vs this month's first, for the very first month on record).
        const olderMonth = months[i + 1] ? byMonth[months[i + 1]][0] : null;
        const from = olderMonth || (monthEntries.length > 1 ? monthEntries[monthEntries.length - 1] : null);
        const md = from ? +(monthEntries[0].value - from.value).toFixed(1) : null;
        return `
          <div class="section-title" style="cursor:pointer" onclick="toggleCollapse(this)">
            <span>${label} <i class="ti collapse-chevron ti-chevron-${i===0?'down':'right'}" style="font-size:11px;vertical-align:-1px"></i></span>
            <span style="font-size:12px;font-weight:600;color:${md !== null ? weightDeltaColor(md) : 'var(--ink-soft)'}">${md !== null ? fmtWeightDelta(md) : ''}</span>
          </div>
          <div class="collapse-body" style="display:${i===0?'block':'none'}">${monthEntries.map((w) => `<div class="list-row" onclick="openWeightEntryModal('${w.id}')"><div><span>${fmtDateYear(w.date)}</span>${w.note ? `<div class="entry-desc">${esc(w.note)}</div>` : ''}</div><span style="font-weight:600">${w.value} lbs</span></div>`).join('')}</div>
        `;
      }).join('');
      return controls + `<div id="weightList">${body}</div>`;
    })() : '<div class="empty-state">No entries yet.</div>'}
  `;

  if (inRange.length >= 2 && window.Chart) {
    const ctx = document.getElementById('weightChart');
    if (weightChartInstance) weightChartInstance.destroy();
    const endColor = delta !== null && delta > 0 ? '#C9564F' : '#0F6E56';
    const isEnd = (i) => i === 0 || i === inRange.length - 1;
    weightChartInstance = new Chart(ctx, {
      type: 'line',
      data: {
        labels: inRange.map((w) => fmtDate(w.date)),
        datasets: [
          { data: inRange.map((w) => w.value), borderColor: '#2a78d6', backgroundColor: 'rgba(42,120,214,0.1)', fill: true, tension: 0.3,
            pointRadius: inRange.map((w, i) => isEnd(i) ? 5 : (inRange.length > 40 ? 0 : 2)),
            pointBackgroundColor: inRange.map((w, i) => isEnd(i) ? endColor : '#2a78d6') },
          // dotted line at the starting weight, so above/below the baseline reads at a glance
          { data: inRange.map(() => base.value), borderColor: 'rgba(137,135,129,0.8)', borderDash: [4, 4], borderWidth: 1, pointRadius: 0, fill: false }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: { filter: (item) => item.datasetIndex === 0 } },
        scales: { x: { grid: { display: false }, ticks: { maxTicksLimit: 6 } }, y: { grid: { color: 'rgba(137,135,129,0.2)' } } }
      }
    });
  }
}

async function renderAddWeight() {
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goWeightMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Log weight — ${weightPerson}</span></div>
    <div class="field"><label class="field-label">Date</label><input type="date" id="w_date" value="${todayStr()}"></div>
    <div class="field"><label class="field-label">Weight (lbs)</label><input type="number" step="0.1" id="w_value" placeholder="0.0"></div>
    <div class="field"><label class="field-label">Notes</label><input id="w_note" placeholder="Optional"></div>
    <button class="btn btn-primary" onclick="saveWeight()">Save entry</button>
  `;
}

async function saveWeight() {
  const value = parseFloat(document.getElementById('w_value').value);
  if (!value) { alert('Enter a weight value.'); return; }
  const entry = { id: uid(), subject: weightPerson.toLowerCase(), date: document.getElementById('w_date').value || todayStr(), value, note: document.getElementById('w_note').value.trim(), synced: false };
  await DB.put('weightEntries', entry);
  Sync.pushEntry('Weight', entry).then(() => DB.put('weightEntries', entry));
  currentView = 'main'; route();
}

let weightEditId = null;
async function openWeightEntryModal(id) {
  weightEditId = id;
  const w = await DB.get('weightEntries', id);
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:16px">Edit weight entry</p>
    <div class="field"><label class="field-label">Date</label><input type="date" id="we_date" value="${w.date}"></div>
    <div class="field"><label class="field-label">Weight (lbs)</label><input type="number" step="0.1" id="we_value" value="${w.value}"></div>
    <div class="field"><label class="field-label">Notes</label><input id="we_note" value="${esc(w.note || '')}" placeholder="Optional"></div>
    <button class="btn btn-primary" style="margin-bottom:10px" onclick="saveWeightEdit()">Save changes</button>
    <button class="btn" style="background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="deleteWeightEntry()">Delete entry</button>
  `;
  openModal();
}
async function saveWeightEdit() {
  const value = parseFloat(document.getElementById('we_value').value);
  if (!value) { alert('Enter a weight value.'); return; }
  const w = await DB.get('weightEntries', weightEditId);
  w.date = document.getElementById('we_date').value || w.date;
  w.value = value;
  w.note = document.getElementById('we_note').value.trim();
  w.synced = false;
  await DB.put('weightEntries', w);
  Sync.pushEntry('Weight', w).then(() => DB.put('weightEntries', w));
  closeModal();
  renderWeightMain();
}
async function deleteWeightEntry() {
  if (!confirm('Delete this weight entry? This removes it everywhere it syncs to.')) return;
  const w = await DB.get('weightEntries', weightEditId);
  w.deleted = true;
  w.synced = false;
  await DB.put('weightEntries', w);
  Sync.pushEntry('Weight', w).then(() => DB.put('weightEntries', w));
  closeModal();
  renderWeightMain();
}

async function logJazzWeighIn() {
  const value = parseFloat(prompt('Jazz\'s weight (lbs)?'));
  if (!value) return;
  const note = prompt('Note (optional):') || '';
  const entry = { id: uid(), subject: 'jazz', date: todayStr(), value, note, synced: false };
  await DB.put('weightEntries', entry);
  Sync.pushEntry('Weight', entry).then(() => DB.put('weightEntries', entry));
  renderJazzMain();
}

// ============ MORE / SETTINGS MODULE ============
let moreView = 'main'; // main | carsProjects | expenseRepairTypes | syncData | issueTypes | passwords | passwordForm | docFolders | docFolderView | docFolderForm
let passwordFormEditId = null;
let passwordRevealed = {}; // password id -> true while its value is shown in plain text on the list
let docFolderEditId = null;
let docFileDrafts = []; // local base64 previews for files added but not yet saved, mirrors jazzPhotoDrafts/garagePhotoDrafts
let currentDocFolderName = ''; // tracked live as the name field is typed, since new file uploads need it immediately (see handlePhotoUpload)
let editingSheetUrl = false;

function goMoreMain() { moreView = 'main'; renderMore(); }

// Settings screens are switched by setting moreView and calling renderMore(). That now
// goes through route(), so the desktop layout can put Settings forms in the dialog.
function renderMore() { return route(); }

async function renderMoreView() {
  if (moreView === 'carsProjects') return renderCarsProjectsManager();
  if (moreView === 'expenseRepairTypes') return renderExpenseRepairManager();
  if (moreView === 'syncData') return renderSyncDataPage();
  if (moreView === 'issueTypes') return renderIssueTypesManager();
  if (moreView === 'recurring') return renderRecurringManager();
  if (moreView === 'passwords') return renderPasswordsManager();
  if (moreView === 'passwordForm') return renderPasswordForm();
  if (moreView === 'docFolders') return renderDocFoldersManager();
  if (moreView === 'docFolderView') return renderDocFolderView();
  if (moreView === 'docFolderForm') return renderDocFolderForm();
  if (moreView === 'buildCategories') return renderBuildCategoriesManager();
  if (moreView === 'noahIssueTypes') return renderNoahIssueTypesManager();
  if (moreView === 'noahClinics') return renderNoahClinicsManager();
  if (moreView === 'noahVisitTypes') return renderNoahVisitTypesManager();
  if (moreView === 'notifications') return renderNotificationsSettings();
  if (moreView === 'buildCategoryForm') return renderBuildCategoryForm();

  // Settings is configuration only now. Anything that's a place you GO — Garage,
  // Builds, Documents, Passwords, the reports — lives in the More sheet on a phone
  // and in the sidebar on desktop, so it isn't buried two taps deep in here.
  const group = (label) => `<p class="section-label settings-group">${label}</p>`;
  const row = (label, icon, onclick, trailing) => `<div class="list-row" onclick="${onclick}"><span><i class="ti ${icon}"></i> ${label}</span>${trailing || '<i class="ti ti-chevron-right"></i>'}</div>`;

  $main.innerHTML = `
    ${group('Notifications')}
    ${row('Notifications', 'ti-bell', "moreView='notifications';renderMore()")}

    ${group('Finance')}
    ${row('Categories, stores &amp; projects', 'ti-tag', "goTab('finance','categories')")}
    ${row('Cars', 'ti-car', "moreView='carsProjects';renderMore()")}
    ${row('Recurring entries', 'ti-repeat', "moreView='recurring';renderMore()")}

    ${group('Noah')}
    ${row('Issue types', 'ti-stethoscope', "moreView='noahIssueTypes';renderMore()")}
    ${row('Clinics', 'ti-building-hospital', "moreView='noahClinics';renderMore()")}
    ${row('Visit types', 'ti-calendar-event', "moreView='noahVisitTypes';renderMore()")}

    ${group('Jazz')}
    ${row('Issue types', 'ti-stethoscope', "moreView='issueTypes';renderMore()")}

    ${group('Garage')}
    ${row('Expense &amp; repair types', 'ti-tool', "moreView='expenseRepairTypes';renderMore()")}

    ${group('Builds')}
    ${row('Build categories', 'ti-tag', "moreView='buildCategories';renderMore()")}

    ${group('Sync &amp; data')}
    ${row('Google Sheet sync &amp; import', 'ti-cloud', "moreView='syncData';renderMore()", `<span class="status-pill ${Sync.status}" style="font-size:11px"><i class="ti ti-cloud"></i></span>`)}
  `;
}

async function getActivePasswords() { return (await DB.getAll('passwords')).filter((r) => !r.deleted); }

async function renderPasswordsManager() {
  const passwords = (await getActivePasswords()).sort((a, b) => a.site.localeCompare(b.site));
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="moreView='main';renderMore()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Passwords</span></div>
    <div class="card tight" style="background:var(--gold-soft);margin-bottom:14px">
      <p style="font-size:11px;color:var(--ink)"><i class="ti ti-info-circle"></i> Shared between you and Safia, same as everything else in Homebase. Kept out of the automatic Sheet backups and edit history that everything else gets, but the Sheet itself still stores these as plain text — treat this like a shared notebook, not a vault.</p>
    </div>
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="goAddPassword()"><i class="ti ti-plus"></i> Add password</button>
    ${passwords.map((p) => `
      <div class="card tight" style="margin-bottom:10px">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
          <div style="flex:1;min-width:0;cursor:pointer" onclick="goEditPassword('${p.id}')">
            <p style="font-size:14px;font-weight:600;margin:0">${esc(p.site)}</p>
            ${p.username ? `<p style="font-size:12px;color:var(--ink-soft);margin:2px 0 0">${esc(p.username)}</p>` : ''}
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button class="btn" style="width:34px;height:34px;padding:0" onclick="togglePasswordReveal('${p.id}')"><i class="ti ${passwordRevealed[p.id] ? 'ti-eye-off' : 'ti-eye'}"></i></button>
            <button class="btn" style="width:34px;height:34px;padding:0" onclick="copyPasswordValue('${p.id}', this)"><i class="ti ti-copy"></i></button>
          </div>
        </div>
        <div class="divider" style="margin:8px 0"></div>
        <p style="font-family:monospace;font-size:14px;letter-spacing:${passwordRevealed[p.id] ? '0' : '2px'};margin:0">${passwordRevealed[p.id] ? esc(p.password) : '••••••••••'}</p>
        ${p.url ? `<p style="font-size:11px;color:var(--ink-soft);margin-top:6px"><i class="ti ti-link"></i> ${esc(p.url)}</p>` : ''}
      </div>
    `).join('') || '<div class="empty-state">No passwords saved yet.</div>'}
  `;
}

function togglePasswordReveal(id) { passwordRevealed[id] = !passwordRevealed[id]; renderPasswordsManager(); }

async function copyPasswordValue(id, btn) {
  const p = await DB.get('passwords', id);
  if (!p) return;
  try {
    await navigator.clipboard.writeText(p.password);
    if (btn) { const original = btn.innerHTML; btn.innerHTML = '<i class="ti ti-check"></i>'; setTimeout(() => { btn.innerHTML = original; }, 1200); }
  } catch (err) { /* clipboard unavailable on this device — nothing to fall back to */ }
}

function goAddPassword() { passwordFormEditId = null; moreView = 'passwordForm'; renderMore(); }
function goEditPassword(id) { passwordFormEditId = id; moreView = 'passwordForm'; renderMore(); }

async function renderPasswordForm() {
  const existing = passwordFormEditId ? await DB.get('passwords', passwordFormEditId) : null;
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="moreView='passwords';renderMore()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${existing ? 'Edit' : 'Add'} password</span></div>

    <label class="field-label">Site or app name</label>
    <input id="pw_site" placeholder="e.g. Netflix" value="${esc(existing ? existing.site : '')}" style="margin-bottom:16px">

    <label class="field-label">Username or email</label>
    <input id="pw_username" value="${esc(existing ? (existing.username || '') : '')}" style="margin-bottom:16px">

    <label class="field-label">Password</label>
    <div style="display:flex;gap:8px;margin-bottom:16px">
      <input id="pw_password" type="password" value="${esc(existing ? (existing.password || '') : '')}" style="flex:1">
      <button type="button" class="btn" style="width:44px;flex-shrink:0;padding:0" onclick="togglePasswordFieldVisibility()"><i class="ti ti-eye" id="pwFieldEyeIcon"></i></button>
    </div>

    <label class="field-label">Website (optional)</label>
    <input id="pw_url" placeholder="https://..." value="${esc(existing ? (existing.url || '') : '')}" style="margin-bottom:16px">

    <label class="field-label">Notes (optional)</label>
    <textarea id="pw_notes" rows="3" style="margin-bottom:16px">${esc(existing ? (existing.notes || '') : '')}</textarea>

    <button class="btn btn-primary" onclick="savePasswordEntry()">Save password</button>
    ${existing ? `<button class="btn" style="background:var(--red-soft);color:var(--red);border-color:var(--red);margin-top:10px" onclick="deletePasswordEntry('${existing.id}')"><i class="ti ti-trash"></i> Delete</button>` : ''}
  `;
}

function togglePasswordFieldVisibility() {
  const input = document.getElementById('pw_password');
  const icon = document.getElementById('pwFieldEyeIcon');
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  icon.className = 'ti ' + (showing ? 'ti-eye' : 'ti-eye-off');
}

async function savePasswordEntry() {
  const site = document.getElementById('pw_site').value.trim();
  if (!site) { alert('Give it a name — usually the site or app.'); return; }
  const existing = passwordFormEditId ? await DB.get('passwords', passwordFormEditId) : null;
  const entry = {
    id: existing ? existing.id : uid(),
    site,
    username: document.getElementById('pw_username').value.trim(),
    password: document.getElementById('pw_password').value,
    url: document.getElementById('pw_url').value.trim(),
    notes: document.getElementById('pw_notes').value.trim(),
    synced: false
  };
  await DB.put('passwords', entry);
  Sync.pushEntry('Passwords', entry).then(() => { entry.synced = true; DB.put('passwords', entry); });
  moreView = 'passwords';
  renderMore();
}

async function deletePasswordEntry(id) {
  if (!confirm('Delete this saved password? This removes it everywhere it syncs to (both your devices and Safia\'s).')) return;
  const entry = await DB.get('passwords', id);
  entry.deleted = true;
  entry.synced = false;
  await DB.put('passwords', entry);
  Sync.pushEntry('Passwords', entry).then(() => DB.put('passwords', entry));
  moreView = 'passwords';
  renderMore();
}

const DOC_FOLDER_ICON_CHOICES = ['ti-folder', 'ti-heart', 'ti-home', 'ti-coin', 'ti-briefcase', 'ti-plane', 'ti-ball-basketball', 'ti-school', 'ti-stethoscope', 'ti-car', 'ti-paw', 'ti-file-text', 'ti-shield-check', 'ti-gift', 'ti-tool', 'ti-users', 'ti-camera', 'ti-book'];
function docFolderColor(folderId) {
  if (!folderId) return CATEGORY_COLOR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < folderId.length; i++) hash = (hash * 31 + folderId.charCodeAt(i)) | 0;
  return CATEGORY_COLOR_PALETTE[Math.abs(hash) % CATEGORY_COLOR_PALETTE.length];
}

async function getActiveDocFolders() { return (await DB.getAll('docFolders')).filter((r) => !r.deleted); }

async function renderDocFoldersManager() {
  const folders = (await getActiveDocFolders()).sort((a, b) => a.name.localeCompare(b.name));
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="moreView='main';renderMore()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Documents</span></div>
    <button class="btn btn-primary" style="margin-bottom:18px" onclick="goAddDocFolder()"><i class="ti ti-plus"></i> Add folder</button>
    ${folders.length ? `
      <div class="folder-grid" style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px 10px">
        ${folders.map((f) => { const color = docFolderColor(f.id); const count = (f.fileLinks || []).length; return `
          <div style="display:flex;flex-direction:column;align-items:center;text-align:center;cursor:pointer" onclick="goViewDocFolder('${f.id}')">
            ${f.coverImage ? `
              <div style="width:100%;aspect-ratio:1;border-radius:16px;position:relative;margin-bottom:8px;overflow:hidden;box-shadow:var(--shadow)">
                <img src="${f.coverImage}" style="width:100%;height:100%;object-fit:cover;display:block">
                <div style="position:absolute;bottom:-4px;right:-4px;width:26px;height:26px;border-radius:50%;background:#fff;border:2px solid var(--surface);display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(43,38,64,0.2)"><i class="ti ${f.icon || 'ti-folder'}" style="font-size:13px;color:${color}"></i></div>
              </div>
            ` : `
              <div style="width:100%;aspect-ratio:1;border-radius:16px;margin-bottom:8px;background:${color}22;display:flex;align-items:center;justify-content:center">
                <i class="ti ti-folder-filled" style="font-size:34px;color:${color}"></i>
              </div>
            `}
            <div style="font-size:13px;font-weight:600">${esc(f.name)}</div>
            <div style="font-size:11px;color:var(--ink-soft);margin-top:1px">${count ? count + ' file' + (count===1?'':'s') : 'Empty'}</div>
          </div>
        `; }).join('')}
      </div>
    ` : '<div class="empty-state">No folders yet — add one to start storing files.</div>'}
  `;
}

let currentViewDocFolderId = null;
function goViewDocFolder(id) { currentViewDocFolderId = id; moreView = 'docFolderView'; renderMore(); }

// Clean, read-only browsing page — the default when you tap a folder. Editing (rename,
// icon, add/remove/rename files, delete) lives on a separate page, reached via the
// pencil icon here, so browsing never has to wade through edit-mode chrome.
async function renderDocFolderView() {
  const folder = await DB.get('docFolders', currentViewDocFolderId);
  const color = docFolderColor(folder.id);
  const links = folder.fileLinks || [];
  $main.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px">
      <div style="display:flex;align-items:center;gap:10px;cursor:pointer" onclick="moreView='docFolders';renderMore()">
        <i class="ti ti-arrow-left" style="font-size:20px"></i>
        <i class="ti ti-folder-filled" style="color:${color};font-size:20px"></i>
        <span style="font-family:'Fraunces',serif;font-size:17px">${esc(folder.name)}</span>
      </div>
      <button class="btn" style="width:36px;height:36px;padding:0;flex-shrink:0" onclick="goEditDocFolder('${folder.id}')"><i class="ti ti-pencil"></i></button>
    </div>
    <p style="font-size:12px;color:var(--ink-soft);margin:0 0 18px">${links.length} file${links.length === 1 ? '' : 's'}</p>
    ${links.length ? `
      <div class="doc-grid" style="display:grid;grid-template-columns:repeat(2,1fr);gap:12px">
        ${links.map((l) => `
          <a href="${l.viewUrl || l.url}" target="_blank" rel="noopener" style="text-decoration:none;color:inherit;border-radius:14px;overflow:hidden;background:var(--surface-raised);box-shadow:var(--shadow);display:block">
            <div style="aspect-ratio:1;background:#fff;position:relative;display:flex;align-items:center;justify-content:center">
              ${l.isImage ? `<img src="${l.url}" style="width:100%;height:100%;object-fit:cover">` : `<i class="ti ti-file-type-pdf" style="font-size:34px;color:var(--red)"></i>`}
              <div style="position:absolute;top:6px;left:6px;font-size:9px;font-weight:700;padding:2px 6px;border-radius:5px;background:rgba(43,38,64,0.75);color:#fff">${l.isImage ? 'IMAGE' : 'PDF'}</div>
            </div>
            <div style="padding:8px 10px;font-size:12px;font-weight:600">${esc(l.name || 'Untitled')}</div>
          </a>
        `).join('')}
      </div>
    ` : '<div class="empty-state">No files yet — tap the pencil to add some.</div>'}
  `;
}

function goAddDocFolder() {
  docFolderEditId = null; docFileDrafts = []; docFileNameOverrides = []; docExistingNameEdits = {}; currentDocFolderName = ''; window.__docFolderIconDraft = null;
  docFolderCoverDraft = null; docFolderCoverFile = null; docFolderCoverDriveUrl = null; docFolderCoverUploading = false; docFolderCoverUploadError = null;
  photoUploadLinks.docs = []; pendingPhotoUploads.docs = []; photoUploadStatus.docs = []; photoUploadErrors.docs = []; existingLinksRemoved.docFolder = [];
  moreView = 'docFolderForm'; renderMore();
}
function goEditDocFolder(id) {
  docFolderEditId = id; docFileDrafts = []; docFileNameOverrides = []; docExistingNameEdits = {};
  docFolderCoverDraft = null; docFolderCoverFile = null; docFolderCoverDriveUrl = null; docFolderCoverUploading = false; docFolderCoverUploadError = null;
  photoUploadLinks.docs = []; pendingPhotoUploads.docs = []; photoUploadStatus.docs = []; photoUploadErrors.docs = []; existingLinksRemoved.docFolder = [];
  moreView = 'docFolderForm'; renderMore();
}

function selectDocFolderIcon(icon) {
  window.__docFolderIconDraft = icon;
  document.querySelectorAll('#docFolderIconPicker button').forEach((b) => { b.style.background = (b.dataset.icon === icon) ? 'var(--gold-soft)' : 'var(--surface-raised)'; });
}

// docExistingNameEdits: index (into folder.fileLinks) -> edited name, applied on Save.
// docFileNameOverrides: index-aligned with docFileDrafts, same idea for newly-added files
// — set as soon as a file is picked (not just once its upload finishes), so the name
// field is editable immediately instead of appearing only after the upload completes.
let docExistingNameEdits = {};
let docFileNameOverrides = [];
let docFolderCoverDraft = null;
let docFolderCoverFile = null;
let docFolderCoverDriveUrl = null;
let docFolderCoverUploading = false;
let docFolderCoverUploadError = null;

function removeDocFolderCover() {
  docFolderCoverDraft = null; docFolderCoverFile = null; docFolderCoverDriveUrl = null; docFolderCoverUploadError = null;
  updateDocFolderCoverSection();
}
function renderDocFolderCoverSection() {
  return `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px">
      <div class="photo-slot" style="width:90px;height:90px" onclick="document.getElementById('docFolderCoverInput').click()">
        ${docFolderCoverUploading ? `<i class="ti ti-loader-2"></i>` : (docFolderCoverDriveUrl ? `<img src="${docFolderCoverDriveUrl}">` : docFolderCoverDraft ? `<img src="${docFolderCoverDraft}">` : '<i class="ti ti-photo" style="font-size:24px"></i>')}
      </div>
      ${(docFolderCoverDriveUrl || docFolderCoverDraft) && !docFolderCoverUploading ? `<button type="button" class="btn" style="width:auto;padding:8px 14px;background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="removeDocFolderCover()">Remove</button>` : ''}
    </div>
    <p id="docFolderCoverStatus" style="font-size:11px;color:${docFolderCoverUploadError ? 'var(--red)' : 'var(--ink-soft)'};margin-bottom:16px">${docFolderCoverUploading ? 'Uploading to Drive…' : docFolderCoverDriveUrl ? 'Saved to Drive — visible on every device' : docFolderCoverDraft ? 'Not uploaded yet — saves to Drive when you tap Save folder.' : (docFolderCoverUploadError ? 'Upload failed: ' + esc(docFolderCoverUploadError) : 'No cover image — the folder shows its icon instead.')}</p>
    <input type="file" id="docFolderCoverInput" accept="image/*" style="display:none" onchange="handleDocFolderCoverUpload(event)">
  `;
}
function updateDocFolderCoverSection() {
  const el = document.getElementById('docFolderCoverArea');
  if (el) el.innerHTML = renderDocFolderCoverSection();
}
function handleDocFolderCoverUpload(e) {
  const f = e.target.files[0]; if (!f) return;
  const reader = new FileReader();
  reader.onload = async () => {
    docFolderCoverDraft = await compressImageDataUrl(reader.result);
    docFolderCoverFile = f;
    docFolderCoverDriveUrl = null;
    docFolderCoverUploadError = null;
    updateDocFolderCoverSection();
  };
  reader.readAsDataURL(f);
}

// Documents-specific version of the shared "existing files" grid — adds a type badge,
// tap-to-open, and an editable name field per file. Kept separate from
// renderExistingLinksGrid (used by Jazz/Vehicle/Garage) so those stay exactly as they
// are; Documents just has richer needs (naming, in particular) that don't apply there.
function renderDocExistingFilesGrid(links) {
  if (!links || !links.length) return '';
  const visible = links.map((l, i) => ({ l, i })).filter(({ i }) => !existingLinksRemoved.docFolder.includes(i));
  if (!visible.length) return '';
  return `
    <label class="field-label">Files</label>
    <div class="photo-grid" style="margin-bottom:4px">
      ${visible.map(({ l, i }) => `
        <div>
          <div class="photo-slot" style="position:relative">
            <a href="${l.viewUrl || l.url}" target="_blank" rel="noopener" style="display:flex;align-items:center;justify-content:center;height:100%;width:100%">
              ${l.isImage ? `<img src="${l.url}">` : `<i class="ti ti-file-type-pdf" style="font-size:26px;color:var(--red)"></i>`}
            </a>
            <div style="position:absolute;top:4px;left:4px;font-size:8px;font-weight:700;padding:2px 5px;border-radius:5px;background:rgba(43,38,64,0.75);color:#fff">${l.isImage ? 'IMAGE' : 'PDF'}</div>
            <div onclick="removeExistingLink('docFolder', ${i})" style="position:absolute;top:4px;right:4px;width:22px;height:22px;border-radius:50%;background:rgba(43,38,64,0.75);display:flex;align-items:center;justify-content:center;cursor:pointer"><i class="ti ti-x" style="color:white;font-size:13px"></i></div>
          </div>
          <input value="${esc(docExistingNameEdits[i] !== undefined ? docExistingNameEdits[i] : (l.name || ''))}" oninput="docExistingNameEdits[${i}]=this.value" style="width:100%;font-size:11px;border:none;border-bottom:1px solid var(--line);background:transparent;padding:4px 2px;margin-top:4px;text-align:center">
        </div>
      `).join('')}
    </div>
    <div style="margin-bottom:12px"></div>
  `;
}

// Documents-specific version of renderPhotoGrid — same status tracking underneath
// (photoUploadStatus/photoUploadLinks), but adds a visible status badge for every state
// (not just failures), a type badge, and an editable name per file.
function renderDocNewFilesGrid() {
  const statuses = photoUploadStatus.docs || [];
  const errors = photoUploadErrors.docs || [];
  let html = docFileDrafts.map((d, i) => {
    const status = statuses[i] || 'pending';
    const isImage = d.startsWith('data:image/');
    const link = photoUploadLinks.docs[i];
    const statusBadge = status === 'ok'
      ? `<div style="position:absolute;bottom:4px;left:4px;width:18px;height:18px;border-radius:50%;background:#0F6E56;display:flex;align-items:center;justify-content:center"><i class="ti ti-check" style="color:#fff;font-size:11px"></i></div>`
      : status === 'failed'
        ? `<button type="button" onclick="alert('Upload failed: ${esc((errors[i] || 'unknown reason').replace(/'/g, "\\'"))}')" title="Tap for the reason" style="position:absolute;bottom:4px;left:4px;width:18px;height:18px;border-radius:50%;background:var(--red);border:none;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0"><i class="ti ti-alert-triangle" style="color:#fff;font-size:11px"></i></button>`
        : `<div style="position:absolute;bottom:4px;left:4px;width:18px;height:18px;border-radius:50%;background:rgba(43,38,64,0.75);display:flex;align-items:center;justify-content:center"><i class="ti ti-loader-2" style="color:#fff;font-size:10px;animation:spin 1s linear infinite"></i></div>`;
    return `
      <div>
        <div class="photo-slot" style="position:relative;${status==='pending'?'opacity:0.75;border-style:dashed':''}">
          ${link ? `<a href="${link.viewUrl || link.url}" target="_blank" rel="noopener" style="display:block;height:100%;width:100%">${isImage ? `<img src="${d}">` : `<div style="display:flex;align-items:center;justify-content:center;height:100%"><i class="ti ti-file-type-pdf" style="font-size:26px;color:var(--red)"></i></div>`}</a>` : (isImage ? `<img src="${d}">` : `<div style="display:flex;align-items:center;justify-content:center;height:100%"><i class="ti ti-file-type-pdf" style="font-size:26px;color:var(--red)"></i></div>`)}
          <div style="position:absolute;top:4px;left:4px;font-size:8px;font-weight:700;padding:2px 5px;border-radius:5px;background:rgba(43,38,64,0.75);color:#fff">${isImage ? 'IMAGE' : 'PDF'}</div>
          ${statusBadge}
          <button type="button" title="Remove" onclick="removeDraftPhoto('docs',${i})" style="position:absolute;top:4px;right:4px;width:20px;height:20px;border-radius:50%;background:rgba(43,38,64,0.75);border:none;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0"><i class="ti ti-x" style="color:white;font-size:12px"></i></button>
        </div>
        <input value="${esc(docFileNameOverrides[i] || '')}" oninput="docFileNameOverrides[${i}]=this.value" style="width:100%;font-size:11px;border:none;border-bottom:1px solid var(--line);background:transparent;padding:4px 2px;margin-top:4px;text-align:center">
      </div>
    `;
  }).join('');
  if (docFileDrafts.length < 6) html += `<div class="photo-slot" onclick="document.getElementById('docsFileInput').click()"><i class="ti ti-plus"></i></div>`;
  html += `<input type="file" id="docsFileInput" accept="image/*,.pdf" multiple style="display:none" onchange="handlePhotoUpload(event,'docs')">`;
  return html;
}

async function renderDocFolderForm() {
  const existing = docFolderEditId ? await DB.get('docFolders', docFolderEditId) : null;
  currentDocFolderName = existing ? existing.name : '';
  window.__docFolderIconDraft = existing ? (existing.icon || 'ti-folder') : 'ti-folder';
  if (existing && existing.coverImage) docFolderCoverDriveUrl = existing.coverImage;
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="${existing ? `goViewDocFolder('${existing.id}')` : "moreView='docFolders';renderMore()"}"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${existing ? 'Edit' : 'Add'} folder</span></div>

    <label class="field-label">Folder name</label>
    <input id="docFolder_name" value="${esc(existing ? existing.name : '')}" oninput="currentDocFolderName=this.value" style="margin-bottom:4px">
    ${existing ? `<p style="font-size:11px;color:var(--ink-soft);margin:0 0 16px">Renaming won't move files already uploaded under the old name — only new files land in the renamed Drive folder.</p>` : `<div style="margin-bottom:16px"></div>`}

    <label class="field-label">Cover image (optional)</label>
    <div id="docFolderCoverArea">${renderDocFolderCoverSection()}</div>

    <label class="field-label">Icon <span style="font-weight:400;color:var(--ink-soft);text-transform:none">— shown as a small badge on the cover image, or full-size if there's no cover</span></label>
    <div id="docFolderIconPicker" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;max-height:130px;overflow-y:auto;padding:4px;border:1px solid var(--line);border-radius:12px">
      ${DOC_FOLDER_ICON_CHOICES.map((ic) => `<button type="button" data-icon="${ic}" onclick="selectDocFolderIcon('${ic}')" style="width:38px;height:38px;border-radius:10px;display:flex;align-items:center;justify-content:center;border:1px solid var(--line);background:${ic === window.__docFolderIconDraft ? 'var(--gold-soft)' : 'var(--surface-raised)'}"><i class="ti ${ic}"></i></button>`).join('')}
    </div>

    ${renderDocExistingFilesGrid(existing && existing.fileLinks)}
    <label class="field-label">Add files</label>
    <div class="photo-grid" id="docsPhotoGrid" style="margin-bottom:8px">${renderDocNewFilesGrid()}</div>
    <p style="font-size:11px;color:var(--ink-soft);margin:0 0 16px">Tap a file to open it, or its name to rename it.</p>

    <button class="btn btn-primary" id="saveDocFolderBtn" onclick="saveDocFolder()">Save folder</button>
    ${existing ? `<button class="btn" style="background:var(--red-soft);color:var(--red);border-color:var(--red);margin-top:10px" onclick="deleteDocFolder('${existing.id}')"><i class="ti ti-trash"></i> Delete folder</button>` : ''}
  `;
}

let docFolderSaving = false; // re-entrancy guard — without this, tapping "Save folder" twice while it's mid-upload (no visible feedback otherwise) fires two overlapping saves that can each independently decide "no existing row yet" and both append, producing two live Sheet rows sharing the same ID instead of one row being updated
async function saveDocFolder() {
  if (docFolderSaving) return;
  const name = document.getElementById('docFolder_name').value.trim();
  if (!name) { alert('Give the folder a name.'); return; }
  const failedCount = countFailedUploads('docs');
  if (failedCount && !confirm(`${failedCount} file${failedCount === 1 ? '' : 's'} failed to upload and won't be saved. Continue anyway?`)) return;

  docFolderSaving = true;
  const btn = document.getElementById('saveDocFolderBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  if (docFolderCoverDraft && !docFolderCoverDriveUrl && !docFolderCoverUploading) {
    docFolderCoverUploading = true;
    updateDocFolderCoverSection();
    if (btn) { btn.textContent = 'Uploading cover image…'; }
    const result = await Sync.uploadPhoto(docFolderCoverDraft, name || 'Cover', (docFolderCoverFile && docFolderCoverFile.name) || 'cover', 'Homebase Documents');
    docFolderCoverUploading = false;
    if (result.ok) {
      docFolderCoverDriveUrl = result.url;
    } else {
      docFolderCoverUploadError = result.error;
      updateDocFolderCoverSection();
      docFolderSaving = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Save folder'; }
      alert(`The cover image couldn't be uploaded: ${result.error}. Fix the connection and try Save again, or remove the cover image to save without it.`);
      return;
    }
    updateDocFolderCoverSection();
  }
  if (btn) { btn.textContent = 'Saving…'; } // stays disabled straight through the rest of this — a second tap here is exactly what caused the duplicate-row bug

  await waitForPendingUploads('docs');
  const existing = docFolderEditId ? await DB.get('docFolders', docFolderEditId) : null;
  // Apply any renames typed in this session onto the existing (kept) links, keyed by
  // their ORIGINAL index so a rename always lands on the right file even after others
  // have been removed.
  const originalLinks = (existing && existing.fileLinks) || [];
  const keptWithNames = originalLinks
    .map((l, i) => ({ l, i }))
    .filter(({ i }) => !existingLinksRemoved.docFolder.includes(i))
    .map(({ l, i }) => ({ ...l, name: docExistingNameEdits[i] !== undefined ? docExistingNameEdits[i] : l.name }));
  // ...and any typed names onto the newly-uploaded links.
  const newLinks = photoUploadLinks.docs.filter(Boolean).map((l, i) => ({ ...l, name: docFileNameOverrides[i] || l.name }));

  const folder = {
    id: existing ? existing.id : uid(),
    name,
    icon: window.__docFolderIconDraft || 'ti-folder',
    coverImage: docFolderCoverDriveUrl || null,
    fileLinks: [...keptWithNames, ...newLinks],
    synced: false
  };
  await DB.put('docFolders', folder);
  Sync.pushEntry('DocFolders', folder).then(() => { folder.synced = true; DB.put('docFolders', folder); });
  docFileDrafts = []; photoUploadLinks.docs = []; existingLinksRemoved.docFolder = []; docExistingNameEdits = {}; docFileNameOverrides = []; docFolderEditId = null;
  docFolderCoverDraft = null; docFolderCoverFile = null; docFolderCoverDriveUrl = null; docFolderCoverUploadError = null;
  docFolderSaving = false;
  moreView = 'docFolders';
  renderMore();
}

async function deleteDocFolder(id) {
  if (!confirm('Delete this folder from Homebase? Files already uploaded stay safely in your Google Drive — this only removes the folder and its file list from the app.')) return;
  const folder = await DB.get('docFolders', id);
  folder.deleted = true;
  folder.synced = false;
  await DB.put('docFolders', folder);
  Sync.pushEntry('DocFolders', folder).then(() => DB.put('docFolders', folder));
  moreView = 'docFolders';
  renderMore();
}

const SYNC_PLAIN_LABEL = {
  synced: { text: 'Up to date', icon: 'ti-check', color: '#0F6E56', bg: 'var(--sage-soft)' },
  syncing: { text: 'Saving your changes…', icon: 'ti-refresh', color: 'var(--red)', bg: 'var(--rose-soft)' },
  pending: { text: 'Saving your changes…', icon: 'ti-clock', color: 'var(--red)', bg: 'var(--rose-soft)' },
  offline: { text: 'Not connected yet', icon: 'ti-cloud-off', color: 'var(--ink-soft)', bg: 'var(--line)' },
  error: { text: "Couldn't sync", icon: 'ti-alert-triangle', color: 'var(--red)', bg: 'var(--red-soft)' }
};

async function renderSyncDataPage() {
  const meta = await DB.get('settings', 'meta');
  const sheetUrl = meta ? meta.sheetUrl : '';
  const importCompleted = meta ? !!meta.importCompleted : false;
  const importedAt = meta ? meta.importedAt : null;
  const s = SYNC_PLAIN_LABEL[Sync.status] || SYNC_PLAIN_LABEL.offline;

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMoreMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Sync & data</span></div>

    <div class="card tight" style="display:flex;justify-content:space-between;align-items:center">
      <div><label class="field-label" style="margin:0">Signed in as</label><p style="font-size:13px;font-weight:600;margin:2px 0 0">${esc(Auth.email || 'Unknown')}</p></div>
      <button class="btn" style="width:auto;padding:8px 14px" onclick="if(confirm('Sign out? You will need to sign back in to use Homebase.')){Auth.signOut();}">Sign out</button>
    </div>

    <div class="card tight">
      <label class="field-label">Google Sheet</label>
      ${sheetUrl && !editingSheetUrl ? `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
          <span class="status-pill" style="background:var(--sage-soft);color:#0F6E56"><i class="ti ti-link"></i> <span>Connected</span></span>
          <button class="btn" style="width:auto;padding:8px 14px" onclick="editingSheetUrl=true;renderSyncDataPage()">Change</button>
        </div>
      ` : `
        <input id="sheetUrlInput" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(sheetUrl)}" style="margin-bottom:8px">
        <button class="btn btn-primary" onclick="saveSheetUrl()">Save</button>
        ${sheetUrl ? `<button class="btn" style="margin-top:8px" onclick="editingSheetUrl=false;renderSyncDataPage()">Cancel</button>` : ''}
      `}
      <div class="divider" style="margin:14px 0"></div>
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span class="status-pill" id="moreSyncPill" style="background:${s.bg};color:${s.color}"><i class="ti ${s.icon}"></i> <span id="moreSyncText">${s.text}</span></span>
        <button class="btn" style="width:auto;padding:8px 14px" onclick="Sync.fullSync({ visible: true }).then(renderSyncDataPage)">Retry now</button>
      </div>
      ${Sync.lastPullError ? `<p style="font-size:12px;color:var(--red);margin-top:8px"><i class="ti ti-alert-triangle"></i> Last sync was rejected: ${esc(Sync.lastPullError)}</p>` : ''}
    </div>

    <div class="card tight">
      <label class="field-label">Bring in your old spreadsheet data</label>
      ${importCompleted ? `
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span class="status-pill" style="background:var(--sage-soft);color:#0F6E56"><i class="ti ti-check"></i> <span>Already done${importedAt ? ' · ' + fmtDate(importedAt) : ''}</span></span>
          <button class="btn" style="width:auto;padding:8px 14px;font-size:12px" onclick="if(confirm('Only do this if you specifically need to re-import a corrected file — it could create duplicates if the same data is already here.')){resetImportLock();}">Unlock</button>
        </div>
        <p style="font-size:11px;color:var(--ink-soft);margin-top:8px">This status is shared across every device you use — if you did this on your phone, your laptop will show the same "Already done" here too. You don't need to repeat it per device.</p>
      ` : `
        <p style="font-size:12px;color:var(--ink-soft);margin-bottom:10px">If you have an old spreadsheet's worth of history to bring in, upload the converted file here. This is a one-time thing — do it on just one device, and it'll show up everywhere automatically from then on.</p>
        <input type="file" accept=".json" onchange="handleImportFile(event)" style="margin-bottom:8px">
      `}
      <p id="importStatus" style="font-size:12px;color:var(--ink-soft)"></p>
    </div>

    <div class="section-title" onclick="toggleCollapse(this)" style="cursor:pointer">
      <span>Advanced / troubleshooting <i class="ti collapse-chevron ti-chevron-right" style="font-size:11px;vertical-align:-1px"></i></span>
      <span></span>
    </div>
    <div class="collapse-body" style="display:none">
      <p style="font-size:11px;color:var(--ink-soft);margin:8px 0 12px">You shouldn't need this for normal use — only if something looks wrong, like the same category or store showing up twice.</p>
      <div class="card tight">
        <label class="field-label">Merge duplicate categories and stores</label>
        <p style="font-size:12px;color:var(--ink-soft);margin-bottom:10px">Finds categories, stores, cars, projects and Garage/Jazz types with the same name, keeps one, and moves everything onto it. Your Sheet is never cleared.</p>
        <button class="btn" id="dupCheckBtn" onclick="checkDuplicates()"><i class="ti ti-search"></i> Check for duplicates</button>
        <div id="dupResults" style="margin-top:10px"></div>
      </div>
    </div>
  `;
  updateMoreSyncPill();
}
async function resetImportLock() {
  const meta = (await DB.get('settings', 'meta')) || { id: 'meta' };
  meta.importCompleted = false;
  await DB.put('settings', meta);
  renderSyncDataPage();
}

function updateMoreSyncPill() {
  const pill = document.getElementById('moreSyncPill');
  if (!pill) return;
  const s = SYNC_PLAIN_LABEL[Sync.status] || SYNC_PLAIN_LABEL.offline;
  pill.style.background = s.bg;
  pill.style.color = s.color;
  pill.innerHTML = `<i class="ti ${s.icon}"></i> <span>${s.text}</span>`;
}
async function saveSheetUrl() {
  const url = document.getElementById('sheetUrlInput').value.trim();
  const meta = (await DB.get('settings', 'meta')) || { id: 'meta' };
  meta.sheetUrl = url;
  await DB.put('settings', meta);
  editingSheetUrl = false;
  try {
    await Sync.refreshStatus();
    Sync.fullSync().then(renderSyncDataPage);
  } catch (err) {
    console.warn('Sync status/retry hit an error, but the URL was saved:', err.message);
  }
  renderSyncDataPage();
}

// ---------- Cars & Projects manager ----------
let carsProjectsTab = 'cars';
async function renderCarsProjectsManager() {
  const cars = await DB.getAll('cars');
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMoreMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Cars</span></div>
    <p style="font-size:12px;color:var(--ink-soft);margin-bottom:14px">Projects moved to Categories & stores.</p>
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="addCarPrompt()"><i class="ti ti-plus"></i> Add car</button>
    <div>${cars.map((item) => `<div class="list-row" onclick="editCarPrompt('${item.id}')"><span>${esc(item.name)}</span><i class="ti ti-chevron-right"></i></div>`).join('') || '<div class="empty-state">None yet.</div>'}</div>
  `;
}
function addCarPrompt() {
  const name = prompt('Car name:'); if (!name) return;
  const c = { id: uid(), name, synced: false };
  DB.put('cars', c).then(() => { Sync.pushEntry('Cars', c).then(() => DB.put('cars', c)); renderCarsProjectsManager(); });
}
async function editCarPrompt(id) {
  const c = await DB.get('cars', id);
  const name = prompt('Car name:', c.name); if (!name) return;
  c.name = name; c.synced = false;
  await DB.put('cars', c);
  Sync.pushEntry('Cars', c).then(() => DB.put('cars', c));
  renderCarsProjectsManager();
}

// ---------- Garage Expense & Repair types manager ----------
let expenseRepairTab = 'expense';
async function renderExpenseRepairManager() {
  const expenseTypes = (await DB.getAll('expenseTypes')).filter((t) => !t.deleted);
  const repairTypes = (await DB.getAll('repairTypes')).filter((t) => !t.deleted);
  const list = expenseRepairTab === 'expense' ? expenseTypes : repairTypes;
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMoreMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Expense & repair types</span></div>
    <div class="chip-row">
      <button class="chip ${expenseRepairTab==='expense'?'active':''}" onclick="expenseRepairTab='expense';renderExpenseRepairManager()">Expense types</button>
      <button class="chip ${expenseRepairTab==='repair'?'active':''}" onclick="expenseRepairTab='repair';renderExpenseRepairManager()">Repair types</button>
    </div>
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="${expenseRepairTab==='expense'?'addExpenseTypePrompt()':'addRepairTypePrompt()'}"><i class="ti ti-plus"></i> Add ${expenseRepairTab==='expense'?'expense type':'repair type'}</button>
    <button class="btn" style="margin-bottom:14px" onclick="cleanUpExpenseRepairDuplicates()"><i class="ti ti-git-merge"></i> Merge duplicate names</button>
    <div>${list.map((item) => expenseRepairTab==='expense'
      ? `<div class="list-row" onclick="editExpenseTypePrompt('${item.id}')"><span><i class="ti ${item.icon||'ti-tool'}"></i> ${esc(item.name)}</span><i class="ti ti-chevron-right"></i></div>`
      : `<div class="list-row" onclick="editRepairTypePrompt('${item.id}')"><span>${esc(item.name)}</span><i class="ti ti-chevron-right"></i></div>`
    ).join('') || '<div class="empty-state">None yet.</div>'}</div>
  `;
}
function addExpenseTypePrompt() {
  const name = prompt('Expense type name:'); if (!name) return;
  DB.getAll('expenseTypes').then(async (all) => {
    const dupe = all.find((t) => !t.deleted && t.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (dupe && !confirm(`"${dupe.name}" already exists. Add another one with the same name anyway?`)) return;
    const hasRepair = confirm('Needs a repair-subtype dropdown (like Mechanical Repairs)?');
    const t = { id: uid(), name, icon: 'ti-tool', hasRepairSubtype: hasRepair, synced: false };
    await DB.put('expenseTypes', t);
    Sync.pushEntry('ExpenseTypes', t).then(() => { t.synced = true; DB.put('expenseTypes', t); });
    renderExpenseRepairManager();
  });
}
function addRepairTypePrompt() {
  const name = prompt('Repair type name:'); if (!name) return;
  DB.getAll('repairTypes').then(async (all) => {
    const dupe = all.find((t) => !t.deleted && t.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (dupe && !confirm(`"${dupe.name}" already exists. Add another one with the same name anyway?`)) return;
    const t = { id: uid(), name, synced: false };
    await DB.put('repairTypes', t);
    Sync.pushEntry('RepairTypes', t).then(() => { t.synced = true; DB.put('repairTypes', t); });
    renderExpenseRepairManager();
  });
}
async function editExpenseTypePrompt(id) {
  const t = await DB.get('expenseTypes', id);
  const name = prompt('Expense type name:', t.name); if (!name) return;
  t.name = name; t.synced = false;
  await DB.put('expenseTypes', t);
  Sync.pushEntry('ExpenseTypes', t).then(() => { t.synced = true; DB.put('expenseTypes', t); });
  renderExpenseRepairManager();
}
async function editRepairTypePrompt(id) {
  const t = await DB.get('repairTypes', id);
  const name = prompt('Repair type name:', t.name); if (!name) return;
  t.name = name; t.synced = false;
  await DB.put('repairTypes', t);
  Sync.pushEntry('RepairTypes', t).then(() => { t.synced = true; DB.put('repairTypes', t); });
  renderExpenseRepairManager();
}

function promptNewCarInline() {
  const name = prompt('New car name:'); if (!name) { document.getElementById('f_car').value = ''; return; }
  DB.put('cars', { id: uid(), name }).then((c) => { window.__cars.push(c); onCategoryChange(true); document.getElementById('f_car').value = c.id; });
}
function openProjectPickerModal() {
  const projects = (window.__projects || []).slice().sort((a, b) => a.name.localeCompare(b.name));
  const currentVal = document.getElementById('f_project').value;
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:14px">Select project</p>
    <input placeholder="Search projects..." oninput="filterPickerList(this,'projectPickerList')" style="margin-bottom:12px">
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="promptNewProjectInline()"><i class="ti ti-plus"></i> Add new project</button>
    <div class="check-list" id="projectPickerList" style="max-height:55vh">
      ${projects.map((p) => `
        <div class="list-row" onclick="selectProjectFromPicker('${p.id}')" style="${currentVal===p.id?'background:var(--gold-soft);border-radius:10px':''}">
          <div style="display:flex;align-items:center;gap:10px">
            <div class="icon-badge" style="background:var(--gold-soft)"><i class="ti ti-tools"></i></div>
            <span>${esc(p.name)}</span>
          </div>
        </div>
      `).join('') || '<div class="empty-state">No projects yet.</div>'}
      <div class="empty-state picker-empty-msg" style="display:none">No matches.</div>
    </div>
  `;
  openModal();
}
function selectProjectFromPicker(id) {
  document.getElementById('f_project').value = id;
  closeModal();
  updateProjectButtonDisplay();
}
function updateProjectButtonDisplay() {
  const el = document.getElementById('f_projectButtonContent');
  if (!el) return;
  const id = document.getElementById('f_project').value;
  const p = (window.__projects || []).find((x) => x.id === id);
  el.textContent = p ? p.name : 'Select…';
}
function promptNewProjectInline() {
  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:16px">Add project</p>
    <div class="field"><label class="field-label">Name</label><input id="inline_project_name" placeholder="e.g. Backyard"></div>
    <button class="btn btn-primary" onclick="saveInlineProject()">Save</button>
  `;
  openModal();
}
async function saveInlineProject() {
  const name = document.getElementById('inline_project_name').value.trim();
  if (!name) { alert('Project needs a name.'); return; }
  const p = { id: uid(), name, hidden: false, synced: false };
  await DB.put('projects', p);
  Sync.pushEntry('Projects', p).then(() => DB.put('projects', p));
  window.__projects.push(p);
  closeModal();
  const sel = document.getElementById('f_project');
  if (sel) { sel.value = p.id; updateProjectButtonDisplay(); }
}

// ============ MERGE DUPLICATES ============
// Finds dimension records (categories, stores, cars, ...) that share a name, keeps one,
// points every record that used a duplicate at the keeper, then deletes the duplicates
// through the normal sync path — so the Sheet removes those rows itself and archives
// them into its Changes tabs. Nothing is ever cleared wholesale, so tabs the app
// doesn't hold locally (ReportLog, NotifyDevices, Meta) are never at risk.
//
// `refs` lists every place an ID pointing at the target can live. `nested` refs are
// arrays of objects (a car split), where each element carries its own ID field.
const DUPLICATE_MERGE_TARGETS = [
  { store: 'categories', label: 'Category', icon: 'ti-tag', conflictField: 'type', refs: [
    { store: 'entries', field: 'categoryId' },
    { store: 'recurring', field: 'categoryId' },
    { store: 'payees', field: 'defaultCategoryId' }
  ] },
  { store: 'payees', label: 'Store', icon: 'ti-building-store', refs: [
    { store: 'entries', field: 'storeId' },
    { store: 'recurring', field: 'storeId' },
    { store: 'buildExpenses', field: 'storeId' },
    { store: 'categories', field: 'defaultStoreId' }
  ] },
  { store: 'cars', label: 'Car', icon: 'ti-car', refs: [
    { store: 'entries', field: 'carId' },
    { store: 'recurring', field: 'carId' },
    { store: 'entries', nested: 'carSplit', field: 'carId' },
    { store: 'recurring', nested: 'carSplit', field: 'carId' }
  ] },
  { store: 'projects', label: 'Project', icon: 'ti-tools', refs: [
    { store: 'entries', field: 'projectId' },
    { store: 'recurring', field: 'projectId' }
  ] },
  { store: 'expenseTypes', label: 'Garage expense type', icon: 'ti-tool', refs: [{ store: 'garageCosts', field: 'expenseTypeId' }] },
  { store: 'repairTypes', label: 'Garage repair type', icon: 'ti-tool', refs: [{ store: 'garageCosts', field: 'repairTypeId' }] },
  { store: 'issueTypes', label: 'Jazz issue type', icon: 'ti-paw', refs: [{ store: 'jazzIssues', field: 'typeId' }] },
  { store: 'vetClinics', label: 'Vet clinic', icon: 'ti-building-hospital', refs: [{ store: 'jazzIssues', field: 'vetClinicId' }] }
];

const DUP_SKIP_FIELDS = ['id', 'name', 'hidden', 'deleted', 'synced', '_mt'];
function dupBlank(v) { return v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length); }
function dupNameKey(name) { return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
function dupSheetFor(store) { const job = SYNC_JOBS.find((j) => j.store === store); return job ? job.sheet : null; }

// Read-only: works out what a merge would do, without changing anything.
async function planDuplicateMerge() {
  const cache = {};
  const load = async (store) => (cache[store] = cache[store] || (await DB.getAll(store)).filter((r) => !r.deleted));
  const groups = [];
  const skipped = [];

  for (const target of DUPLICATE_MERGE_TARGETS) {
    const items = await load(target.store);
    const byName = {};
    items.forEach((r) => { const k = dupNameKey(r.name); if (k) (byName[k] = byName[k] || []).push(r); });

    for (const key of Object.keys(byName)) {
      const group = byName[key];
      if (group.length < 2) continue;

      // Two categories with the same name but different types (one income, one
      // expense) aren't really duplicates — merging them would mix up the totals.
      if (target.conflictField) {
        const values = [...new Set(group.map((r) => r[target.conflictField]).filter((v) => !dupBlank(v)))];
        if (values.length > 1) { skipped.push(`${target.label} "${group[0].name}" — copies have different types (${values.join(', ')}), left alone`); continue; }
      }

      // How many records use each copy, per kind of record, for the keeper choice
      // and for the preview.
      const usage = {};
      group.forEach((r) => { usage[r.id] = {}; });
      for (const ref of target.refs) {
        const records = await load(ref.store);
        records.forEach((rec) => {
          const ids = ref.nested ? (rec[ref.nested] || []).map((x) => x && x[ref.field]) : [rec[ref.field]];
          new Set(ids).forEach((id) => { if (usage[id]) usage[id][ref.store] = (usage[id][ref.store] || 0) + 1; });
        });
      }
      const total = (id) => Object.values(usage[id]).reduce((a, b) => a + b, 0);
      const filled = (r) => Object.keys(r).filter((k) => !DUP_SKIP_FIELDS.includes(k) && !dupBlank(r[k])).length;

      // Keep the copy that's actually in use: visible beats hidden, then most records,
      // then the most filled-in settings (budget, logo, type), then a stable tiebreak.
      const sorted = group.slice().sort((a, b) =>
        (!!a.hidden - !!b.hidden) || (total(b.id) - total(a.id)) || (filled(b) - filled(a)) || String(a.id).localeCompare(String(b.id)));
      groups.push({ target, keeper: sorted[0], dupes: sorted.slice(1), usage });
    }
  }
  return { groups, skipped };
}

const DUP_STORE_WORDS = { entries: ['entry', 'entries'], recurring: ['recurring rule', 'recurring rules'], buildExpenses: ['Build expense', 'Build expenses'], payees: ['store default', 'store defaults'], categories: ['category default', 'category defaults'], garageCosts: ['Garage cost', 'Garage costs'], jazzIssues: ['Jazz entry', 'Jazz entries'] };
function dupUsageText(counts) {
  const parts = Object.keys(counts).filter((k) => counts[k]).map((k) => { const w = DUP_STORE_WORDS[k] || [k, k]; return `${counts[k]} ${counts[k] === 1 ? w[0] : w[1]}`; });
  return parts.length ? parts.join(', ') : 'not used anywhere';
}

let duplicatePlan = null;
async function checkDuplicates() {
  const out = document.getElementById('dupResults');
  out.innerHTML = '<p style="font-size:12px;color:var(--ink-soft)">Getting the latest from your Sheet first…</p>';
  // Work from fresh data, so a duplicate someone just made on another device is caught.
  try { await Sync.pullAll(); } catch (e) { /* offline is fine for the check itself */ }
  duplicatePlan = await planDuplicateMerge();
  renderDuplicatePlan();
}

function renderDuplicatePlan() {
  const out = document.getElementById('dupResults');
  if (!out || !duplicatePlan) return;
  const { groups, skipped } = duplicatePlan;
  const dupeCount = groups.reduce((n, g) => n + g.dupes.length, 0);
  const skippedHtml = skipped.length ? `<p style="font-size:11px;color:var(--ink-soft);margin-top:8px">${skipped.map(esc).join('<br>')}</p>` : '';
  if (!groups.length) {
    out.innerHTML = `<p style="font-size:12px;color:#0F6E56"><i class="ti ti-check"></i> No duplicates found.</p>${skippedHtml}`;
    return;
  }
  out.innerHTML = `
    <p style="font-size:12px;font-weight:600;margin-bottom:8px">Found ${groups.length} duplicate name${groups.length === 1 ? '' : 's'}</p>
    ${groups.map((g) => {
      const merged = {};
      g.dupes.forEach((d) => Object.entries(g.usage[d.id]).forEach(([k, v]) => { merged[k] = (merged[k] || 0) + v; }));
      return `
      <div style="border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px">
        <p style="font-size:13px;font-weight:600;margin-bottom:5px"><i class="ti ${g.target.icon}" style="color:#8a6412"></i> ${esc(g.keeper.name)} <span style="font-weight:400;color:var(--ink-soft)">· ${g.target.label}, ${g.dupes.length + 1} copies</span></p>
        <p style="font-size:12px;color:#0F6E56;margin-bottom:2px"><i class="ti ti-check"></i> Keeps: ${g.keeper.hidden ? 'hidden copy (will be made visible), ' : ''}${dupUsageText(g.usage[g.keeper.id])}</p>
        <p style="font-size:12px;color:var(--red)"><i class="ti ti-arrow-right"></i> Merges ${g.dupes.length === 1 ? '' : g.dupes.length + ' copies: '}${dupUsageText(merged)}</p>
      </div>`;
    }).join('')}
    <button class="btn btn-primary" id="dupMergeBtn" onclick="runDuplicateMerge()">Merge ${dupeCount} duplicate${dupeCount === 1 ? '' : 's'}</button>
    <p style="font-size:11px;color:var(--ink-soft);margin-top:8px">Removed copies are saved in the Sheet's Changes tabs.</p>
    ${skippedHtml}
    <p id="dupMergeStatus" style="font-size:12px;color:var(--ink-soft);margin-top:8px"></p>
  `;
}

// Pushes records in chunks the same way retryAllPending does, but reports whether
// every chunk landed — the merge only deletes duplicates once the repointed records
// are safely in the Sheet.
async function dupPushAll(store, records) {
  const job = SYNC_JOBS.find((j) => j.store === store);
  if (!job || !records.length) return true;
  for (let i = 0; i < records.length; i += 200) {
    const chunk = records.slice(i, i + 200);
    const payloads = chunk.map((r) => { const p = { ...r }; job.strip.forEach((k) => delete p[k]); return p; });
    const ok = await Sync.pushBatch(job.sheet, payloads);
    if (!ok) return false;
    chunk.forEach((r, idx) => { r.synced = true; r._mt = payloads[idx]._mt; });
    await DB.putMany(store, chunk);
  }
  return true;
}

async function runDuplicateMerge() {
  if (!duplicatePlan || !duplicatePlan.groups.length) return;
  if (!navigator.onLine) { alert("You're offline. Connect first, so the merge can reach your Sheet."); return; }
  if (!confirm('Merge these duplicates? Everything that used a duplicate moves to the copy being kept, then the extra copies are deleted. Removed copies stay in the Sheet\'s Changes tabs.')) return;
  const btn = document.getElementById('dupMergeBtn');
  const statusEl = document.getElementById('dupMergeStatus');
  btn.disabled = true;

  // Re-plan from what's on the device right now, in case anything changed since the check.
  const { groups } = await planDuplicateMerge();
  const changed = {};    // store -> Map(id -> record) of repointed records to push
  const keepers = {};    // store -> keeper records with filled-in settings
  const toDelete = {};   // store -> duplicate records to delete

  const remap = {};      // store -> { dupeId: keeperId }
  groups.forEach((g) => {
    remap[g.target.store] = remap[g.target.store] || {};
    g.dupes.forEach((d) => { remap[g.target.store][d.id] = g.keeper.id; });
  });

  statusEl.textContent = 'Moving records onto the copies being kept…';
  for (const target of DUPLICATE_MERGE_TARGETS) {
    const map = remap[target.store];
    if (!map) continue;
    for (const ref of target.refs) {
      // Read through the pending map, so a record touched by two targets (an entry
      // with both a duplicate category and a duplicate store) keeps both changes.
      const pending = (changed[ref.store] = changed[ref.store] || new Map());
      const records = (await DB.getAll(ref.store)).filter((r) => !r.deleted).map((r) => pending.get(r.id) || r);
      for (const rec of records) {
        let touched = false;
        if (ref.nested) {
          (rec[ref.nested] || []).forEach((x) => { if (x && map[x[ref.field]]) { x[ref.field] = map[x[ref.field]]; touched = true; } });
          // A split that had both copies of the same car now names it twice — fold
          // those into one share so the per-car totals stay right.
          if (touched) {
            const merged = [];
            rec[ref.nested].forEach((x) => {
              const same = x && merged.find((m) => m && m[ref.field] === x[ref.field]);
              if (same) same.amount = Math.round(((Number(same.amount) || 0) + (Number(x.amount) || 0)) * 100) / 100;
              else merged.push(x);
            });
            rec[ref.nested] = merged;
          }
        } else if (map[rec[ref.field]]) {
          rec[ref.field] = map[rec[ref.field]];
          touched = true;
        }
        if (touched) { rec.synced = false; pending.set(rec.id, rec); }
      }
    }
  }

  // The keeper picks up any setting only a duplicate had (a budget, a logo, a type),
  // and is made visible if the copy being kept happened to be hidden.
  for (const g of groups) {
    const store = g.target.store;
    const pending = (changed[store] = changed[store] || new Map());
    const keeper = pending.get(g.keeper.id) || g.keeper;
    let touched = false;
    if (keeper.hidden) { keeper.hidden = false; touched = true; }
    g.dupes.map((d) => pending.get(d.id) || d).forEach((d) => Object.keys(d).forEach((k) => {
      if (!DUP_SKIP_FIELDS.includes(k) && dupBlank(keeper[k]) && !dupBlank(d[k])) { keeper[k] = d[k]; touched = true; }
    }));
    if (touched) { keeper.synced = false; pending.set(keeper.id, keeper); }
    (keepers[store] = keepers[store] || []).push(keeper);
    (toDelete[store] = toDelete[store] || []).push(...g.dupes.map((d) => pending.get(d.id) || d));
  }
  // A duplicate is about to be deleted, so it never needs its own repointed version pushed.
  Object.keys(toDelete).forEach((store) => toDelete[store].forEach((d) => changed[store] && changed[store].delete(d.id)));

  // Save locally first, then send. synced:false means a background pull won't overwrite
  // these, and if a send fails the normal sync will retry them later.
  for (const store of Object.keys(changed)) {
    const list = [...changed[store].values()];
    if (list.length) await DB.putMany(store, list);
  }

  statusEl.textContent = 'Sending the changes to your Sheet…';
  let allSent = true;
  for (const store of Object.keys(changed)) {
    if (!(await dupPushAll(store, [...changed[store].values()]))) allSent = false;
  }
  if (!allSent) {
    statusEl.innerHTML = "<b>Paused.</b> Some changes didn't reach your Sheet yet, so no duplicates were deleted. They'll keep syncing in the background — run Check for duplicates again in a minute to finish.";
    btn.disabled = false;
    Sync.retryAllPending();
    return;
  }

  statusEl.textContent = 'Removing the extra copies…';
  let removed = 0, failed = 0;
  for (const store of Object.keys(toDelete)) {
    const dupes = toDelete[store].map((d) => ({ ...d, deleted: true, hidden: true, synced: false }));
    await DB.putMany(store, dupes); // hidden right away, even before the Sheet confirms
    const job = SYNC_JOBS.find((j) => j.store === store);
    const payloads = dupes.map((d) => { const p = { ...d }; job.strip.forEach((k) => delete p[k]); return p; });
    if (await Sync.pushBatch(job.sheet, payloads)) {
      // Kept locally as a deleted record (not removed outright) so a pull that lands
      // before the Sheet catches up can't bring the duplicate back. The normal
      // missing-from-Sheet check clears it off the device on the next couple of pulls.
      dupes.forEach((d, idx) => { d.synced = true; d._mt = payloads[idx]._mt; });
      await DB.putMany(store, dupes);
      removed += dupes.length;
    } else {
      failed += dupes.length; // stays marked deleted; background sync sends it later
    }
  }

  const moved = Object.values(changed).reduce((n, m) => n + m.size, 0);
  statusEl.innerHTML = failed
    ? `<b>Almost done.</b> Moved ${moved} record${moved === 1 ? '' : 's'} and removed ${removed} duplicate${removed === 1 ? '' : 's'}. ${failed} more will be removed once your Sheet responds.`
    : `<b>Done.</b> Moved ${moved} record${moved === 1 ? '' : 's'} and removed ${removed} duplicate${removed === 1 ? '' : 's'}.`;
  if (failed) Sync.retryAllPending();
  btn.style.display = 'none';
  duplicatePlan = null;
}

// ============ RECURRING ENTRIES ============
// Schedule shapes:
//   everyNDays: { n: number }
//   weekly:     { weekday: 0-6 (Sun-Sat), interval: number (1=every week, 2=biweekly, ...) }
//   monthly:    { day: 1-31 (clamped to month length) }

function daysInMonth(y, m) { return new Date(y, m + 1, 0).getDate(); } // m is 0-indexed
function addDaysISO(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return fmtISO(d);
}
function daysBetween(a, b) {
  return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
}

// Returns the next occurrence date strictly after `afterDateStr`, or the first
// occurrence on/after startDate if afterDateStr is null/undefined.
function nextOccurrence(rule, afterDateStr) {
  if (rule.repeatType === 'everyNDays') {
    const n = rule.n || 1;
    if (!afterDateStr) return rule.startDate;
    const diff = daysBetween(rule.startDate, afterDateStr);
    const k = Math.floor(diff / n) + 1;
    return addDaysISO(rule.startDate, k * n);
  }
  if (rule.repeatType === 'weekly') {
    const interval = rule.interval || 1;
    // Find the first date >= startDate matching the target weekday — the "anchor"
    const start = new Date(rule.startDate + 'T00:00:00');
    let shift = (rule.weekday - start.getDay() + 7) % 7;
    const anchor = fmtISO(new Date(start.getFullYear(), start.getMonth(), start.getDate() + shift));
    if (!afterDateStr) return anchor;
    const weeksSince = Math.floor(daysBetween(anchor, afterDateStr) / 7);
    let k = weeksSince + 1;
    while (k % interval !== 0) k++;
    return addDaysISO(anchor, k * 7);
  }
  if (rule.repeatType === 'monthly') {
    const day = rule.day || 1;
    const clampDate = (y, m) => { const d = Math.min(day, daysInMonth(y, m)); return fmtISO(new Date(y, m, d)); };
    if (!afterDateStr) {
      const start = new Date(rule.startDate + 'T00:00:00');
      let candidate = clampDate(start.getFullYear(), start.getMonth());
      if (candidate < rule.startDate) candidate = clampDate(start.getFullYear(), start.getMonth() + 1);
      return candidate;
    }
    const after = new Date(afterDateStr + 'T00:00:00');
    let candidate = clampDate(after.getFullYear(), after.getMonth());
    if (candidate <= afterDateStr) candidate = clampDate(after.getFullYear(), after.getMonth() + 1);
    return candidate;
  }
  return null;
}

// Generates any occurrences due up to and including today, for every rule. Safe to
// call repeatedly — only ever moves forward from each rule's own lastGeneratedDate.
async function processRecurringEntries() {
  const rules = await getActiveRecurring();
  const today = todayStr();
  let generated = 0;
  for (const rule of rules) {
    let cursor = nextOccurrence(rule, rule.lastGeneratedDate || null);
    let changed = false;
    while (cursor && cursor <= today) {
      const entry = {
        id: uid(), date: cursor, categoryId: rule.categoryId, categoryName: rule.categoryName,
        storeId: rule.storeId, storeName: rule.storeName, amount: rule.amount, description: rule.description,
        type: rule.type, ...recurringEntryTags(rule),
        transferDirection: rule.type === 'transfer' ? (rule.transferDirection || 'out') : null,
        recurringId: rule.id, synced: false
      };
      if (!generated) Sync.setProgress({ stage: 'recurring' }); // only shows during a visible sync run
      generated++;
      await DB.put('entries', entry);
      Sync.pushEntry('Finance', entry).then(() => DB.put('entries', entry));
      rule.lastGeneratedDate = cursor;
      changed = true;
      cursor = nextOccurrence(rule, cursor);
    }
    if (changed) {
      rule.synced = false;
      await DB.put('recurring', rule);
      Sync.pushEntry('Recurring', rule).then(() => DB.put('recurring', rule));
    }
  }
  return generated;
}

// The car / project / car split a rule carries onto every entry it generates, in the
// exact shape a hand-added entry has — so the car and project reports pick recurring
// bills up the same way. Must match recurringEntryTags_() in the Apps Script, which
// generates these too when the app is closed. A split is re-scaled to the rule's amount
// as a safety net, so the per-car shares always add up to what was actually charged.
function recurringEntryTags(rule) {
  const tags = { carId: null, projectId: null, carName: '', projectName: '', carSplit: null, debtId: null, debtName: '' };
  // A debt payment carries its debt, so a recurring minimum lowers the right balance.
  if (rule.debtId) { tags.debtId = rule.debtId; tags.debtName = rule.debtName || ''; }
  if (Array.isArray(rule.carSplit) && rule.carSplit.length) {
    const total = rule.carSplit.reduce((s, x) => s + (+x.amount || 0), 0);
    const amount = +rule.amount || 0;
    let split = rule.carSplit.map((x) => ({ carId: x.carId, amount: +x.amount || 0 }));
    if (Math.abs(total - amount) > 0.005) {
      split = total > 0
        ? split.map((x) => ({ carId: x.carId, amount: +((x.amount / total) * amount).toFixed(2) }))
        : split.map((x) => ({ carId: x.carId, amount: +(amount / split.length).toFixed(2) }));
    }
    tags.carSplit = split;
    tags.carName = rule.carName || '';
  } else if (rule.carId) {
    tags.carId = rule.carId;
    tags.carName = rule.carName || '';
  } else if (rule.projectId) {
    tags.projectId = rule.projectId;
    tags.projectName = rule.projectName || '';
  }
  return tags;
}

function recurringScheduleLabel(rule) {
  if (rule.repeatType === 'everyNDays') return `Every ${rule.n} day${rule.n===1?'':'s'}`;
  if (rule.repeatType === 'weekly') {
    const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    return rule.interval === 1 ? `Every ${days[rule.weekday]}` : `Every ${rule.interval} weeks, ${days[rule.weekday]}`;
  }
  if (rule.repeatType === 'monthly') return `Monthly, on the ${rule.day}${['th','st','nd','rd'][(rule.day%10===1&&rule.day!==11)?1:(rule.day%10===2&&rule.day!==12)?2:(rule.day%10===3&&rule.day!==13)?3:0]}`;
  return '';
}

async function renderRecurringManager() {
  const rules = (await getActiveRecurring()).sort((a, b) => (a.description||'').localeCompare(b.description||''));
  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goMoreMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Recurring entries</span></div>
    <button class="btn btn-primary" style="margin-bottom:14px" onclick="openRecurringModal()"><i class="ti ti-plus"></i> Add recurring entry</button>
    <div>${rules.length ? rules.map((r) => `
      <div class="list-row" onclick="openRecurringModal('${r.id}')">
        <div><span style="font-weight:600">${esc(r.categoryName || '')}${r.storeName ? ' · ' + esc(r.storeName) : ''}</span><div class="entry-desc">${esc(recurringScheduleLabel(r))}${r.carName || r.projectName ? ` · <i class="ti ${r.projectName ? 'ti-tools' : 'ti-car'}" style="font-size:12px;vertical-align:-1px"></i> ${esc(r.carName || r.projectName)}` : ''}</div></div>
        <span style="font-weight:600">${fmtMoney(r.amount)}</span>
      </div>
    `).join('') : '<div class="empty-state">No recurring entries yet.</div>'}</div>
  `;
}

async function openRecurringModal(editId) {
  const categories = (await DB.getAll('categories')).filter((c) => !c.hidden).sort((a,b) => a.name.localeCompare(b.name));
  const payees = (await DB.getAll('payees')).sort((a,b) => a.name.localeCompare(b.name));
  const existing = editId ? await DB.get('recurring', editId) : null;
  window.__recurringEditId = editId || null;
  window.__recurringRepeatType = existing ? existing.repeatType : 'monthly';
  window.__recCategories = categories;
  window.__recCars = await DB.getAll('cars');
  window.__recDebts = await getDebtPickerList();
  window.__recProjects = (await DB.getAll('projects')).filter((p) => !p.hidden);
  window.__recExisting = existing;

  document.getElementById('modalSheet').innerHTML = `
    <div class="sheet-handle"></div>
    <p style="font-family:'Fraunces',serif;font-size:17px;font-weight:600;margin-bottom:16px">${existing ? 'Edit' : 'Add'} recurring entry</p>
    <div class="field"><label class="field-label">Category</label>
      <select id="rec_category" onchange="onRecurringCategoryChange()">${categories.map((c) => `<option value="${c.id}" ${existing && existing.categoryId===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select>
    </div>
    <div id="recConditionalArea"></div>
    <div class="field"><label class="field-label">Store</label>
      <select id="rec_store"><option value="">None</option>${payees.map((p) => `<option value="${p.id}" ${existing && existing.storeId===p.id?'selected':''}>${esc(p.name)}</option>`).join('')}</select>
    </div>
    <div class="field"><label class="field-label">Amount</label><input type="number" step="0.01" id="rec_amount" value="${existing ? existing.amount : ''}" oninput="onRecurringAmountChange()"></div>
    <div class="field"><label class="field-label">Description</label><input id="rec_description" value="${existing ? esc(existing.description||'') : ''}"></div>

    <label class="field-label">Repeats</label>
    <div class="btn-toggle-row" id="recRepeatToggle">
      <button type="button" class="btn-toggle" onclick="selectRecurringRepeat(this,'everyNDays')">Every N days</button>
      <button type="button" class="btn-toggle" onclick="selectRecurringRepeat(this,'weekly')">Weekly</button>
      <button type="button" class="btn-toggle" onclick="selectRecurringRepeat(this,'monthly')">Monthly</button>
    </div>
    <div id="recScheduleArea" style="margin-bottom:14px"></div>

    <div class="field"><label class="field-label">Starting from</label><input type="date" id="rec_start" value="${existing ? existing.startDate : todayStr()}"></div>

    <button class="btn btn-primary" style="margin-bottom:10px" onclick="saveRecurring()">${existing ? 'Save changes' : 'Save recurring entry'}</button>
    ${existing ? `<button class="btn" style="background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="deleteRecurring('${existing.id}')">Delete</button>` : ''}
  `;
  const idx = { everyNDays: 1, weekly: 2, monthly: 3 }[window.__recurringRepeatType];
  selectRecurringRepeat(document.querySelector(`#recRepeatToggle button:nth-child(${idx})`), window.__recurringRepeatType, existing);
  onRecurringCategoryChange(true);
  openModal();
}

// The recurring form's version of the Add entry conditional field: a car dropdown, a
// project dropdown, or the car-split chips, depending on the category. On first open
// it restores what the rule was saved with; after a category change it starts fresh.
let recCarSplitDraft = [];
function onRecurringCategoryChange(initial) {
  const area = document.getElementById('recConditionalArea');
  if (!area) return;
  const catId = document.getElementById('rec_category').value;
  const cat = (window.__recCategories || []).find((c) => c.id === catId) || {};
  const saved = initial && window.__recExisting && window.__recExisting.categoryId === catId ? window.__recExisting : null;
  const cars = window.__recCars || [];
  recCarSplitDraft = [];
  if (cat.conditionalField === 'car') {
    const pre = saved && saved.carId ? saved.carId : '';
    const missing = pre && !cars.some((c) => c.id === pre) ? `<option value="${pre}" selected>${esc(saved.carName || 'Unknown car')}</option>` : '';
    area.innerHTML = `<div class="card tight" style="background:var(--surface);margin-bottom:14px"><label class="field-label"><i class="ti ti-car"></i> Car</label><select id="rec_car">${missing}${cars.map((c) => `<option value="${c.id}" ${pre === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>`;
  } else if (cat.conditionalField === 'project') {
    const projects = window.__recProjects || [];
    const pre = saved && saved.projectId ? saved.projectId : '';
    const missing = pre && !projects.some((p) => p.id === pre) ? `<option value="${pre}" selected>${esc(saved.projectName || 'Unknown project')}</option>` : '';
    area.innerHTML = `<div class="card tight" style="background:var(--surface);margin-bottom:14px"><label class="field-label"><i class="ti ti-tools"></i> Project</label><select id="rec_project"><option value="">None</option>${missing}${projects.map((p) => `<option value="${p.id}" ${pre === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>`;
  } else if (cat.conditionalField === 'carSplit') {
    const savedSplit = saved && Array.isArray(saved.carSplit) ? saved.carSplit : [];
    recCarSplitDraft = cars.map((c) => {
      const x = savedSplit.find((y) => y.carId === c.id);
      return { carId: c.id, name: c.name, checked: !!x, amount: x ? (+x.amount || 0) : 0 };
    });
    area.innerHTML = renderRecCarSplitUI();
  } else if (cat.conditionalField === 'debt') {
    area.innerHTML = `<div style="margin-bottom:14px">${renderDebtPickerCard('rec_debt', saved && saved.debtId ? saved.debtId : '', window.__recDebts || [], saved && saved.debtName)}</div>`;
  } else {
    area.innerHTML = '';
  }
}
function renderRecCarSplitUI() {
  return `<div class="card tight" style="background:var(--surface);margin-bottom:14px">
    <label class="field-label"><i class="ti ti-car"></i> Cars covered</label>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px">
      ${recCarSplitDraft.map((c, i) => `<button type="button" class="chip ${c.checked ? 'active' : ''}" onclick="toggleRecCarSplit(${i})">${esc(c.name)}${c.checked ? ' ✓' : ''}</button>`).join('')}
    </div>
    <div>${recCarSplitDraft.filter((c) => c.checked).map((c) => `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><span style="font-size:13px">${esc(c.name)}</span><input type="number" step="0.01" style="width:100px;text-align:right" onchange="updateRecCarSplitAmount('${c.carId}', this.value)" value="${c.amount}"></div>`).join('')}</div>
  </div>`;
}
function splitRecEvenly() {
  const checked = recCarSplitDraft.filter((c) => c.checked);
  const total = parseFloat(document.getElementById('rec_amount').value) || 0;
  checked.forEach((c) => (c.amount = +(total / checked.length).toFixed(2)));
}
function toggleRecCarSplit(i) {
  recCarSplitDraft[i].checked = !recCarSplitDraft[i].checked;
  if (recCarSplitDraft.some((c) => c.checked)) splitRecEvenly();
  document.getElementById('recConditionalArea').innerHTML = renderRecCarSplitUI();
}
function updateRecCarSplitAmount(carId, val) {
  const c = recCarSplitDraft.find((x) => x.carId === carId);
  if (c) c.amount = parseFloat(val) || 0;
}
// Changing the amount keeps a custom split's proportions (e.g. 60/40) and just scales it;
// an even split stays even.
function onRecurringAmountChange() {
  const checked = recCarSplitDraft.filter((c) => c.checked);
  if (!checked.length) return;
  const total = parseFloat(document.getElementById('rec_amount').value) || 0;
  const prev = checked.reduce((s, c) => s + c.amount, 0);
  if (prev > 0) checked.forEach((c) => (c.amount = +((c.amount / prev) * total).toFixed(2)));
  else splitRecEvenly();
  document.getElementById('recConditionalArea').innerHTML = renderRecCarSplitUI();
}
function selectRecurringRepeat(btn, type, existing) {
  document.querySelectorAll('#recRepeatToggle .btn-toggle').forEach((b) => b.classList.remove('active-neutral'));
  if (btn) btn.classList.add('active-neutral');
  window.__recurringRepeatType = type;
  const area = document.getElementById('recScheduleArea');
  if (type === 'everyNDays') {
    area.innerHTML = `<label class="field-label">Every how many days?</label><input type="number" id="rec_n" value="${existing && existing.n ? existing.n : 30}">`;
  } else if (type === 'weekly') {
    const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    area.innerHTML = `
      <div class="field-row">
        <div><label class="field-label">Day</label><select id="rec_weekday">${days.map((d,i) => `<option value="${i}" ${existing && existing.weekday===i?'selected':''}>${d}</option>`).join('')}</select></div>
        <div><label class="field-label">Interval</label><select id="rec_interval">
          <option value="1" ${existing && existing.interval===1?'selected':''}>Every week</option>
          <option value="2" ${existing && existing.interval===2?'selected':''}>Every 2 weeks</option>
          <option value="3" ${existing && existing.interval===3?'selected':''}>Every 3 weeks</option>
          <option value="4" ${existing && existing.interval===4?'selected':''}>Every 4 weeks</option>
        </select></div>
      </div>`;
  } else if (type === 'monthly') {
    area.innerHTML = `<label class="field-label">Day of month</label><input type="number" min="1" max="31" id="rec_day" value="${existing && existing.day ? existing.day : 1}">`;
  }
}
async function saveRecurring() {
  const categoryId = document.getElementById('rec_category').value;
  const storeId = document.getElementById('rec_store').value;
  const amount = parseFloat(document.getElementById('rec_amount').value);
  if (!categoryId || !amount) { alert('Category and amount are required.'); return; }
  const categories = await DB.getAll('categories');
  const payees = await DB.getAll('payees');
  const cat = categories.find((c) => c.id === categoryId) || {};
  const payee = payees.find((p) => p.id === storeId);

  const rule = window.__recurringEditId ? await DB.get('recurring', window.__recurringEditId) : { id: uid(), lastGeneratedDate: null };
  rule.categoryId = categoryId;
  rule.categoryName = cat.name || '';
  rule.storeId = storeId || null;
  rule.storeName = payee ? payee.name : '';
  rule.amount = amount;
  rule.description = document.getElementById('rec_description').value.trim();
  rule.type = cat.type || 'expense';

  // Car / project / split, same fields a hand-added entry carries. Cleared when the
  // category no longer asks for them, so switching category never leaves a stale tag.
  const cars = window.__recCars || [];
  const carEl = document.getElementById('rec_car');
  const projectEl = document.getElementById('rec_project');
  rule.carId = null; rule.carName = ''; rule.projectId = null; rule.projectName = ''; rule.carSplit = null; rule.debtId = null; rule.debtName = '';
  const debtEl = document.getElementById('rec_debt');
  if (cat.conditionalField === 'debt' && debtEl && debtEl.value) {
    rule.debtId = debtEl.value;
    rule.debtName = ((window.__recDebts || []).find((d) => d.id === debtEl.value) || {}).name || (window.__recExisting && window.__recExisting.debtName) || '';
  }
  if (cat.conditionalField === 'car' && carEl && carEl.value) {
    rule.carId = carEl.value;
    rule.carName = (cars.find((c) => c.id === carEl.value) || {}).name || (window.__recExisting && window.__recExisting.carName) || '';
  } else if (cat.conditionalField === 'project' && projectEl && projectEl.value) {
    rule.projectId = projectEl.value;
    rule.projectName = ((window.__recProjects || []).find((p) => p.id === projectEl.value) || {}).name || (window.__recExisting && window.__recExisting.projectName) || '';
  } else if (cat.conditionalField === 'carSplit') {
    const checked = recCarSplitDraft.filter((c) => c.checked);
    if (!checked.length) { alert('Pick at least one car this covers.'); return; }
    const splitTotal = checked.reduce((s, c) => s + c.amount, 0);
    if (Math.abs(splitTotal - amount) > 0.01 && !confirm(`The car amounts add up to ${fmtMoney(splitTotal)}, not ${fmtMoney(amount)}. Save anyway? Each bill will scale them to match the amount.`)) return;
    rule.carSplit = checked.map((c) => ({ carId: c.carId, amount: c.amount }));
    rule.carName = checked.map((c) => c.name).join(' & '); // same format as a hand-added split entry
  }
  rule.repeatType = window.__recurringRepeatType;
  rule.startDate = document.getElementById('rec_start').value || todayStr();
  if (rule.repeatType === 'everyNDays') rule.n = parseInt(document.getElementById('rec_n').value) || 30;
  if (rule.repeatType === 'weekly') { rule.weekday = parseInt(document.getElementById('rec_weekday').value); rule.interval = parseInt(document.getElementById('rec_interval').value) || 1; }
  if (rule.repeatType === 'monthly') rule.day = parseInt(document.getElementById('rec_day').value) || 1;
  rule.synced = false;

  await DB.put('recurring', rule);
  Sync.pushEntry('Recurring', rule).then(() => DB.put('recurring', rule));
  closeModal();
  window.__recurringEditId = null; window.__recExisting = null; recCarSplitDraft = [];
  await processRecurringEntries(); // catch up immediately if the start date is already due
  renderRecurringManager();
}
async function deleteRecurring(id) {
  if (!confirm('Delete this recurring entry? Past generated entries stay in your history — this only stops future ones.')) return;
  const rule = await DB.get('recurring', id);
  rule.deleted = true;
  rule.active = false;
  rule.synced = false;
  await DB.put('recurring', rule);
  Sync.pushEntry('Recurring', rule).then(() => DB.put('recurring', rule));
  closeModal();
  renderRecurringManager();
}
