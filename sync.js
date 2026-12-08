// ---------- Sync engine ----------
// SYNC_JOBS is the single source of truth for what syncs where. `strip` fields never
// get pushed (they're local-only, e.g. base64 photos — too big for Sheet cells). The same
// list is used in reverse on pull: if a pulled record would otherwise wipe out a local-only
// field (like a photo that was never synced), the local value is kept instead.
const SYNC_JOBS = [
  { store: 'entries', sheet: 'Finance', strip: [] },
  { store: 'categories', sheet: 'Categories', strip: [] },
  { store: 'payees', sheet: 'Stores', strip: ['logo'] },
  { store: 'jazzIssues', sheet: 'Jazz', strip: ['photos'] },
  { store: 'weightEntries', sheet: 'Weight', strip: [] },
  { store: 'vehicles', sheet: 'Vehicles', strip: ['photos', 'ownershipDoc'] },
  { store: 'garageCosts', sheet: 'GarageCosts', strip: ['photos'] },
  { store: 'cars', sheet: 'Cars', strip: [] },
  { store: 'projects', sheet: 'Projects', strip: [] },
  { store: 'expenseTypes', sheet: 'ExpenseTypes', strip: [] },
  { store: 'repairTypes', sheet: 'RepairTypes', strip: [] },
  { store: 'issueTypes', sheet: 'IssueTypes', strip: [] },
  { store: 'vetClinics', sheet: 'VetClinics', strip: [] },
  { store: 'garagePlaces', sheet: 'Places', strip: [] },
  { store: 'recurring', sheet: 'Recurring', strip: [] },
  { store: 'passwords', sheet: 'Passwords', strip: [] },
  { store: 'docFolders', sheet: 'DocFolders', strip: [] },
  { store: 'builds', sheet: 'Builds', strip: ['photos'] },
  { store: 'subBuilds', sheet: 'SubBuilds', strip: ['photos'] },
  { store: 'buildExpenses', sheet: 'BuildExpenses', strip: ['photos'] },
  { store: 'buildCategories', sheet: 'BuildCategories', strip: [] },
  { store: 'noahIssues', sheet: 'Noah', strip: ['photos'] },
  { store: 'noahGrowth', sheet: 'NoahGrowth', strip: [] },
  { store: 'noahMilestones', sheet: 'NoahMilestones', strip: ['photos'] },
  { store: 'noahIssueTypes', sheet: 'NoahIssueTypes', strip: [] },
  { store: 'noahClinics', sheet: 'NoahClinics', strip: [] },
  { store: 'noahVisits', sheet: 'NoahVisits', strip: ['photos'] },
  { store: 'noahVisitTypes', sheet: 'NoahVisitTypes', strip: [] },
  { store: 'debts', sheet: 'Debts', strip: [] },
  { store: 'debtActivity', sheet: 'DebtActivity', strip: [] },
  { store: 'bills', sheet: 'Bills', strip: [] }
];

const Sync = {
  status: 'offline', // 'synced' | 'syncing' | 'offline' | 'pending' | 'error'
  listeners: [],
  _syncInProgress: false,
  _pullInProgress: false,
  pendingCount: 0,

  onStatusChange(fn) {
    this.listeners.push(fn);
  },
  setStatus(s) {
    this.status = s;
    this.listeners.forEach((fn) => fn(s));
  },
  // Re-draws the pill without changing the status itself (progress ticks, results).
  _emit() {
    this.listeners.forEach((fn) => fn(this.status));
  },

  // ---------- Sync progress (what the header pill shows while a sync runs) ----------
  // A "run" is one visible sync cycle: pull, apply, catch up recurring, push. Only one
  // runs at a time; whoever starts it ends it. Background polls start a hidden run that
  // only shows itself if it takes longer than 1.5s, so quick 10-second polls stay on
  // "Synced" instead of flickering the header every time.
  _run: null,
  progress: null, // { stage: 'network' | 'updating' | 'recurring' | 'sending', ... }
  result: null,   // { label } shown for a few seconds after a run that brought something in
  _resultTimer: null,
  lastPullFailed: false,
  showPullError: false,
  _failStreak: 0,
  PULL_TIMES_KEY: 'hb_pullTimes',
  LAST_PULL_KEY: 'hb_lastPullAt',

  // Pull timings and the last-pull time are per device, so they live in localStorage
  // (never synced). Storage can throw in private modes — every read/write is guarded.
  _readLS(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  _writeLS(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* not fatal */ } },

  // Median of this device's last 5 pull times — the "~6s" the bar fills over.
  pullEstimateMs() {
    let times = [];
    try { times = JSON.parse(this._readLS(this.PULL_TIMES_KEY) || '[]'); } catch (e) { times = []; }
    if (!Array.isArray(times) || !times.length) return 6000;
    const sorted = [...times].sort((a, b) => a - b);
    return Math.max(1500, sorted[Math.floor(sorted.length / 2)]);
  },
  recordPullTime(ms) {
    let times = [];
    try { times = JSON.parse(this._readLS(this.PULL_TIMES_KEY) || '[]'); } catch (e) { times = []; }
    if (!Array.isArray(times)) times = [];
    times.push(Math.round(ms));
    this._writeLS(this.PULL_TIMES_KEY, JSON.stringify(times.slice(-5)));
  },
  lastPullAt() {
    const v = Number(this._readLS(this.LAST_PULL_KEY));
    return v > 0 ? v : null;
  },

  // Returns true if this call started the run (and so must end it).
  beginRun({ visible = false } = {}) {
    if (this._run) { if (visible) this._showRun(); return false; }
    const last = this.lastPullAt();
    this._run = {
      visible: false,
      startedAt: Date.now(),
      staleSince: last && Date.now() - last > 60 * 60 * 1000 ? last : null, // only worth saying if it's been over an hour
      newCount: 0,
      changedCount: 0,
      failed: false,
      tick: null,
      showTimer: null
    };
    this.progress = { stage: 'network', t0: null, est: this.pullEstimateMs() };
    if (visible) this._showRun();
    else this._run.showTimer = setTimeout(() => this._showRun(), 1500);
    return true;
  },
  _showRun() {
    const run = this._run;
    if (!run || run.visible) return;
    clearTimeout(run.showTimer);
    run.visible = true;
    // A visible run replaces any lingering "· 3 new" from the last one.
    clearTimeout(this._resultTimer);
    this.result = null;
    this._emit();
  },
  setProgress(p) {
    if (!this._run) return;
    this.progress = { ...(this.progress || {}), ...p };
    if (this._run.visible) this._emit();
  },
  isRunVisible() {
    return !!(this._run && this._run.visible && this.progress);
  },
  async endRun() {
    const run = this._run;
    if (!run) return;
    clearTimeout(run.showTimer);
    clearInterval(run.tick);
    this._run = null;
    this.progress = null;
    await this.refreshStatus();
    const total = run.newCount + run.changedCount;
    if (run.visible && !run.failed && total > 0) {
      this.result = { label: run.newCount > 0 ? `${run.newCount} new` : `${total} updated` };
      this._emit();
      clearTimeout(this._resultTimer);
      this._resultTimer = setTimeout(() => { this.result = null; this._emit(); }, 4000);
    } else {
      this._emit();
    }
  },

  // Bootstrap fallback: if this device's local copy of the Sheet URL was ever wiped
  // (browsers — especially iOS Safari — can silently clear PWA storage under storage
  // pressure or after inactivity), fall back to the known-good deployed URL rather than
  // silently going "not connected." A device recovering this way also auto-heals the
  // "imported data only shows on one device" symptom, since that's really the same
  // root cause: no URL means no pulling, means it just looks empty.
  DEFAULT_SHEET_URL: 'https://script.google.com/macros/s/AKfycbxIPtOx0K2XiZnk1Rb99mgpMKJkgPx2vYyXELYlqgeEonYuDnKSVUS1WuksL2y9So32SQ/exec',

  async getUrl() {
    const meta = await DB.get('settings', 'meta');
    if (meta && meta.sheetUrl) return meta.sheetUrl;
    // Local copy is missing — self-heal by saving the default back to this device
    // so future reads (and the Settings page) reflect a connected state again.
    const m = meta || { id: 'meta' };
    m.sheetUrl = this.DEFAULT_SHEET_URL;
    await DB.put('settings', m);
    return this.DEFAULT_SHEET_URL;
  },

  async pushEntry(sheetName, entry) {
    const url = await this.getUrl();
    if (!url || !navigator.onLine) {
      this.setStatus('pending');
      return false;
    }
    const token = await Auth.ensureToken();
    if (!token) { this.setStatus('pending'); return false; }
    this.setStatus('syncing');
    // Write stamp (see the read-after-write guard below). It travels inside Raw JSON and
    // comes back on pull, so a pull can tell "the Sheet has my write now" apart from
    // "the Sheet is still showing the version this write replaced".
    const prevMt = entry._mt;
    entry._mt = this.newStamp();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ sheet: sheetName, entry, token })
      });
      // Apps Script's ContentService always answers with HTTP 200, even when it
      // rejected the write (bad/expired token, not on the allowlist, etc) — so
      // res.ok alone can't tell success from failure. The real signal is the
      // {ok:true}/{ok:false} JSON body doPost() sends back. Without checking this,
      // a silently-rejected write still got marked synced:true here, and the next
      // background pull would then see the record genuinely missing from the Sheet
      // and delete it locally too — a real bug that made freshly-created records
      // (e.g. a brand-new Documents folder) intermittently vanish.
      let data;
      try { data = await res.json(); } catch (e) { data = null; }
      if (!res.ok || !data || data.ok === false) {
        this.setStatus('pending');
        return false;
      }
      entry.synced = true;
      this.noteWrite(sheetName, entry.id, entry._mt, prevMt);
      this.setStatus('synced');
      return true;
    } catch (err) {
      this.setStatus('pending');
      return false;
    }
  },

  // ---------- read-after-write guard ----------
  // Apps Script answers {ok:true} once a write is accepted, but a GET from a separate
  // execution a few seconds later can still read the Sheet as it was BEFORE that write.
  // The old rule ("only protect local records still marked synced:false") couldn't see
  // this: by the time that stale pull lands the record is already synced:true, so the
  // older version overwrote it — e.g. a new update on one of Noah's colds vanished,
  // then reappeared once the Sheet caught up. Every successful push is now remembered
  // here with its write stamp AND the stamp of the version it replaced. For
  // RECENT_WRITE_MS afterwards, a pulled copy still carrying one of those replaced
  // stamps is stale and skipped, and the record is never counted as "missing". As soon
  // as the Sheet returns our own stamp, or anything else (an edit from the other
  // phone), normal pull rules resume. Matching exact stamps rather than comparing
  // times means the two phones' clocks never have to agree. Kept in memory and
  // short-lived on purpose: worst case after a reload is the old brief flicker, never
  // lost data.
  RECENT_WRITE_MS: 3 * 60 * 1000,
  _recentWrites: {},
  _lastStamp: 0,

  newStamp() {
    // Strictly increasing on this device, so two saves in the same millisecond differ.
    this._lastStamp = Math.max(Date.now(), this._lastStamp + 1);
    return this._lastStamp;
  },

  noteWrite(sheetName, id, mine, prev) {
    if (!id || !mine) return;
    if (!this._recentWrites[sheetName]) this._recentWrites[sheetName] = {};
    const rec = this._recentWrites[sheetName][id] || { replaced: new Set() };
    if (rec.latest) rec.replaced.add(rec.latest); // an earlier save of ours is now outdated too
    rec.replaced.add(prev || 0);                  // 0 = a copy from before stamps existed
    rec.latest = mine;
    rec.at = Date.now();
    this._recentWrites[sheetName][id] = rec;
  },

  hasRecentWrite(sheetName, id) {
    const map = this._recentWrites[sheetName];
    const rec = map && map[id];
    if (!rec) return false;
    if (Date.now() - rec.at > this.RECENT_WRITE_MS) { delete map[id]; return false; }
    return true;
  },

  isStaleAfterOwnWrite(sheetName, remote) {
    if (!this.hasRecentWrite(sheetName, remote.id)) return false;
    const rec = this._recentWrites[sheetName][remote.id];
    const stamp = remote._mt || 0;
    if (stamp !== rec.latest && rec.replaced.has(stamp)) return true; // a version we already replaced
    delete this._recentWrites[sheetName][remote.id]; // our write, or someone else's newer one
    return false;
  },

  // Pulls the current state of every sheet down and merges it into local storage.
  // Two safety rules: (1) never overwrite a local record that has unpushed changes
  // of its own (synced: false) — that would silently discard something you just did;
  // (2) never let a pulled record wipe out a local-only field (photos, logos) that
  // was deliberately never sent to the Sheet in the first place.
  async pullAll() {
    if (this._pullInProgress) return false;
    const url = await this.getUrl();
    if (!url || !navigator.onLine) return false;
    const token = await Auth.ensureToken();
    if (!token) return false;
    this._pullInProgress = true;
    // Joins the run a caller already started (launch, manual refresh, fullSync), or
    // starts a hidden one of its own that it then has to end.
    const ownsRun = this.beginRun();
    const run = this._run;
    let anyChanged = false;
    let pullOk = false;
    try {
      // Network phase: one request, no progress events from Google — the pill works
      // out "Contacting / Downloading ~Ns / Taking longer" from elapsed time against
      // this device's usual pull time, so it just needs re-drawing a few times a second.
      const t0 = Date.now();
      this.setProgress({ stage: 'network', t0, est: this.pullEstimateMs() });
      run.tick = setInterval(() => { if (this._run === run && run.visible) this._emit(); }, 250);
      const res = await fetch(url + '?token=' + encodeURIComponent(token), { method: 'GET' });
      const data = await res.json();
      clearInterval(run.tick);
      if (data.error) {
        // Apps Script rejected the request (bad/expired token, not on the allowlist,
        // etc). Previously this silently looked identical to "zero data everywhere" —
        // now it's surfaced explicitly instead of hiding the real reason.
        this.lastPullError = data.error;
        console.warn('Pull sync denied:', data.error);
        this.notePullFailure(run);
        this._pullInProgress = false;
        await this.refreshStatus();
        if (ownsRun) await this.endRun();
        return false;
      }
      this.recordPullTime(Date.now() - t0);
      this.lastPullError = null;
      let jobIndex = 0;
      for (const job of SYNC_JOBS) {
        jobIndex++;
        this.setProgress({ stage: 'updating', done: jobIndex, total: SYNC_JOBS.length });
        const rows = data[job.sheet] || [];
        // One bulk read of everything already local for this store, instead of a
        // separate read per incoming row — this is the main thing that makes a big
        // first sync fast instead of taking minutes.
        const localById = await DB.getAllAsMap(job.store);
        const remoteIds = new Set();
        const toWrite = [];
        let newHere = 0, changedHere = 0;
        for (const rawJson of rows) {
          let remote;
          try { remote = JSON.parse(rawJson); } catch (e) { continue; }
          if (!remote || !remote.id) continue;
          remoteIds.add(remote.id);
          const local = localById.get(remote.id);
          if (local && local.synced === false) continue; // local has a pending change — don't clobber it
          if (local && this.isStaleAfterOwnWrite(job.sheet, remote)) continue; // Sheet hasn't caught up with our own write yet — keep local
          job.strip.forEach((f) => { if (local && local[f] !== undefined) remote[f] = local[f]; });
          remote.synced = true;
          // Skip the write entirely if nothing actually changed — avoids pointless
          // IndexedDB churn every 10 seconds, and lets callers know whether a screen
          // refresh is actually worth doing (vs re-rendering the same data repeatedly).
          if (local && JSON.stringify(local) === JSON.stringify(remote)) continue;
          toWrite.push(remote);
          if (local) changedHere++; else newHere++;
        }
        if (toWrite.length) {
          try {
            await DB.putMany(job.store, toWrite);
            anyChanged = true;
            run.newCount += newHere; // for the "Synced · 3 new" result
            run.changedCount += changedHere;
          } catch (e) { /* store may not exist locally yet, skip */ }
        }
        // The Sheet now removes a row entirely when something's deleted, instead of
        // leaving a "deleted: true" tombstone behind — clean, but it means a device
        // that wasn't around at the exact moment of deletion never sees a direct
        // signal for it. This closes that gap: anything present locally with no
        // pending changes of its own, but missing from the Sheet's current full set
        // for this store, really has been deleted elsewhere — remove it here too.
        //
        // BUT: a single missing-from-this-pull isn't proof of a real deletion. Right
        // after a save, there's a real (if usually brief) window where Google Sheets'
        // own read path hasn't caught up with a very recent write from a separate
        // Apps Script execution yet — worse for anything that also does a Drive
        // upload first (e.g. a new Documents folder), since that stretches out the
        // round-trip. A single unlucky poll landing in that window used to delete the
        // record locally immediately, with no way to recover since the very next pull
        // never gets a chance to prove it was wrong. Requiring 2 consecutive misses
        // before deleting fixes that: a real deletion elsewhere will still show
        // missing on every following pull (caught within ~20s either way), but a
        // one-off consistency lag now self-corrects on the very next pull instead of
        // silently erasing something that's still genuinely there.
        if (rows.length > 0) { // an empty response usually means "couldn't reach this sheet" — don't wipe local data on that basis
          if (!this._missingStreak) this._missingStreak = {};
          if (!this._missingStreak[job.store]) this._missingStreak[job.store] = {};
          const streak = this._missingStreak[job.store];
          const toRemoveLocally = [];
          for (const [id, local] of localById) {
            if (local.synced !== false && !remoteIds.has(id) && (local.deleted || !this.hasRecentWrite(job.sheet, id))) {
              streak[id] = (streak[id] || 0) + 1;
              if (streak[id] >= 2) toRemoveLocally.push(id);
            } else {
              delete streak[id]; // seen it (or it has pending local changes) — clear any prior strike
            }
          }
          if (toRemoveLocally.length) {
            try {
              for (const id of toRemoveLocally) { await DB.delete(job.store, id); delete streak[id]; }
              anyChanged = true;
              run.changedCount += toRemoveLocally.length;
            } catch (e) { /* store may not exist locally yet, skip */ }
          }
        }
      }
      // Special case: the "already imported" flag lives in local settings, not a normal
      // per-record store, so it needs its own small merge — only ever moves false -> true,
      // never the reverse, so this can't accidentally re-lock a device that unlocked itself.
      const metaRows = data['Meta'] || [];
      for (const rawJson of metaRows) {
        try {
          const remoteFlag = JSON.parse(rawJson);
          if (remoteFlag.key === 'importCompleted' && remoteFlag.value === true) {
            const localMeta = (await DB.get('settings', 'meta')) || { id: 'meta' };
            let changed = false;
            if (!localMeta.importCompleted) { localMeta.importCompleted = true; changed = true; }
            if (remoteFlag.importedAt && !localMeta.importedAt) { localMeta.importedAt = remoteFlag.importedAt; changed = true; }
            if (changed) await DB.put('settings', localMeta);
          }
          if (remoteFlag.key === 'groceryWeeklyBudget') {
            const localMeta = (await DB.get('settings', 'meta')) || { id: 'meta' };
            if (localMeta.groceryWeeklyBudget !== remoteFlag.value) {
              localMeta.groceryWeeklyBudget = remoteFlag.value;
              await DB.put('settings', localMeta);
              anyChanged = true;
            }
          }
        } catch (e) { /* ignore malformed row */ }
      }
      pullOk = true;
    } catch (err) {
      console.warn('Pull sync failed:', err.message);
      this.notePullFailure(run);
    } finally {
      clearInterval(run.tick);
      this._pullInProgress = false;
    }
    if (pullOk) {
      this.lastPullFailed = false;
      this.showPullError = false;
      this._failStreak = 0;
      this._writeLS(this.LAST_PULL_KEY, String(Date.now()));
    }
    this.hasPulledOnce = true;
    await this.refreshStatus();
    if (ownsRun) await this.endRun();
    return anyChanged;
  },

  // A failed pull only turns the pill red when you were watching (launch, manual
  // refresh, a slow pull) or it has failed twice in a row — a single blip on a quiet
  // 10-second background poll fixes itself on the next one without alarming anyone.
  notePullFailure(run) {
    this.lastPullFailed = true;
    this._failStreak++;
    if (run) run.failed = true;
    if ((run && run.visible) || this._failStreak >= 2) this.showPullError = true;
  },

  // Read-only — fetches current row counts per sheet without touching any local data.
  // Used as a safety check before anything destructive (like clearing the Sheet), so a
  // device with incomplete local data can't silently wipe out real data it never had.
  async getRemoteCounts() {
    const url = await this.getUrl();
    if (!url) return null;
    const token = await Auth.ensureToken();
    if (!token) return null;
    try {
      const res = await fetch(url + '?token=' + encodeURIComponent(token), { method: 'GET' });
      const data = await res.json();
      if (data.error) return null;
      const counts = {};
      for (const job of SYNC_JOBS) counts[job.sheet] = (data[job.sheet] || []).length;
      return counts;
    } catch (err) {
      return null;
    }
  },

  async clearRemoteSheet() {
    const url = await this.getUrl();
    if (!url) return { ok: false, error: 'Not connected to a Sheet' };
    const token = await Auth.ensureToken();
    if (!token) return { ok: false, error: 'Not signed in' };
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ action: 'clearAllData', token })
      });
      return await res.json();
    } catch (err) {
      return { ok: false, error: err.message };
    }
  },

  async forceFullResync() {
    // Resets every record's sync flag so a subsequent retryAllPending() re-pushes everything
    // from scratch. Use this after manually clearing the Sheet, so the Sheet ends up with
    // exactly one clean copy of each record instead of relying on deduping a messy history.
    for (const job of SYNC_JOBS) {
      try {
        const items = await DB.getAll(job.store);
        if (!items.length) continue;
        items.forEach((item) => { item.synced = false; });
        await DB.putMany(job.store, items);
      } catch (err) {
        console.warn(`Force resync: skipped store "${job.store}":`, err.message);
      }
    }
    this.retryAllPending();
  },

  // Sends many records in ONE request instead of one request per record — this is what
  // makes a big backlog (a fresh import, or catching up after being offline) take minutes
  // instead of hours. Used by retryAllPending; individual entry saves still use the
  // single-record pushEntry above for instant per-action feedback.
  async pushBatch(sheetName, entries) {
    const url = await this.getUrl();
    if (!url || !navigator.onLine) return false;
    const token = await Auth.ensureToken();
    if (!token) return false;
    this.setStatus('syncing');
    const prevMts = entries.map((e) => e._mt);
    entries.forEach((e) => { e._mt = this.newStamp(); }); // write stamps, same as pushEntry
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ sheet: sheetName, entries, token })
      });
      // Same fix as pushEntry above — Apps Script returns HTTP 200 even on a
      // rejected write, so the JSON {ok:...} body is the only real success signal.
      let data;
      try { data = await res.json(); } catch (e) { data = null; }
      if (!res.ok || !data || data.ok === false) {
        this.setStatus('pending');
        return false;
      }
      entries.forEach((e, i) => this.noteWrite(sheetName, e.id, e._mt, prevMts[i]));
      this.setStatus('synced');
      return true;
    } catch (err) {
      this.setStatus('pending');
      return false;
    }
  },

  async retryAllPending() {
    if (this._syncInProgress) return; // a sync is already running the queue — don't start a second overlapping pass
    this._syncInProgress = true;
    const BATCH_SIZE = 200; // keeps each Apps Script call well within its own execution limits
    try {
      // Count first, so a visible run can say "Sending 2…" before the pushes start.
      const pendingByStore = {};
      let pendingTotal = 0;
      for (const job of SYNC_JOBS) {
        try {
          const items = await DB.getAll(job.store);
          pendingByStore[job.store] = items.filter((i) => !i.synced);
          pendingTotal += pendingByStore[job.store].length;
        } catch (err) { /* store not present locally yet — handled below */ }
      }
      if (pendingTotal > 0 && navigator.onLine) this.setProgress({ stage: 'sending', count: pendingTotal });
      for (const job of SYNC_JOBS) {
        try {
          const pending = pendingByStore[job.store];
          if (!pending) throw new Error('store missing');
          if (!pending.length) continue;
          for (let i = 0; i < pending.length; i += BATCH_SIZE) {
            const chunk = pending.slice(i, i + BATCH_SIZE);
            const payloads = chunk.map((item) => {
              const payload = { ...item };
              job.strip.forEach((k) => delete payload[k]);
              return payload;
            });
            const ok = await this.pushBatch(job.sheet, payloads);
            if (ok) {
              chunk.forEach((item, idx) => { item.synced = true; item._mt = payloads[idx]._mt; });
              await DB.putMany(job.store, chunk);
            }
          }
        } catch (err) {
          console.warn(`Sync skipped store "${job.store}" (not present in local DB yet):`, err.message);
        }
      }
    } finally {
      this._syncInProgress = false;
    }
    await this.refreshStatus();
  },

  // Pull first (catch up on anything from other devices), then push anything pending locally.
  // visible: true for syncs you asked for (manual refresh) — shows progress right away.
  async fullSync({ visible = false } = {}) {
    // A pull is already running (e.g. a slow launch sync when the 10-second poll fires):
    // let it finish rather than pushing alongside it — the next poll pushes anything left.
    if (this._pullInProgress) { if (visible) this._showRun(); return false; }
    const ownsRun = this.beginRun({ visible });
    let changed = false;
    try {
      changed = await this.pullAll();
      await this.retryAllPending();
    } finally {
      if (ownsRun) await this.endRun();
    }
    return changed;
  },

  async refreshStatus() {
    const url = await this.getUrl();
    if (!url) { this.setStatus('offline'); return; }
    // "Synced" should mean "my local data genuinely reflects the Sheet" — not just
    // "nothing of mine is waiting to be pushed," which is trivially true on a device
    // that hasn't pulled anything down yet (a fresh browser, cleared storage, etc).
    // Without this check, a device with zero local data would show a false "Synced"
    // the instant it loads, before it's actually gotten anything from the Sheet.
    if (!this.hasPulledOnce) { this.setStatus('syncing'); return; }
    let pendingCount = 0;
    for (const job of SYNC_JOBS) {
      try {
        const items = await DB.getAll(job.store);
        pendingCount += items.filter((i) => !i.synced).length;
      } catch (err) {
        console.warn(`Sync status check skipped store "${job.store}" (not present in local DB yet):`, err.message);
      }
    }
    this.pendingCount = pendingCount;
    if (!navigator.onLine) this.setStatus('pending');
    else if (this.lastPullFailed && this.showPullError) this.setStatus('error');
    else if (pendingCount > 0) this.setStatus('pending');
    else this.setStatus('synced');
  },

  // Uploads a photo (base64 data URL) to your Drive via Apps Script, under
  // "Homebase Photos/<folder>". Returns the embeddable thumbnail URL on success,
  // or null on failure (offline, no Sheet URL set, etc) — callers should fall back
  // to the local-only copy in that case, nothing is lost either way.
  async uploadPhoto(dataUrl, folder, fileName, rootFolder) {
    const url = await this.getUrl();
    if (!url) return { ok: false, error: 'Not connected to a Sheet' };
    if (!navigator.onLine) return { ok: false, error: 'Device is offline' };
    const token = await Auth.ensureToken();
    if (!token) return { ok: false, error: 'Not signed in' };
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ action: 'uploadPhoto', dataUrl, folder, fileName, rootFolder, token })
      });
      if (!res.ok) return { ok: false, error: `Server responded ${res.status}` };
      const data = await res.json();
      if (!data.ok) return { ok: false, error: data.error || 'Apps Script rejected the upload' };
      return { ok: true, url: data.url, viewUrl: data.viewUrl, isImage: data.isImage };
    } catch (err) {
      return { ok: false, error: err.message || 'Network request failed' };
    }
  },

  // Screens where re-rendering mid-use would wipe out whatever the person is currently
  // typing — never auto-refresh these, no matter how new the incoming data is.
  // (Builds' expense select mode lives on 'subBuildDetail' and keeps its selection in
  // memory across re-renders, so a background refresh redraws it without losing picks.)
  FORM_VIEWS: ['add', 'addCost', 'addIssue', 'addVehicle', 'addWeight', 'categoryForm', 'projectForm', 'storeForm', 'sellVehicle', 'addBuild', 'addSubBuild', 'addBuildExpense', 'contractorForm', 'addNoahIssue', 'addNoahGrowth', 'addNoahMilestone', 'addJazzUpdate', 'addNoahUpdate', 'addNoahVisit', 'addDebt', 'debtMove', 'debtOffer', 'debtRates', 'billForm', 'billSuggest'],

  startPolling() {
    window.addEventListener('online', () => this.fullSync());
    window.addEventListener('offline', () => this.setStatus('pending'));
    setInterval(() => {
      this.fullSync().then((changed) => {
        if (changed && typeof currentView !== 'undefined' && !this.FORM_VIEWS.includes(currentView) && !(typeof routeBusy !== 'undefined' && routeBusy) && !(document.getElementById('formDialog') && document.getElementById('formDialog').style.display !== 'none') && typeof route === 'function') {
          route(); // something genuinely new arrived and it's safe to redraw — refresh what's on screen
        }
      });
    }, 10000);
  }
};
