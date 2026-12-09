// ============ BILLS ============
// Roughly when in the month each recurring bill comes out, and roughly how much it is.
// Nothing here is typed in by hand unless you want to: each bill is a small matching
// rule over Finance entries (category, store and/or car), and the usual days and the
// expected amount are worked out from the entries that match it.
//
// Local store and the Sheet tab it syncs to:
//   bills -> Bills   one row per bill rule. The Sheet holds only the rules (name,
//                    category, store, car, how often, any fixed day or amount). Every
//                    figure on the Bills screens is computed in the app.
//
// Where bills come from:
//   1. Suggested bills — a scan of Finance history for things that come back on a
//      schedule (monthly, every 2 months, yearly). Ticking one saves a rule.
//   2. "Track as a bill" on any Finance entry — the rule is filled in from that entry.
//   3. Recurring entries (Settings) — an expense that repeats monthly, every ~2 months
//      or yearly shows up here by itself, matched by the entries it generates. These
//      aren't saved as rules; "Don't show as a bill" saves a small record that hides one.
//
// Each Finance entry counts toward at most one bill, and two matching entries in the
// same month are added together (a catch-up charge lands on top of the bill).

let billsMonthKey = null;     // 'YYYY-MM' shown on the month view, null = this month
let billCurrentId = null;     // bill open in the detail view
let billEditId = null;        // bill being edited in the form, null for a new one
let billFormDraft = null;     // the form's working copy, kept across re-renders
let billSuggestDraft = null;  // the Suggested bills checklist

const BILL_FREQS = {
  monthly: { label: 'Monthly', months: 1 },
  every2: { label: 'Every 2 months', months: 2 },
  yearly: { label: 'Yearly', months: 12 }
};
const BILL_SOON_DAYS = 7;          // "In ~4 days" when it's this close
const BILL_ESTIMATE_COUNT = 6;     // the average and usual days use the last 6 bills
const BILL_MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ======================================================================
// Pure logic — no DOM, no IndexedDB. Everything below the "Screens" line uses these.
// ======================================================================

function billMonthOf(dateStr) { return String(dateStr || '').slice(0, 7); }
function billMonthIndex(key) { const [y, m] = key.split('-').map(Number); return y * 12 + (m - 1); }
function billMonthsBetween(a, b) { return billMonthIndex(b) - billMonthIndex(a); }
function billAddMonthsKey(key, n) {
  const i = billMonthIndex(key) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}
function billDaysInMonthKey(key) { const [y, m] = key.split('-').map(Number); return new Date(y, m, 0).getDate(); }
function billOrdinal(n) {
  const s = (n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return n + s;
}
// "TELUS CELLPHONES" -> "Telus Cellphones"; names already in mixed case stay as typed.
function billNiceName(s) {
  const t = String(s || '').trim();
  if (!t || t !== t.toUpperCase()) return t;
  const small = new Set(['of', 'and', 'the', 'de', 'du', 'la', 'for']);
  // Short words with no vowels are initials (TD, RBC, BMW) and stay in capitals.
  return t.toLowerCase().replace(/(^|[\s\-\/(&+])([a-z][a-z']*)/g, (m, p, w) =>
    p + (w.length <= 4 && !/[aeiouy]/.test(w) ? w.toUpperCase() : (p && small.has(w) ? w : w[0].toUpperCase() + w.slice(1))));
}

// The car tag an entry carries, as one comparable string: a single car's id, or a
// split's ids sorted and joined (so "Ridgeline + Sonata" is one tag, not two).
function billEntryCarKey(e) {
  if (e && Array.isArray(e.carSplit) && e.carSplit.length) return e.carSplit.map((s) => s.carId).filter(Boolean).sort().join(',');
  return (e && e.carId) || '';
}
// What a rule can match on. Category, store, car and description each pin a bill to
// its own entries; an amount range only narrows one of those down (an amount range on
// its own would catch every expense in that range), so it adds to specificity but
// doesn't count as a criterion by itself.
function billCriteriaCount(b) { return (b.categoryId ? 1 : 0) + (b.storeId ? 1 : 0) + (b.carKey ? 1 : 0) + (b.descContains && String(b.descContains).trim() ? 1 : 0); }
function billHasAmountRange(b) { return b.amountMin != null && b.amountMin !== '' || b.amountMax != null && b.amountMax !== ''; }
function billSpecificity(b) { return billCriteriaCount(b) + (billHasAmountRange(b) ? 1 : 0); }
// carKey '-' means "no car": entries with no car tag at all (house insurance from the
// same company as the car insurance).
function billCarMatches(carKey, e) {
  if (!carKey) return true;
  if (carKey === '-') return billEntryCarKey(e) === '';
  return billEntryCarKey(e) === carKey;
}
function billAmountInRange(b, e) {
  const a = Number(e.amount) || 0;
  if (b.amountMin != null && b.amountMin !== '' && a < Number(b.amountMin)) return false;
  if (b.amountMax != null && b.amountMax !== '' && a > Number(b.amountMax)) return false;
  return true;
}

// Only real spending counts: expenses (a refund is a negative expense, which lowers
// that month's bill). Income and transfers never do.
// A bill from a recurring entry always counts the entries that recurring entry
// creates; if its rule also has criteria (added in Edit), it counts past entries that
// match them too — that's how payments logged by hand before the recurring entry
// existed get pulled in.
function billMatches(bill, e) {
  if (!e || e.deleted || e.type !== 'expense') return false;
  if (bill.recurringId && e.recurringId === bill.recurringId) return true;
  return billRuleMatches(bill, e);
}
function billRuleMatches(bill, e) {
  if (!e || e.deleted || e.type !== 'expense') return false;
  if (!billCriteriaCount(bill)) return false;
  if (bill.categoryId && e.categoryId !== bill.categoryId) return false;
  if (bill.storeId && e.storeId !== bill.storeId) return false;
  if (!billCarMatches(bill.carKey, e)) return false;
  if (!billAmountInRange(bill, e)) return false;
  const want = String(bill.descContains || '').trim().toLowerCase();
  if (want && !String(e.description || '').toLowerCase().includes(want)) return false;
  return true;
}

// Which recurring rules read as bills: expenses that repeat monthly, every ~2 months
// or yearly. Weekly rules (an allowance, a cleaner) are left out.
function billFreqForRecurring(rule) {
  if (!rule || rule.deleted || (rule.type && rule.type !== 'expense')) return null;
  if (rule.repeatType === 'monthly') return 'monthly';
  if (rule.repeatType === 'everyNDays') {
    const n = Number(rule.n) || 0;
    if (n >= 27 && n <= 32) return 'monthly';
    if (n >= 56 && n <= 64) return 'every2';
    if (n >= 358 && n <= 372) return 'yearly';
  }
  return null;
}

// Recurring rules shown as bills. Left out: ones hidden with "Don't show as a bill",
// and ones a saved bill already covers (that bill takes their entries instead).
function billVirtualFromRecurring(rules, explicitBills, ignoreRecs) {
  const hidden = new Set((ignoreRecs || []).map((r) => r.ignoredRecurringId));
  const out = [];
  (rules || []).forEach((rule) => {
    const freq = billFreqForRecurring(rule);
    if (!freq || hidden.has(rule.id)) return;
    if (explicitBills.some((b) => b.recurringId === rule.id)) return; // edited in Bills: the saved record stands in for it
    const pseudo = { type: 'expense', categoryId: rule.categoryId, storeId: rule.storeId, carId: rule.carId, carSplit: rule.carSplit, amount: rule.amount, description: rule.description };
    if (explicitBills.some((b) => !b.recurringId && billRuleMatches(b, pseudo))) return;
    out.push({
      id: 'rec-' + rule.id, virtual: true, recurringId: rule.id,
      name: billNiceName(rule.description || rule.storeName || rule.categoryName || 'Recurring bill'),
      // With a store, it also counts past payments to that store in that category with
      // the same car tag — the ones logged by hand before the recurring entry existed.
      // Without one it only counts what it creates (a category alone is too broad).
      categoryId: rule.storeId ? (rule.categoryId || null) : null,
      storeId: rule.storeId || null,
      carKey: rule.storeId ? (billEntryCarKey(rule) || '-') : '',
      frequency: freq,
      fixedDay: rule.repeatType === 'monthly' && rule.day ? Number(rule.day) : null,
      fixedAmount: Number(rule.amount) || null,
      dueMonth: null
    });
  });
  return out;
}

// Hands each entry to at most one bill. Recurring bills go first (their match is
// exact), then the most specific saved rules (store + car before store alone).
function billAssign(bills, entries) {
  const order = bills.slice().sort((a, b) =>
    ((b.recurringId ? 10 : 0) + billSpecificity(b)) - ((a.recurringId ? 10 : 0) + billSpecificity(a))
    || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const byBill = new Map(bills.map((b) => [b.id, []]));
  const entryToBill = new Map();
  (entries || []).forEach((e) => {
    if (!e || e.deleted || e.type !== 'expense') return;
    const b = order.find((x) => billMatches(x, e));
    if (!b) return;
    byBill.get(b.id).push(e);
    entryToBill.set(e.id, b.id);
  });
  return { byBill, entryToBill };
}

// Month -> { total, entries (oldest first), firstDay }.
function billMonthTotals(entries) {
  const map = new Map();
  entries.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).forEach((e) => {
    const k = billMonthOf(e.date);
    if (!map.has(k)) map.set(k, { key: k, total: 0, entries: [], firstDay: Number(e.date.slice(8, 10)) });
    const m = map.get(k);
    m.total += Number(e.amount) || 0;
    m.entries.push(e);
  });
  map.forEach((m) => { m.total = Math.round(m.total * 100) / 100; });
  return map;
}

// The usual days: the day each of the last few bills came out, with the single
// earliest and latest dropped once there are enough to spare (one late bill
// shouldn't widen "10th–13th" to "10th–24th").
function billDayRange(days) {
  const d = days.filter((x) => x > 0).sort((a, b) => a - b);
  if (!d.length) return null;
  const core = d.length >= 5 ? d.slice(1, -1) : d;
  const mid = d[Math.floor((d.length - 1) / 2)];
  return { lo: core[0], hi: core[core.length - 1], median: mid };
}

// Everything the screens show about one bill, from its matched entries.
function billStats(bill, entries) {
  const months = billMonthTotals(entries || []);
  const keys = Array.from(months.keys()).sort();
  const recentKeys = keys.slice(-BILL_ESTIMATE_COUNT);
  const recent = recentKeys.map((k) => months.get(k));
  const totals = recent.map((m) => m.total);
  const avg = totals.length ? totals.reduce((s, x) => s + x, 0) / totals.length : null;
  const range = billDayRange(recent.map((m) => m.firstDay));
  const expected = bill.fixedAmount != null && bill.fixedAmount !== '' ? Number(bill.fixedAmount) : (avg != null ? Math.round(avg * 100) / 100 : null);
  const typicalDay = bill.fixedDay ? Number(bill.fixedDay) : (range ? range.median : null);
  return {
    months, keys, recent,
    avg, expected,
    low: totals.length ? Math.min(...totals) : null,
    high: totals.length ? Math.max(...totals) : null,
    dayLo: bill.fixedDay ? Number(bill.fixedDay) : (range ? range.lo : null),
    dayHi: bill.fixedDay ? Number(bill.fixedDay) : (range ? range.hi : null),
    typicalDay,
    lastKey: keys.length ? keys[keys.length - 1] : null,
    entryCount: (entries || []).length
  };
}

// "the 15th", "10th–13th", or '' when nothing is known yet.
function billDayText(stats, withThe) {
  if (!stats || !stats.dayLo) return '';
  if (stats.dayLo === stats.dayHi) return (withThe ? 'the ' : '') + billOrdinal(stats.dayLo);
  return billOrdinal(stats.dayLo) + '–' + billOrdinal(stats.dayHi);
}

// Is this bill expected in month `key`? Monthly bills always are. Every-2-months and
// yearly bills follow the month set on the bill, else the last month one was paid.
function billIsDueIn(bill, stats, key) {
  const step = (BILL_FREQS[bill.frequency] || BILL_FREQS.monthly).months;
  if (step === 1) return true;
  let anchor = null;
  if (bill.dueMonth) anchor = key.slice(0, 4) + '-' + String(bill.dueMonth).padStart(2, '0');
  else if (stats && stats.lastKey) anchor = stats.lastKey;
  if (!anchor) return step === 2; // every 2 months with no history: assume it could be now
  const diff = billMonthsBetween(anchor, key);
  return ((diff % step) + step) % step === 0;
}

// Where one bill stands in month `key`, seen from `today` ('YYYY-MM-DD').
//   paid    — matching entries in that month (added together)
//   off     — not expected that month (every 2 months / yearly)
//   missing — a past month it was expected in, with nothing logged
//   late    — this month, its usual day has passed, nothing logged yet
//   soon    — this month, due within a week
//   coming  — later this month, or a future month
function billStatusIn(bill, stats, key, today) {
  const paid = stats.months.get(key);
  if (paid) return { state: 'paid', amount: paid.total, day: paid.firstDay, entries: paid.entries };
  if (!billIsDueIn(bill, stats, key)) return { state: 'off', amount: stats.expected, day: stats.typicalDay };
  const cur = billMonthOf(today);
  const day = stats.typicalDay ? Math.min(stats.typicalDay, billDaysInMonthKey(key)) : null;
  if (key < cur) return { state: 'missing', amount: stats.expected, day };
  if (key > cur || !day) return { state: 'coming', amount: stats.expected, day };
  const until = day - Number(today.slice(8, 10));
  if (until < 0) return { state: 'late', amount: stats.expected, day, until };
  if (until <= BILL_SOON_DAYS) return { state: 'soon', amount: stats.expected, day, until };
  return { state: 'coming', amount: stats.expected, day, until };
}

// A yearly (or every-2-months) bill's next expected month on or after `fromKey`.
function billNextDueKey(bill, stats, fromKey) {
  for (let i = 0; i < 24; i++) {
    const k = billAddMonthsKey(fromKey, i);
    if (stats.months.get(k)) continue;
    if (billIsDueIn(bill, stats, k)) return k;
  }
  return null;
}

// ---------- Suggested bills ----------
// Groups expenses by store (or by category when there's no store), split by car tag,
// and looks at which months each group shows up in over the last two years.

function billMedian(a) { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; }

function billClassifyGroup(monthsMap, todayKey) {
  const keys = Array.from(monthsMap.keys()).sort();
  const n = keys.length;
  if (n < 2) return null;
  const gaps = [];
  for (let i = 1; i < n; i++) gaps.push(billMonthsBetween(keys[i - 1], keys[i]));
  const months = keys.map((k) => monthsMap.get(k));
  const perMonth = months.reduce((s, m) => s + m.entries.length, 0) / n;
  const sinceLast = billMonthsBetween(keys[n - 1], todayKey);
  const share = (g) => gaps.filter((x) => x === g).length / gaps.length;
  const days = months.slice(-BILL_ESTIMATE_COUNT).map((m) => m.firstDay).sort((a, b) => a - b);
  const core = days.length >= 5 ? days.slice(1, -1) : days;
  const daySpread = core[core.length - 1] - core[0];
  const totals = months.slice(-BILL_ESTIMATE_COUNT).map((m) => m.total);
  const med = billMedian(totals);
  const steady = med > 0 && totals.every((t) => Math.abs(t - med) <= med * 0.6);

  if (perMonth <= 1.4 && sinceLast <= 3 && n >= 4 && share(1) >= 0.75 && daySpread <= 8) return 'monthly';
  if (perMonth <= 1.4 && sinceLast <= 4 && n >= 3 && share(2) >= 0.7) return 'every2';
  if (perMonth <= 1.4 && sinceLast <= 14 && gaps.every((g) => g >= 11 && g <= 13) && steady) return 'yearly';
  if (sinceLast <= 3 && n >= 6) return 'notBill';
  return null;
}

// Splits one store's entries by amount when they fall into clearly separate groups —
// your Google plan at ~$30.50 and your dad's at ~$3.15 — breaking wherever the next
// amount is more than double the one before it.
function billAmountClusters(entries) {
  const pos = entries.filter((e) => Number(e.amount) > 0).sort((a, b) => Number(a.amount) - Number(b.amount));
  const clusters = [];
  let cur = [];
  pos.forEach((e) => {
    const a = Number(e.amount);
    const prev = cur.length ? Number(cur[cur.length - 1].amount) : null;
    if (prev != null && a > prev * 2 && a - prev > 2) { clusters.push(cur); cur = []; }
    cur.push(e);
  });
  if (cur.length) clusters.push(cur);
  return clusters.filter((c) => c.length >= 2);
}
// A round number between two amount groups, used as the edge of each one's range.
function billNiceBoundary(lo, hi) {
  const g = Math.sqrt(lo * hi);
  const step = g < 20 ? 1 : g < 100 ? 5 : g < 1000 ? 10 : 50;
  const r = Math.round(g / step) * step;
  return r > lo && r < hi ? r : Math.round(g * 100) / 100;
}
// Amount ranges for a set of clusters (sorted low to high): each one runs up to the
// boundary with the next, so together they cover everything with no overlap.
function billClusterRanges(clusters) {
  return clusters.map((c, i) => {
    const lo = i > 0 ? billNiceBoundary(Number(clusters[i - 1][clusters[i - 1].length - 1].amount), Number(c[0].amount)) : null;
    const hi = i < clusters.length - 1 ? billNiceBoundary(Number(c[c.length - 1].amount), Number(clusters[i + 1][0].amount)) : null;
    return { amountMin: lo, amountMax: hi != null ? Math.round((hi - 0.01) * 100) / 100 : null };
  });
}
function billRangeText(r) {
  const m = (n) => '$' + (Number.isInteger(n) ? n : Number(n).toFixed(2));
  if (r.amountMin != null && r.amountMax != null) return m(r.amountMin) + '–' + m(Math.round(r.amountMax + 0.01));
  if (r.amountMax != null) return 'under ' + m(Math.round(r.amountMax + 0.01));
  if (r.amountMin != null) return m(r.amountMin) + ' and up';
  return '';
}

// entries: all Finance entries. taken: Set of entry ids already counted toward a bill.
// lookups: { cats, payees, cars } as id -> record maps.
function billDetectSuggestions(entries, taken, lookups, today) {
  const todayKey = billMonthOf(today);
  const since = billAddMonthsKey(todayKey, -24) + '-01';
  const groups = new Map();
  (entries || []).forEach((e) => {
    if (!e || e.deleted || e.type !== 'expense' || !(Number(e.amount) > 0) || !e.date || e.date < since) return;
    if (e.recurringId || (taken && taken.has(e.id))) return;
    const cat = lookups.cats.get(e.categoryId);
    if (cat && cat.conditionalField === 'debt') return; // debt payments live in Debts
    const carKey = billEntryCarKey(e);
    const key = (e.storeId ? 's:' + e.storeId : 'c:' + (e.categoryId || '')) + '|' + carKey;
    if (!groups.has(key)) groups.set(key, { key, storeId: e.storeId || null, categoryId: e.storeId ? null : (e.categoryId || null), carKey, entries: [], catIds: new Map() });
    const g = groups.get(key);
    g.entries.push(e);
    g.catIds.set(e.categoryId, (g.catIds.get(e.categoryId) || 0) + 1);
  });

  const carLabel = (carKey) => carKey ? carKey.split(',').map((id) => (lookups.cars.get(id) || {}).name || 'Car').join(' + ') : '';
  const out = { monthly: [], every2: [], yearly: [], notBill: [] };
  // A store's untagged payments get "No car" when the same store also has car-tagged
  // ones (TD house insurance next to TD car insurance), so the two don't overlap.
  const prefixesWithCars = new Set();
  (entries || []).forEach((e) => {
    if (e && !e.deleted && e.type === 'expense' && billEntryCarKey(e)) prefixesWithCars.add(e.storeId ? 's:' + e.storeId : 'c:' + (e.categoryId || ''));
  });
  const pushOne = (g, entries, kind, range) => {
    const months = billMonthTotals(entries);
    const ruleCarKey = g.carKey || (prefixesWithCars.has(g.key.split('|')[0]) ? '-' : '');
    // The category this group mostly sits in, for its icon and its subline.
    let topCat = null, topN = 0;
    g.catIds.forEach((nn, id) => { if (nn > topN) { topN = nn; topCat = id; } });
    const cat = lookups.cats.get(topCat) || {};
    const store = g.storeId ? (lookups.payees.get(g.storeId) || {}) : null;
    const cars = carLabel(g.carKey);
    const base = store ? billNiceName(store.name || 'Store') : billNiceName(cat.name || 'Bill');
    const bill = { frequency: kind === 'notBill' ? 'monthly' : kind, fixedDay: null, fixedAmount: null, dueMonth: null };
    const stats = billStats(bill, entries);
    const keys = Array.from(months.keys()).sort();
    const amtLabel = range ? ' · ~' + (stats.avg >= 100 ? '$' + Math.round(stats.avg) : '$' + billMedian(entries.map((e) => Number(e.amount))).toFixed(2)) : '';
    out[kind].push({
      key: g.key + (range ? '|' + range.amountMin + '-' + range.amountMax : ''),
      name: (cars ? base + ' · ' + cars : base) + amtLabel,
      storeId: g.storeId, categoryId: g.categoryId, carKey: ruleCarKey,
      amountMin: range ? range.amountMin : null, amountMax: range ? range.amountMax : null,
      rangeText: range ? billRangeText(range) : '',
      frequency: bill.frequency,
      icon: cat.icon || null,
      catName: billNiceName(cat.name || ''),
      storeName: store ? billNiceName(store.name || '') : '',
      carsLabel: cars,
      expected: stats.expected, dayLo: stats.dayLo, dayHi: stats.dayHi,
      lastKey: keys[keys.length - 1],
      count: entries.length, monthsSeen: keys.length,
      perMonth: entries.length / keys.length,
      ticked: kind !== 'notBill' && !/mortgage/i.test(cat.name || '')
    });
  };
  groups.forEach((g) => {
    const kind = billClassifyGroup(billMonthTotals(g.entries), todayKey);
    if (kind && kind !== 'notBill') return pushOne(g, g.entries, kind, null);
    // Not one clean bill: maybe two (or more) bills from the same store at different
    // amounts. Each amount group that repeats on its own becomes its own suggestion.
    const clusters = billAmountClusters(g.entries);
    if (clusters.length >= 2) {
      const ranges = billClusterRanges(clusters);
      const regular = clusters.map((c, i) => ({ c, r: ranges[i], k: billClassifyGroup(billMonthTotals(c), todayKey) })).filter((x) => x.k && x.k !== 'notBill');
      if (regular.length) { regular.forEach((x) => pushOne(g, x.c, x.k, x.r)); return; }
    }
    if (kind === 'notBill') pushOne(g, g.entries, kind, null);
  });
  const byAmount = (a, b) => (b.expected || 0) - (a.expected || 0);
  out.monthly.sort((a, b) => (a.dayLo || 99) - (b.dayLo || 99));
  out.every2.sort(byAmount);
  out.yearly.sort((a, b) => (a.lastKey < b.lastKey ? -1 : 1));
  out.notBill = out.notBill.sort((a, b) => b.monthsSeen - a.monthsSeen).slice(0, 3);
  return out;
}

// Bills you already track that are really two bills in one — the same store at two
// different amounts, each coming back on its own (your Google plan and your dad's).
// Each extra amount group is offered as a new bill; ticking it also narrows the
// existing bill to its own amount range. Nothing is deleted.
function billDetectSplits(bills, byBill, today) {
  const todayKey = billMonthOf(today);
  const since = billAddMonthsKey(todayKey, -24) + '-01';
  const out = [];
  bills.forEach((b) => {
    if (b.virtual || billHasAmountRange(b) || (b.descContains && String(b.descContains).trim())) return;
    const entries = (byBill.get(b.id) || []).filter((e) => e.date >= since && !(b.recurringId && e.recurringId === b.recurringId));
    const clusters = billAmountClusters(entries);
    if (clusters.length < 2) return;
    const ranges = billClusterRanges(clusters);
    const regular = clusters.map((c, i) => ({ c, r: ranges[i], k: billClassifyGroup(billMonthTotals(c), todayKey) })).filter((x) => x.k && x.k !== 'notBill');
    if (regular.length < 2) return;
    // The amount group with the most money in it stays on the existing bill.
    const sum = (c) => c.reduce((t, e) => t + Number(e.amount), 0);
    const keep = regular.slice().sort((x, y) => sum(y.c) - sum(x.c))[0];
    regular.filter((x) => x !== keep).forEach((x) => {
      const stats = billStats({ frequency: x.k }, x.c);
      const med = billMedian(x.c.map((e) => Number(e.amount)));
      out.push({
        key: 'split|' + b.id + '|' + x.r.amountMin + '-' + x.r.amountMax,
        splitFrom: { billId: b.id, billName: b.name, amountMin: keep.r.amountMin, amountMax: keep.r.amountMax, rangeText: billRangeText(keep.r) },
        name: billNiceName(b.name) + ' · ~' + (med >= 100 ? '$' + Math.round(med) : '$' + med.toFixed(2)),
        storeId: b.storeId || null, categoryId: b.categoryId || null, carKey: b.carKey || '',
        amountMin: x.r.amountMin, amountMax: x.r.amountMax, rangeText: billRangeText(x.r),
        frequency: x.k, expected: stats.expected, dayLo: stats.dayLo, dayHi: stats.dayHi,
        ticked: true
      });
    });
  });
  return out;
}

// ======================================================================
// Data
// ======================================================================

async function getActiveBillRecs() { return (await DB.getAll('bills')).filter((r) => !r.deleted); }

async function saveBillRec(rec) {
  rec.synced = false;
  if (!rec.createdAt) rec.createdAt = new Date().toISOString();
  await DB.put('bills', rec);
  Sync.pushEntry('Bills', rec).then(() => DB.put('bills', rec));
}

// Everything the Bills screens need, computed once per screen draw.
async function loadBillsState() {
  const [recs, rules, entries, cats, payees, cars] = await Promise.all([
    getActiveBillRecs(), getActiveRecurring(), getActiveEntries(),
    DB.getAll('categories'), DB.getAll('payees'), DB.getAll('cars')
  ]);
  const explicit = recs.filter((r) => !r.ignoredRecurringId);
  const ignores = recs.filter((r) => r.ignoredRecurringId);
  const virtual = billVirtualFromRecurring(rules, explicit, ignores);
  const bills = explicit.concat(virtual);
  const { byBill, entryToBill } = billAssign(bills, entries);
  const stats = new Map(bills.map((b) => [b.id, billStats(b, byBill.get(b.id))]));
  const lookups = {
    cats: new Map(cats.map((c) => [c.id, c])),
    payees: new Map(payees.map((p) => [p.id, p])),
    cars: new Map(cars.map((c) => [c.id, c]))
  };
  return { today: todayStr(), bills, explicit, virtual, ignores, rules, entries, byBill, entryToBill, stats, lookups };
}

// The bill a Finance entry counts toward, if any (for the chip on the entry).
async function billForEntry(entry) {
  if (!entry || entry.deleted || entry.type !== 'expense') return null;
  const s = await loadBillsState();
  const id = s.entryToBill.get(entry.id);
  return id ? s.bills.find((b) => b.id === id) || null : null;
}

function billIcon(bill, state) {
  const entries = state.byBill.get(bill.id) || [];
  const catId = bill.categoryId || (entries.length ? entries[entries.length - 1].categoryId : null);
  const cat = catId ? state.lookups.cats.get(catId) : null;
  if (cat && cat.icon) return cat.icon;
  if (bill.carKey) return 'ti-car';
  return 'ti-file-invoice';
}
function billRuleText(bill, state) {
  if (bill.recurringId) return 'Recurring entry';
  const parts = [];
  if (bill.storeId) parts.push('Store: ' + billNiceName((state.lookups.payees.get(bill.storeId) || {}).name || 'Deleted store'));
  if (bill.categoryId) parts.push(billNiceName((state.lookups.cats.get(bill.categoryId) || {}).name || 'Deleted category'));
  if (bill.carKey) parts.push(billCarLabel(bill.carKey, state.lookups));
  return parts.join(' · ');
}
function billCarLabel(carKey, lookups) {
  if (!carKey) return '';
  return carKey.split(',').map((id) => (lookups.cars.get(id) || {}).name || 'Deleted car').join(' + ');
}
function billMonthLabel(key, withYear) {
  const [y, m] = key.split('-').map(Number);
  return BILL_MONTH_NAMES[m - 1] + (withYear ? ' ' + y : '');
}
function billMoney(n, approx) {
  if (n == null || isNaN(n)) return '—';
  const whole = Math.abs(n) >= 100;
  const v = whole ? '$' + Math.round(n).toLocaleString() : fmtMoney(n);
  return (approx ? '≈ ' : '') + v;
}

// ======================================================================
// Screens
// ======================================================================

function goBillsMain() { currentTab = 'bills'; currentView = 'main'; route(); }
function openBill(id) { billCurrentId = id; currentTab = 'bills'; currentView = 'billDetail'; closeModal(); route(); }
function billsShiftMonth(n) {
  billsMonthKey = billAddMonthsKey(billsMonthKey || billMonthOf(todayStr()), n);
  route();
}
function billSuggestSeen() { try { return localStorage.getItem('hb_billsSuggestSeen') === '1'; } catch (e) { return true; } }
function billMarkSuggestSeen() { try { localStorage.setItem('hb_billsSuggestSeen', '1'); } catch (e) { /* storage off — the button still works */ } }

function billMonthYearToggle(active) {
  return `<div class="btn-toggle-row bill-toggle">
    <button type="button" class="btn-toggle ${active === 'main' ? 'active-neutral' : ''}" onclick="currentView='main';route()">Month</button>
    <button type="button" class="btn-toggle ${active === 'year' ? 'active-neutral' : ''}" onclick="currentView='billsYear';route()">Year</button>
  </div>`;
}

const BILL_PILLS = {
  paid: (s) => ({ cls: 'paid', text: 'Paid' }),
  soon: (s) => ({ cls: 'soon', text: s.until === 0 ? 'Today-ish' : `In ~${s.until} day${s.until === 1 ? '' : 's'}` }),
  late: (s) => ({ cls: 'soon', text: 'Not in yet' }),
  coming: (s) => ({ cls: '', text: 'Coming' }),
  missing: (s) => ({ cls: 'missing', text: 'No entry' }),
  off: (s) => ({ cls: '', text: 'Not this month' })
};

function billRowHtml(bill, st, state, monthKey) {
  const stats = state.stats.get(bill.id);
  const pill = BILL_PILLS[st.state](st);
  let sub;
  if (st.state === 'paid') sub = `${billDayText(stats, true) ? 'Usually ' + billDayText(stats, true) + ' · ' : ''}paid ${fmtDate(st.entries[0].date)}${st.entries.length > 1 ? ` · ${st.entries.length} entries` : ''}`;
  else if (st.state === 'off') {
    const next = billNextDueKey(bill, stats, monthKey);
    sub = `${BILL_FREQS[bill.frequency].label}${next ? ' · next ~' + billMonthLabel(next).slice(0, 3) + (stats.typicalDay ? ' ' + stats.typicalDay : '') : ''}`;
  } else if (st.state === 'late') sub = `Expected ~${billMonthLabel(monthKey).slice(0, 3)} ${st.day} · not in yet`;
  else sub = billDayText(stats, true) ? 'Usually ' + billDayText(stats, true) : 'Day not known yet';
  if (bill.frequency === 'yearly' && st.state !== 'off') sub = 'Yearly · ' + sub;
  const amount = st.state === 'paid' ? fmtMoney(st.amount) : billMoney(st.amount, !(bill.fixedAmount != null && bill.fixedAmount !== ''));
  return `<div class="bill-row ${st.state === 'off' ? 'off' : ''}" onclick="openBill('${bill.id}')">
    <span class="bill-icon"><i class="ti ${billIcon(bill, state)}"></i></span>
    <span class="bill-main"><span class="bill-name">${esc(bill.name)}</span><span class="bill-sub">${esc(sub)}</span></span>
    <span class="bill-right"><span class="bill-amt">${amount}</span><span class="bill-pill ${pill.cls}">${pill.text}</span></span>
  </div>`;
}

async function renderBillsMain() {
  const state = await loadBillsState();
  if (!state.explicit.length && !billSuggestSeen()) { currentView = 'billSuggest'; return renderBillSuggest(); }
  const today = state.today;
  const curKey = billMonthOf(today);
  const key = billsMonthKey || curKey;

  // The month's list: monthly and every-2-months bills always (off months dimmed),
  // yearly bills only in a month they're due or paid.
  const rows = [];
  state.bills.forEach((b) => {
    const stats = state.stats.get(b.id);
    const st = billStatusIn(b, stats, key, today);
    if (b.frequency === 'yearly' && st.state === 'off') return;
    rows.push({ b, st, day: st.day || stats.typicalDay || null });
  });
  const counted = rows.filter((r) => r.st.state !== 'off');
  const paidRows = counted.filter((r) => r.st.state === 'paid');
  const paid = paidRows.reduce((s, r) => s + (r.st.amount || 0), 0);
  const toCome = counted.filter((r) => r.st.state !== 'paid' && r.st.state !== 'missing').reduce((s, r) => s + (r.st.amount || 0), 0);
  const missing = counted.filter((r) => r.st.state === 'missing');
  const expected = paid + toCome + missing.reduce((s, r) => s + (r.st.amount || 0), 0);
  const unknownAmounts = counted.filter((r) => r.st.state !== 'paid' && r.st.amount == null).length;

  // Timeline: a dot per bill at its day, today's line on the current month.
  const dim = billDaysInMonthKey(key);
  const pos = (d) => Math.max(0, Math.min(100, ((Math.min(d, dim) - 1) / (dim - 1)) * 100));
  const dots = counted.filter((r) => r.day).map((r) => {
    const cls = r.st.state === 'paid' ? 'paid' : (r.st.state === 'soon' || r.st.state === 'late') ? 'soon' : r.st.state === 'missing' ? 'missing' : 'coming';
    return `<span class="bill-dot ${cls}" style="left:${pos(r.day)}%" title="${esc(r.b.name)}"></span>`;
  }).join('');
  const todayDay = Number(today.slice(8, 10));
  const progress = key < curKey ? 100 : key > curKey ? 0 : pos(todayDay);
  const todayMark = key === curKey ? `<span class="bill-today" style="left:${pos(todayDay)}%"></span><span class="bill-today-label" style="left:${pos(todayDay)}%">Today</span>` : '';

  const groups = [
    { label: 'Early month · 1st–10th', test: (d) => d && d <= 10 },
    { label: 'Mid month · 11th–20th', test: (d) => d && d > 10 && d <= 20 },
    { label: 'Late month · 21st–31st', test: (d) => d && d > 20 },
    { label: 'Day not known yet', test: (d) => !d }
  ];
  const listHtml = groups.map((g) => {
    const inG = rows.filter((r) => g.test(r.day)).sort((a, b) => (a.day || 0) - (b.day || 0) || (a.st.state === 'off') - (b.st.state === 'off'));
    if (!inG.length) return '';
    return `<p class="bill-group">${g.label}</p><div class="card tight bill-list">${inG.map((r) => billRowHtml(r.b, r.st, state, key)).join('')}</div>`;
  }).join('');

  // Yearly bills: the next one coming, or the ones due this month.
  const yearly = state.bills.filter((b) => b.frequency === 'yearly');
  let yearlyCard = '';
  if (yearly.length) {
    const dueHere = yearly.filter((b) => billStatusIn(b, state.stats.get(b.id), key, today).state !== 'off');
    const upcoming = yearly.map((b) => ({ b, k: billNextDueKey(b, state.stats.get(b.id), billAddMonthsKey(key, 1)) })).filter((x) => x.k).sort((a, b) => (a.k < b.k ? -1 : 1));
    const next = upcoming[0];
    yearlyCard = `<p class="bill-group">Yearly bills</p>
      <div class="card tight bill-yearly" onclick="currentView='billsYear';route()">
        <div style="min-width:0"><p class="bill-name">${dueHere.length ? dueHere.length + ' in ' + billMonthLabel(key) + ' — in the list above' : 'None in ' + billMonthLabel(key)}</p>
        ${next ? `<p class="bill-sub">Next: ${esc(next.b.name)} in ${billMonthLabel(next.k)} · ${billMoney(state.stats.get(next.b.id).expected, true)}</p>` : ''}</div>
        <span class="bill-link">See year <i class="ti ti-chevron-right"></i></span>
      </div>`;
  }

  const empty = !state.bills.length;
  $main.innerHTML = `
    ${billMonthYearToggle('main')}
    <div class="bill-monthnav">
      <button class="btn" aria-label="Previous month" onclick="billsShiftMonth(-1)"><i class="ti ti-chevron-left"></i></button>
      <span>${billMonthLabel(key, true)}</span>
      <button class="btn" aria-label="Next month" onclick="billsShiftMonth(1)"><i class="ti ti-chevron-right"></i></button>
    </div>
    ${empty ? `<div class="card"><p style="font-size:14px;margin:0 0 6px;font-weight:600">No bills yet</p>
      <p class="debt-note" style="margin:0 0 12px">Homebase can look through your Finance entries for things that come back on a schedule, or you can add one from any entry with “Track as a bill”.</p>
      <button class="btn btn-primary" onclick="goBillSuggest()"><i class="ti ti-sparkles"></i> Find my bills</button></div>` : `
    <div class="card hero-card">
      <p class="label" style="color:var(--ink-soft)">${key === curKey ? 'Expected this month' : key < curKey ? 'Bills in ' + billMonthLabel(key) : 'Expected in ' + billMonthLabel(key)}</p>
      <p class="big">${billMoney(expected, key >= curKey && toCome > 0)}</p>
      ${unknownAmounts ? `<p class="debt-note" style="margin:2px 0 0">${unknownAmounts} bill${unknownAmounts === 1 ? ' has' : 's have'} no amount yet</p>` : ''}
      <div class="bill-progress"><div style="width:${expected > 0 ? Math.min(100, (paid / expected) * 100) : 0}%"></div></div>
      <div class="stat-grid" style="margin:0">
        <div class="stat bill-stat-paid"><p class="label">Paid so far · ${paidRows.length} bill${paidRows.length === 1 ? '' : 's'}</p><p class="value">${fmtMoney(paid)}</p></div>
        <div class="stat" style="background:var(--surface)"><p class="label">${key < curKey ? 'Not logged' : 'Still to come'} · ${key < curKey ? missing.length : counted.length - paidRows.length - missing.length} bill${(key < curKey ? missing.length : counted.length - paidRows.length - missing.length) === 1 ? '' : 's'}</p><p class="value">${key < curKey ? billMoney(missing.reduce((s, r) => s + (r.st.amount || 0), 0), true) : billMoney(toCome, true)}</p></div>
      </div>
    </div>
    <div class="card bill-timeline-card">
      <p class="label" style="font-size:12px;color:var(--ink-soft);margin:0 0 12px">When they land</p>
      <div class="bill-timeline"><div class="bill-track"></div><div class="bill-track done" style="width:${progress}%"></div>${todayMark}${dots}</div>
      <div class="bill-scale"><span>1</span><span>8</span><span>15</span><span>22</span><span>${dim}</span></div>
      <div class="bill-legend"><span><i class="bill-dot-key paid"></i>Paid</span><span><i class="bill-dot-key soon"></i>Due this week</span><span><i class="bill-dot-key coming"></i>Coming</span></div>
    </div>
    ${listHtml}
    ${yearlyCard}
    <p class="debt-note" style="text-align:center;margin-top:12px">≈ amounts are the average of the last ${BILL_ESTIMATE_COUNT} bills of each kind. Two entries in the same month are added together.</p>
    <div class="debt-actions">
      <button class="btn" onclick="goBillSuggest()"><i class="ti ti-sparkles"></i> Find more bills</button>
      <button class="btn" onclick="goAddBill()"><i class="ti ti-plus"></i> Add a bill</button>
    </div>`}
  `;
}

async function renderBillsYear() {
  const state = await loadBillsState();
  const today = state.today;
  const curKey = billMonthOf(today);
  const months = [];
  for (let i = 0; i < 12; i++) months.push(billAddMonthsKey(curKey, i));
  const perMonth = months.map((k) => {
    let regular = 0, yearly = 0;
    state.bills.forEach((b) => {
      const st = billStatusIn(b, state.stats.get(b.id), k, today);
      if (st.state === 'off' || st.amount == null) return;
      if (b.frequency === 'yearly') yearly += st.amount; else regular += st.amount;
    });
    return { k, regular, yearly };
  });
  const maxTotal = Math.max(1, ...perMonth.map((m) => m.regular + m.yearly));
  const yearlyBills = state.bills.filter((b) => b.frequency === 'yearly').map((b) => {
    const stats = state.stats.get(b.id);
    const last = stats.lastKey ? stats.months.get(stats.lastKey) : null;
    const paidRecently = last && billMonthsBetween(stats.lastKey, curKey) < 12;
    // The first month from now it's expected in and not already paid — a year after
    // the last payment, or the month set on the bill.
    const dueKey = billNextDueKey(b, stats, curKey);
    return { b, stats, last, paidRecently, dueKey };
  }).sort((a, b) => ((a.dueKey || '9999') < (b.dueKey || '9999') ? -1 : 1));
  const yearlySum = yearlyBills.reduce((s, y) => s + (y.stats.expected || 0), 0);
  const allSum = perMonth.reduce((s, m) => s + m.regular + m.yearly, 0);

  const bars = perMonth.map((m) => {
    const h = (v) => Math.round((v / maxTotal) * 96);
    return `<div class="bill-bar" title="${billMonthLabel(m.k, true)}: ${billMoney(m.regular + m.yearly)}">
      ${m.yearly > 0 ? `<div class="y" style="height:${Math.max(4, h(m.yearly))}px"></div>` : ''}<div class="r" style="height:${Math.max(2, h(m.regular))}px"></div></div>`;
  }).join('');
  const labels = perMonth.map((m) => `<span class="${m.yearly > 0 ? 'has-y' : ''}">${billMonthLabel(m.k).slice(0, 1)}</span>`).join('');

  const rowHtml = (y) => {
    const dueKey = y.dueKey;
    const away = dueKey ? billMonthsBetween(curKey, dueKey) : null;
    const pill = y.paidRecently && y.stats.lastKey.slice(0, 4) === curKey.slice(0, 4) ? '<span class="bill-pill paid">Paid this year</span>'
      : away === 0 ? '<span class="bill-pill soon">This month</span>'
      : away != null ? `<span class="bill-pill">In ${away} month${away === 1 ? '' : 's'}</span>` : '<span class="bill-pill">Set the month</span>';
    return `<div class="bill-row" onclick="openBill('${y.b.id}')">
      <span class="bill-when">${dueKey ? `<span>${billMonthLabel(dueKey).slice(0, 3).toUpperCase()}</span><b>${y.stats.typicalDay ? '~' + y.stats.typicalDay : '—'}</b>` : '<b>?</b>'}</span>
      <span class="bill-main"><span class="bill-name">${esc(y.b.name)}</span><span class="bill-sub">${y.last ? 'Last paid ' + fmtDateYear(y.last.entries[0].date) + ' · ' + fmtMoney(y.last.total) : 'Not paid yet in Finance'}</span></span>
      <span class="bill-right"><span class="bill-amt">${billMoney(y.stats.expected, !(y.b.fixedAmount != null && y.b.fixedAmount !== ''))}</span>${pill}</span>
    </div>`;
  };

  $main.innerHTML = `
    ${billMonthYearToggle('year')}
    <div class="bill-monthnav"><span>Next 12 months</span></div>
    <div class="card">
      <div class="stat-grid" style="margin:0">
        <div><p class="label" style="font-size:12px;color:var(--ink-soft);margin:0 0 3px">Yearly bills</p><p class="big" style="font-family:'Fraunces',serif;font-size:24px;font-weight:600;margin:0">${billMoney(yearlySum, true)}</p></div>
        <div><p class="label" style="font-size:12px;color:var(--ink-soft);margin:0 0 3px">Set aside each month</p><p class="big" style="font-family:'Fraunces',serif;font-size:24px;font-weight:600;margin:0">${billMoney(yearlySum / 12, true)}</p></div>
      </div>
      <p class="debt-note" style="margin-top:10px">All bills over the next 12 months, monthly included: ${billMoney(allSum, true)}</p>
    </div>
    <div class="card">
      <p class="label" style="font-size:12px;color:var(--ink-soft);margin:0 0 10px">Every month's bills, yearly ones on top</p>
      <div class="bill-bars">${bars}</div>
      <div class="bill-bars-labels">${labels}</div>
      <div class="bill-legend"><span><i class="bill-sq y"></i>Yearly</span><span><i class="bill-sq r"></i>Monthly + every 2 months</span></div>
    </div>
    <p class="bill-group">Yearly bills · by when they're due</p>
    ${yearlyBills.length ? `<div class="card tight bill-list">${yearlyBills.map(rowHtml).join('')}</div>` : `<div class="card tight"><p class="debt-note" style="margin:6px 0">No yearly bills yet. “Find more bills” picks up things you pay once a year, or set a bill to Yearly.</p></div>`}
    <p class="debt-note" style="margin-top:10px">In the month a yearly bill is due, it also shows up in that month's list and counts toward that month's total.</p>
  `;
}

async function renderBillDetail() {
  const state = await loadBillsState();
  const bill = state.bills.find((b) => b.id === billCurrentId);
  if (!bill) { currentView = 'main'; return renderBillsMain(); }
  const stats = state.stats.get(bill.id);
  const today = state.today;
  const curKey = billMonthOf(today);
  const st = billStatusIn(bill, stats, curKey, today);
  const pill = BILL_PILLS[st.state](st);
  const fixedAmt = bill.fixedAmount != null && bill.fixedAmount !== '';

  const recent = stats.recent;
  const maxBar = Math.max(1, ...recent.map((m) => Math.abs(m.total)));
  const avg = stats.avg || 0;
  const bars = recent.map((m) => `<div class="bill-dbar"><span>${billMoney(m.total)}</span><div style="height:${Math.max(4, Math.round((Math.abs(m.total) / maxBar) * 70))}px" class="${m.total > avg * 1.25 ? 'hi' : ''}"></div><em>${billMonthLabel(m.key).slice(0, 3)}</em></div>`).join('');

  const allMonths = stats.keys.slice().reverse();
  const shown = window.__billShowAll ? allMonths : allMonths.slice(0, 12);
  const pastHtml = shown.map((k) => {
    const m = stats.months.get(k);
    if (m.entries.length === 1) {
      const e = m.entries[0];
      return `<div class="bill-past" onclick="openEntryDetail('${e.id}')"><span>${fmtDateYear(e.date)}</span><b>${fmtMoney(m.total)}</b></div>`;
    }
    return `<div class="bill-past multi"><div class="bill-past-head"><span>${billMonthLabel(k, true)} · ${m.entries.length} entries</span><b>${fmtMoney(m.total)}</b></div>
      ${m.entries.map((e) => `<div class="bill-past-sub" onclick="openEntryDetail('${e.id}')"><span>${fmtDate(e.date)}${e.description ? ' · ' + esc(e.description) : ''}</span><span>${fmtMoney(e.amount)}</span></div>`).join('')}</div>`;
  }).join('');

  let ruleHtml;
  const row = (label, val) => `<div class="bill-rule-row"><span>${label}</span><span>${val}</span></div>`;
  const rule = bill.recurringId ? state.rules.find((r) => r.id === bill.recurringId) : null;
  const recNote = bill.recurringId ? `<p class="debt-note" style="margin:0 0 10px">Comes from ${rule ? 'a recurring entry' : 'a recurring entry that no longer exists'}: the entries it creates always count toward this bill.${bill.virtual ? ' Tap Edit to rename it or change which past payments count.' : ''}</p>` : '';
  const carText = bill.carKey === '-' ? 'No car' : bill.carKey ? esc(billCarLabel(bill.carKey, state.lookups)) : 'Any';
  const amtRange = billHasAmountRange(bill) ? billRangeText({ amountMin: bill.amountMin != null && bill.amountMin !== '' ? Number(bill.amountMin) : null, amountMax: bill.amountMax != null && bill.amountMax !== '' ? Number(bill.amountMax) : null }) : '';
  const ruleRows = (`
      <div class="bill-rule">
        ${row('Category', bill.categoryId ? esc(billNiceName((state.lookups.cats.get(bill.categoryId) || {}).name || 'Deleted category')) : 'Any')}
        ${row('Store', bill.storeId ? esc(billNiceName((state.lookups.payees.get(bill.storeId) || {}).name || 'Deleted store')) : 'Any')}
        ${row('Car', carText)}
        ${amtRange ? row('Amount', amtRange) : ''}
        ${bill.descContains ? row('Description contains', '“' + esc(bill.descContains) + '”') : ''}
      </div>`);
  ruleHtml = `${recNote}
      <div class="bill-rule-head"><span>${bill.recurringId ? (billCriteriaCount(bill) ? 'Also counts past entries where' : 'Past entries') : 'Counts Finance entries where'}</span><button class="bill-linkbtn" onclick="goEditBill('${bill.id}')">Edit</button></div>
      ${bill.recurringId && !billCriteriaCount(bill) ? '<p class="debt-note" style="margin:0 0 6px">None yet. Edit to count payments you logged before the recurring entry started.</p>' : ruleRows}
      <p class="debt-note">Matches ${stats.entryCount} entr${stats.entryCount === 1 ? 'y' : 'ies'}. Two in the same month are added together.</p>
      <div class="bill-rule" style="margin-top:12px">
        ${row('How often', BILL_FREQS[bill.frequency].label + (bill.dueMonth && bill.frequency !== 'monthly' ? ' · ' + BILL_MONTH_NAMES[bill.dueMonth - 1] : ''))}
        ${row('Day of the month', bill.fixedDay ? 'Set · ' + billOrdinal(bill.fixedDay) : 'Auto' + (billDayText(stats) ? ' · ' + billDayText(stats) : ''))}
        ${row('Amount', fixedAmt ? 'Fixed · ' + fmtMoney(bill.fixedAmount) : 'Auto · avg of last ' + BILL_ESTIMATE_COUNT)}
      </div>
      ${bill.recurringId ? `<div class="debt-actions" style="margin-top:12px">
        <button class="btn" onclick="goTab('more','main','recurring')"><i class="ti ti-repeat"></i> Recurring entries</button>
        <button class="btn" onclick="hideRecurringBill('${bill.recurringId}')"><i class="ti ti-eye-off"></i> Don't show as a bill</button></div>` : ''}`;

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="goBillsMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${esc(bill.name)}</span></div>
    <div class="card">
      <div class="bill-detail-top">
        <div><p class="label">Expect about</p><p class="big">${billMoney(stats.expected, !fixedAmt)}</p>
          ${stats.low != null && stats.recent.length > 1 && stats.low !== stats.high ? `<p class="debt-note" style="margin:2px 0 0">Ranged ${billMoney(stats.low)} – ${billMoney(stats.high)} in the last ${stats.recent.length}</p>` : ''}</div>
        <div style="text-align:right"><p class="label">${bill.frequency === 'monthly' ? 'Usually lands' : BILL_FREQS[bill.frequency].label}</p><p style="font-size:16px;font-weight:600;margin:0">${billDayText(stats) || '—'}</p>
          <span class="bill-pill ${pill.cls}" style="margin-top:4px">${pill.text}</span></div>
      </div>
      ${recent.length ? `<div class="bill-dbars">${bars}</div>` : `<p class="debt-note" style="margin-top:10px">No matching Finance entries yet. ${fixedAmt ? '' : 'The amount fills in once the first one is logged.'}</p>`}
    </div>
    <div class="card">
      <p class="section-label">How this bill is tracked</p>
      ${ruleHtml}
    </div>
    ${allMonths.length ? `<p class="bill-group">Past bills · from Finance</p>
      <div class="card tight bill-list">${pastHtml}</div>
      ${allMonths.length > 12 && !window.__billShowAll ? `<button class="btn" style="margin-top:8px" onclick="window.__billShowAll=true;route()">Show all ${allMonths.length}</button>` : ''}` : ''}
    ${bill.recurringId ? '' : `<button class="btn" style="margin-top:14px;background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="deleteBill('${bill.id}')"><i class="ti ti-trash"></i> Stop tracking this bill</button>
      <p class="debt-note" style="text-align:center">Its Finance entries stay as they are.</p>`}
  `;
  window.__billShowAll = false;
}

async function deleteBill(id) {
  if (!confirm('Stop tracking this bill? Its Finance entries stay as they are.')) return;
  const rec = await DB.get('bills', id);
  if (!rec) return goBillsMain();
  rec.deleted = true;
  await saveBillRec(rec);
  goBillsMain();
}

async function hideRecurringBill(ruleId) {
  if (!confirm('Hide this recurring entry from Bills? The recurring entry itself keeps running.')) return;
  await saveBillRec({ id: 'billhide-' + ruleId, ignoredRecurringId: ruleId, name: 'Hidden recurring bill' });
  const edited = (await getActiveBillRecs()).filter((r) => r.recurringId === ruleId);
  for (const r of edited) { r.deleted = true; await saveBillRec(r); }
  goBillsMain();
}

// ---------- Add / edit a bill ----------

function goAddBill() { billEditId = null; billFormDraft = null; currentTab = 'bills'; currentView = 'billForm'; route(); }
// A bill from a recurring entry has no saved record until it's first edited; editing
// it saves one (id "recbill-<rule id>") that stands in for it from then on.
async function goEditBill(id) {
  billFormDraft = null;
  if (String(id).startsWith('rec-')) {
    const state = await loadBillsState();
    const v = state.bills.find((b) => b.id === id);
    if (!v) return goBillsMain();
    billEditId = 'recbill-' + v.recurringId;
    billFormDraft = {
      name: v.name, recurringId: v.recurringId, categoryId: v.categoryId || '', storeId: v.storeId || '', carKey: v.carKey || '', amountMin: null, amountMax: null, descContains: '',
      frequency: v.frequency, fixedDay: v.fixedDay || null, fixedAmount: v.fixedAmount, dueMonth: null,
      dayMode: v.fixedDay ? 'set' : 'auto', amountMode: v.fixedAmount != null ? 'fixed' : 'auto'
    };
  } else {
    billEditId = id;
  }
  currentTab = 'bills'; currentView = 'billForm'; route();
}

// "Track as a bill" on a Finance entry: the form opens filled in from that entry —
// its store if it has one (else its category), plus its car tag — with how often
// guessed from the entries that rule matches.
async function trackEntryAsBill(entryId) {
  const e = await DB.get('entries', entryId);
  if (!e) return;
  const [payees, cats, cars] = await Promise.all([DB.getAll('payees'), DB.getAll('categories'), DB.getAll('cars')]);
  const store = e.storeId ? payees.find((p) => p.id === e.storeId) : null;
  const cat = cats.find((c) => c.id === e.categoryId);
  const carKey = billEntryCarKey(e);
  const carNames = carKey ? carKey.split(',').map((id) => (cars.find((c) => c.id === id) || {}).name || 'Car').join(' + ') : '';
  const base = store ? billNiceName(store.name) : billNiceName(cat ? cat.name : 'Bill');
  const draft = {
    name: carNames ? base + ' · ' + carNames : base,
    categoryId: store ? '' : (e.categoryId || ''), storeId: e.storeId || '', carKey,
    amountMin: null, amountMax: null, descContains: '',
    frequency: 'monthly', fixedDay: null, fixedAmount: null, dueMonth: null, dayMode: 'auto', amountMode: 'auto'
  };
  const entries = await getActiveEntries();
  const matched = entries.filter((x) => billRuleMatches(draft, x));
  // Same store at clearly different amounts (Google: yours and your dad's)? Start the
  // rule on this entry's own amount group, so the two don't get lumped together.
  const clusters = billAmountClusters(matched);
  if (clusters.length >= 2) {
    const ranges = billClusterRanges(clusters);
    const i = clusters.findIndex((c) => c.some((x) => x.id === e.id));
    if (i >= 0) { draft.amountMin = ranges[i].amountMin; draft.amountMax = ranges[i].amountMax; }
  }
  const kind = billClassifyGroup(billMonthTotals(entries.filter((x) => billRuleMatches(draft, x))), billMonthOf(todayStr()));
  if (kind === 'every2' || kind === 'yearly') draft.frequency = kind;
  billEditId = null;
  billFormDraft = draft;
  closeModal();
  currentTab = 'bills';
  currentView = 'billForm';
  route();
}

function billNum(v) { return v == null || v === '' || isNaN(Number(v)) ? null : Number(v); }

async function renderBillForm() {
  const existing = billEditId ? await DB.get('bills', billEditId) : null;
  if (!billFormDraft) {
    billFormDraft = existing ? {
      name: existing.name || '', recurringId: existing.recurringId || null,
      categoryId: existing.categoryId || '', storeId: existing.storeId || '', carKey: existing.carKey || '',
      amountMin: billNum(existing.amountMin), amountMax: billNum(existing.amountMax), descContains: existing.descContains || '',
      frequency: existing.frequency || 'monthly', fixedDay: existing.fixedDay || null, fixedAmount: existing.fixedAmount != null ? existing.fixedAmount : null,
      dueMonth: existing.dueMonth || null,
      dayMode: existing.fixedDay ? 'set' : 'auto', amountMode: existing.fixedAmount != null && existing.fixedAmount !== '' ? 'fixed' : 'auto'
    } : { name: '', recurringId: null, categoryId: '', storeId: '', carKey: '', amountMin: null, amountMax: null, descContains: '', frequency: 'monthly', fixedDay: null, fixedAmount: null, dueMonth: null, dayMode: 'auto', amountMode: 'auto' };
  }
  const f = billFormDraft;
  const isRec = !!f.recurringId;
  const editing = !!existing || isRec;
  const [cats, payees, cars, entries, bstate] = await Promise.all([DB.getAll('categories'), DB.getAll('payees'), DB.getAll('cars'), getActiveEntries(), loadBillsState()]);
  window.__billFormEntries = entries;
  // Entries other bills already count — never offered as "left out" from this one.
  const selfIds = new Set([billEditId, f.recurringId ? 'rec-' + f.recurringId : null].filter(Boolean));
  window.__billFormTaken = new Set(Array.from(bstate.entryToBill.entries()).filter(([, bid]) => !selfIds.has(bid)).map(([eid]) => eid));
  const catOpts = cats.filter((c) => !c.deleted && c.type === 'expense' && (!c.hidden || c.id === f.categoryId)).sort((a, b) => a.name.localeCompare(b.name));
  const storeOpts = payees.filter((p) => !p.deleted).sort((a, b) => a.name.localeCompare(b.name));
  // Car options: no car, each car, plus every car split that Finance entries actually use.
  const carMap = new Map(cars.filter((c) => !c.deleted).map((c) => [c.id, c.name]));
  const splitKeys = new Set();
  entries.forEach((e) => { if (Array.isArray(e.carSplit) && e.carSplit.length > 1) splitKeys.add(billEntryCarKey(e)); });
  if (f.carKey && f.carKey.includes(',')) splitKeys.add(f.carKey);
  const carOpts = [{ key: '-', label: 'No car (e.g. house insurance)' }]
    .concat(Array.from(carMap.entries()).map(([id, name]) => ({ key: id, label: name })))
    .concat(Array.from(splitKeys).map((k) => ({ key: k, label: k.split(',').map((id) => carMap.get(id) || 'Car').join(' + ') + ' (split)' })));
  if (f.carKey && !carOpts.some((o) => o.key === f.carKey)) carOpts.push({ key: f.carKey, label: 'Deleted car' });

  const sel = (id, current, opts, anyLabel) => `<select id="${id}" onchange="billFormRead();billFormPreview()">
    <option value="">${anyLabel}</option>${opts.map((o) => `<option value="${o.key}" ${o.key === current ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  const toggle = (field, val, label) => `<button type="button" class="btn-toggle ${f[field] === val ? 'active-neutral' : ''}" onclick="billFormSet('${field}','${val}')">${label}</button>`;
  const backTo = existing || isRec ? `openBill('${existing ? existing.id : 'rec-' + f.recurringId}')` : 'goBillsMain()';

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="${backTo}"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">${editing ? 'Edit bill' : 'Track a bill'}</span></div>
    <div class="field"><label class="field-label" for="bf_name">Name</label><input id="bf_name" placeholder="Hydro Ottawa" value="${esc(f.name)}" oninput="billFormRead()"></div>
    ${isRec ? `<p class="debt-note" style="margin:-6px 0 12px">This bill comes from a recurring entry. Renaming it here doesn't change the recurring entry, and the entries it creates always count.</p>` : ''}
    <label class="field-label">${isRec ? 'Also count past entries that match' : 'Count Finance entries that match'}</label>
    <div class="card tight" style="background:var(--surface)">
      <div class="field"><label class="field-label" for="bf_store">Store</label>${sel('bf_store', f.storeId, storeOpts.map((p) => ({ key: p.id, label: billNiceName(p.name) })), 'Any store')}</div>
      <div class="field"><label class="field-label" for="bf_cat">Category</label>${sel('bf_cat', f.categoryId, catOpts.map((c) => ({ key: c.id, label: billNiceName(c.name) })), 'Any category')}</div>
      <div class="field"><label class="field-label" for="bf_car">Car</label>${sel('bf_car', f.carKey, carOpts, 'Any car, or none')}</div>
      <div class="bill-extra">
        <label class="field-label" for="bf_amin">Amount between</label>
        <div class="bill-range"><input type="number" id="bf_amin" step="0.01" inputmode="decimal" placeholder="No minimum" aria-label="Lowest amount" value="${f.amountMin != null ? f.amountMin : ''}" oninput="billFormRead();billFormPreview()"><span>and</span><input type="number" id="bf_amax" step="0.01" inputmode="decimal" placeholder="No maximum" aria-label="Highest amount" value="${f.amountMax != null ? f.amountMax : ''}" oninput="billFormRead();billFormPreview()"></div>
        <p class="debt-note" style="margin:4px 0 0">Optional. Tells two bills from the same store apart by price.</p>
      </div>
      <div class="bill-extra">
        <label class="field-label" for="bf_desc">Description contains <span style="font-weight:400">· optional</span></label>
        <input id="bf_desc" placeholder="e.g. Dad" value="${esc(f.descContains || '')}" oninput="billFormRead();billFormPreview()">
        <p class="debt-note" style="margin:4px 0 0">Upper or lower case doesn't matter. Only counts entries where you typed it.</p>
      </div>
      <p class="debt-note">Pick only what you need: a store on its own is usually enough. For car insurance, pick the category and the car (or the split); for house insurance from the same company, pick “No car”.</p>
    </div>
    <div id="billFormPreview" class="bill-preview"></div>
    <div id="billFormLeftOut"></div>
    <label class="field-label">How often</label>
    <div class="btn-toggle-row">${toggle('frequency', 'monthly', 'Monthly')}${toggle('frequency', 'every2', 'Every 2 months')}${toggle('frequency', 'yearly', 'Yearly')}</div>
    ${f.frequency !== 'monthly' ? `<div class="field"><label class="field-label" for="bf_month">${f.frequency === 'yearly' ? 'Month it comes out' : 'A month it comes out'}</label>
      <select id="bf_month" onchange="billFormRead();billFormPreview()"><option value="">Auto · from past bills</option>${BILL_MONTH_NAMES.map((m, i) => `<option value="${i + 1}" ${Number(f.dueMonth) === i + 1 ? 'selected' : ''}>${m}</option>`).join('')}</select></div>` : ''}
    <label class="field-label">Day of the month</label>
    <div class="btn-toggle-row">${toggle('dayMode', 'auto', 'Auto · from past bills')}${toggle('dayMode', 'set', 'Set a day')}</div>
    ${f.dayMode === 'set' ? `<div class="field"><input type="number" id="bf_day" min="1" max="31" inputmode="numeric" placeholder="15" value="${f.fixedDay || ''}" oninput="billFormRead()"></div>` : ''}
    <label class="field-label">Amount</label>
    <div class="btn-toggle-row">${toggle('amountMode', 'auto', 'Auto · avg of last ' + BILL_ESTIMATE_COUNT)}${toggle('amountMode', 'fixed', 'Fixed amount')}</div>
    ${f.amountMode === 'fixed' ? `<div class="field"><input type="number" id="bf_amount" step="0.01" inputmode="decimal" placeholder="95.00" value="${f.fixedAmount != null ? f.fixedAmount : ''}" oninput="billFormRead()"></div>` : ''}
    <button class="btn btn-primary" style="margin-top:6px" onclick="saveBillForm()">${editing ? 'Save changes' : 'Track this bill'}</button>
    ${existing && !isRec ? `<button class="btn" style="margin-top:10px;background:var(--red-soft);color:var(--red);border-color:var(--red)" onclick="deleteBill('${existing.id}')"><i class="ti ti-trash"></i> Stop tracking this bill</button>` : ''}
  `;
  billFormPreview();
}
function billFormRead() {
  const f = billFormDraft; if (!f) return;
  const v = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
  if (v('bf_name') !== undefined) f.name = v('bf_name');
  if (v('bf_store') !== undefined) f.storeId = v('bf_store');
  if (v('bf_cat') !== undefined) f.categoryId = v('bf_cat');
  if (v('bf_car') !== undefined) f.carKey = v('bf_car');
  if (v('bf_amin') !== undefined) f.amountMin = billNum(v('bf_amin'));
  if (v('bf_amax') !== undefined) f.amountMax = billNum(v('bf_amax'));
  if (v('bf_desc') !== undefined) f.descContains = v('bf_desc');
  if (v('bf_month') !== undefined) f.dueMonth = v('bf_month') ? Number(v('bf_month')) : null;
  if (v('bf_day') !== undefined) f.fixedDay = Math.max(0, Math.min(31, parseInt(v('bf_day'), 10) || 0)) || null;
  if (v('bf_amount') !== undefined) f.fixedAmount = v('bf_amount') === '' ? null : (parseFloat(v('bf_amount')) || 0);
}
function billFormSet(field, val) { billFormRead(); billFormDraft[field] = val; route(); }
function billFormRule(f) {
  return { recurringId: f.recurringId || null, categoryId: f.categoryId || null, storeId: f.storeId || null, carKey: f.carKey || '', amountMin: f.amountMin, amountMax: f.amountMax, descContains: f.descContains || '' };
}

// The line under the rule: what it would match, so a too-loose or too-tight rule shows
// before it's saved. Under it, when an amount range or description is set, what that
// leaves out — with a one-tap way to track the left-out entries as their own bill.
function billFormPreview() {
  const el = document.getElementById('billFormPreview');
  const lo = document.getElementById('billFormLeftOut');
  const f = billFormDraft;
  if (!el || !f) return;
  if (lo) lo.innerHTML = '';
  const rule = billFormRule(f);
  const all = window.__billFormEntries || [];
  if (!billCriteriaCount(rule) && !rule.recurringId) { el.className = 'bill-preview warn'; el.innerHTML = billHasAmountRange(rule) ? 'An amount range needs a store, a category or a car with it, or it would catch every expense at that price.' : 'Pick a store, a category or a car so this bill knows which entries are its own.'; return; }
  const matched = all.filter((e) => billMatches(rule, e));
  if (!matched.length) { el.className = 'bill-preview'; el.innerHTML = rule.recurringId ? 'No entries yet. The recurring entry adds one each time it runs — or pick a store above to count past payments.' : 'No past entries match yet. The day and amount fill in once the first one is logged — or set them below.'; }
  else {
    const stats = billStats({ frequency: f.frequency }, matched);
    const last = stats.keys.slice(-3).reverse().map((k) => fmtDate(stats.months.get(k).entries[0].date)).join(' · ');
    const perMonth = matched.length / stats.keys.length;
    el.className = 'bill-preview ok';
    el.innerHTML = `<b>Matches ${matched.length} entr${matched.length === 1 ? 'y' : 'ies'}.</b> ${billDayText(stats) ? 'Usually ' + billDayText(stats, true) + ', ' : ''}about ${billMoney(stats.avg)}. Last: ${last}.`
      + (perMonth > 1.6 ? `<br><span style="color:#7a5508">That's ${perMonth.toFixed(1)} entries a month on average — this may be catching more than one bill. Try an amount range, a car or a description.</span>` : '');
  }
  // Left out by the amount range or description.
  if (!lo || (!billHasAmountRange(rule) && !String(rule.descContains || '').trim()) || !billCriteriaCount({ ...rule, descContains: '' })) return;
  const base = { ...rule, recurringId: null, amountMin: null, amountMax: null, descContains: '' };
  const taken = window.__billFormTaken || new Set();
  const left = all.filter((e) => billRuleMatches(base, e) && !billMatches(rule, e) && !taken.has(e.id));
  if (left.length < 2) return;
  const ls = billStats({ frequency: 'monthly' }, left);
  const med = billMedian(left.map((e) => Number(e.amount)));
  lo.innerHTML = `<button type="button" class="bill-leftout" onclick="billTrackLeftOut()">Left out by the ${billHasAmountRange(rule) ? 'amount' : 'description'}: <b>${left.length} entries around ${billMoney(med)}</b>${billDayText(ls) ? ', usually ' + billDayText(ls, true) : ''}. <span>Save this bill and track them as their own ›</span></button>`;
}

// Saves this bill, then opens a new one for the entries its amount range leaves out,
// with the opposite side of the range filled in.
async function billTrackLeftOut() {
  billFormRead();
  const f = billFormDraft;
  const rule = billFormRule(f);
  const base = { ...rule, recurringId: null, amountMin: null, amountMax: null, descContains: '' };
  const taken = window.__billFormTaken || new Set();
  const left = (window.__billFormEntries || []).filter((e) => billRuleMatches(base, e) && !billMatches(rule, e) && !taken.has(e.id));
  if (!left.length) return;
  const saved = await saveBillForm({ stay: true });
  if (!saved) return;
  const amounts = left.map((e) => Number(e.amount)).sort((a, b) => a - b);
  let amountMin = null, amountMax = null;
  if (billHasAmountRange(rule)) {
    if (rule.amountMin != null && amounts[amounts.length - 1] < rule.amountMin) amountMax = Math.round((rule.amountMin - 0.01) * 100) / 100;
    else if (rule.amountMax != null && amounts[0] > rule.amountMax) amountMin = Math.round((rule.amountMax + 0.01) * 100) / 100;
    else { amountMin = Math.floor(amounts[0] * 0.8); amountMax = Math.ceil(amounts[amounts.length - 1] * 1.2); }
  }
  billEditId = null;
  billFormDraft = {
    name: (f.name || 'Bill') + ' (2)', recurringId: null,
    categoryId: f.categoryId || '', storeId: f.storeId || '', carKey: f.carKey || '',
    amountMin, amountMax, descContains: '',
    frequency: 'monthly', fixedDay: null, fixedAmount: null, dueMonth: null, dayMode: 'auto', amountMode: 'auto'
  };
  route();
}

async function saveBillForm(opts) {
  billFormRead();
  const f = billFormDraft;
  const name = (f.name || '').trim();
  const rule = billFormRule(f);
  if (!name) { alert('Give the bill a name.'); return false; }
  if (!f.recurringId && !billCriteriaCount(rule)) { alert('Pick a store, a category or a car for this bill.'); return false; }
  if (f.amountMin != null && f.amountMax != null && f.amountMin > f.amountMax) { alert('The lowest amount is higher than the highest one.'); return false; }
  if (f.dayMode === 'set' && !f.fixedDay) { alert('Enter the day of the month, or switch Day back to Auto.'); return false; }
  if (f.amountMode === 'fixed' && (f.fixedAmount == null || f.fixedAmount === '')) { alert('Enter the amount, or switch Amount back to Auto.'); return false; }
  const rec = (billEditId ? await DB.get('bills', billEditId) : null) || { id: billEditId || uid() };
  Object.assign(rec, {
    name,
    recurringId: f.recurringId || null,
    categoryId: f.categoryId || null, storeId: f.storeId || null, carKey: f.carKey || '',
    amountMin: f.amountMin != null ? f.amountMin : null, amountMax: f.amountMax != null ? f.amountMax : null,
    descContains: (f.descContains || '').trim(),
    frequency: f.frequency,
    dueMonth: f.frequency === 'monthly' ? null : (f.dueMonth || null),
    fixedDay: f.dayMode === 'set' ? f.fixedDay : null,
    fixedAmount: f.amountMode === 'fixed' ? Number(f.fixedAmount) : null
  });
  delete rec.deleted;
  await saveBillRec(rec);
  billMarkSuggestSeen();
  if (opts && opts.stay) return rec;
  billFormDraft = null;
  billEditId = null;
  openBill(rec.id);
  return rec;
}

// ---------- Suggested bills ----------

function goBillSuggest() { billSuggestDraft = null; currentTab = 'bills'; currentView = 'billSuggest'; route(); }

async function renderBillSuggest() {
  const state = await loadBillsState();
  if (!billSuggestDraft) {
    const found = billDetectSuggestions(state.entries, new Set(state.entryToBill.keys()), state.lookups, state.today);
    found.split = billDetectSplits(state.explicit, state.byBill, state.today);
    billSuggestDraft = { found, ticked: {} };
    ['split', 'monthly', 'every2', 'yearly', 'notBill'].forEach((k) => found[k].forEach((s) => { billSuggestDraft.ticked[s.key] = s.ticked; }));
  }
  const { found, ticked } = billSuggestDraft;
  const fromSince = (() => {
    const dates = state.entries.map((e) => e.date).filter(Boolean).sort();
    return dates.length ? billMonthLabel(billMonthOf(dates[0]), true) : null;
  })();
  const sub = (s) => {
    // The name already says what it is; this line says what it matches on.
    const what = (s.storeName ? 'Store: ' + s.storeName : 'Category' + (s.carsLabel ? ' + car' : '') + ' match') + (s.rangeText ? ' · ' + s.rangeText : '');
    const day = s.dayLo ? (s.dayLo === s.dayHi ? 'around the ' + billOrdinal(s.dayLo) : billOrdinal(s.dayLo) + '–' + billOrdinal(s.dayHi)) : '';
    if (s.frequency === 'yearly') return [what, 'last ' + billMonthLabel(s.lastKey, true)].filter(Boolean).join(' · ');
    return [what, day].filter(Boolean).join(' · ');
  };
  const row = (s, notBill) => `<label class="bill-row bill-check">
    <input type="checkbox" ${ticked[s.key] ? 'checked' : ''} onchange="billSuggestDraft.ticked['${s.key}']=this.checked;billSuggestCount()">
    <span class="bill-main"><span class="bill-name">${esc(s.name)}</span><span class="bill-sub">${esc(notBill ? (s.perMonth >= 2.5 ? 'About ' + Math.round(s.perMonth) + ' times a month, no set day' : 'Comes back often, no set day') : sub(s))}</span></span>
    <span class="bill-right"><span class="bill-amt ${notBill ? 'muted' : ''}">${notBill ? 'varies' : billMoney(s.expected, true)}</span></span>
  </label>`;
  const section = (label, list, notBill) => list.length ? `<p class="bill-group">${label}</p><div class="card tight bill-list">${list.map((s) => row(s, notBill)).join('')}</div>` : '';
  const recurring = state.virtual;
  const total = found.monthly.length + found.every2.length + found.yearly.length + found.notBill.length + found.split.length;
  const splitRow = (s) => {
    const day = s.dayLo ? (s.dayLo === s.dayHi ? 'around the ' + billOrdinal(s.dayLo) : billOrdinal(s.dayLo) + '–' + billOrdinal(s.dayHi)) : '';
    return `<label class="bill-row bill-check">
    <input type="checkbox" ${ticked[s.key] ? 'checked' : ''} onchange="billSuggestDraft.ticked['${s.key}']=this.checked;billSuggestCount()">
    <span class="bill-main"><span class="bill-name">${esc(s.name)}</span><span class="bill-sub">${esc([s.rangeText, day].filter(Boolean).join(' · '))}</span>
      <span class="bill-sub">Your “${esc(s.splitFrom.billName)}” bill becomes ${esc(s.splitFrom.rangeText)}</span></span>
    <span class="bill-right"><span class="bill-amt">${billMoney(s.expected, true)}</span></span>
  </label>`;
  };

  $main.innerHTML = `
    <div class="back" style="margin-bottom:14px;cursor:pointer" onclick="billMarkSuggestSeen();goBillsMain()"><i class="ti ti-arrow-left"></i> <span style="font-family:'Fraunces',serif;font-size:17px;margin-left:6px">Suggested bills</span></div>
    <div class="bill-banner">I looked through your Finance entries${fromSince ? ' since ' + fromSince : ''} for things that come back on a schedule. Tick the ones that are bills — you can change any of them later.</div>
    ${found.split.length ? `<p class="bill-group">Looks like two bills in one</p><div class="card tight bill-list">${found.split.map(splitRow).join('')}</div>` : ''}
    ${section('Monthly', found.monthly)}
    ${section('Every 2 months', found.every2)}
    ${section('Yearly', found.yearly)}
    ${recurring.length ? `<p class="bill-group">Already recurring · added for you</p><div class="card tight bill-list">${recurring.map((b) => {
      const stats = state.stats.get(b.id);
      return `<div class="bill-row"><span class="bill-icon done"><i class="ti ti-repeat"></i></span>
        <span class="bill-main"><span class="bill-name">${esc(b.name)}</span><span class="bill-sub">Recurring entry · ${BILL_FREQS[b.frequency].label.toLowerCase()}${b.fixedDay ? ' on the ' + billOrdinal(b.fixedDay) : ''}</span></span>
        <span class="bill-right"><span class="bill-amt">${billMoney(stats.expected)}</span></span></div>`;
    }).join('')}</div>` : ''}
    ${section('Repeats, but probably not a bill', found.notBill, true)}
    ${!total ? `<div class="card tight"><p class="debt-note" style="margin:6px 0">${state.explicit.length ? 'Nothing new turned up — everything that looks like a bill is already tracked.' : 'Nothing in Finance looks like a regular bill yet. You can add one from any Finance entry with “Track as a bill”.'}</p></div>` : ''}
    <button class="btn btn-primary" id="billSuggestBtn" style="margin-top:10px" onclick="saveBillSuggest()">Track bills</button>
    <button class="btn" style="margin-top:8px;background:transparent;box-shadow:none" onclick="billMarkSuggestSeen();goBillsMain()">${state.explicit.length ? 'Done' : 'Skip for now — add bills one at a time'}</button>
  `;
  billSuggestCount();
}
function billSuggestCount() {
  const btn = document.getElementById('billSuggestBtn');
  if (!btn || !billSuggestDraft) return;
  const n = Object.values(billSuggestDraft.ticked).filter(Boolean).length;
  btn.textContent = n ? `Track ${n} bill${n === 1 ? '' : 's'}` : 'Nothing ticked';
  btn.disabled = !n;
}
async function saveBillSuggest() {
  if (!billSuggestDraft) return;
  const { found, ticked } = billSuggestDraft;
  const picks = ['split', 'monthly', 'every2', 'yearly', 'notBill'].flatMap((k) => found[k] || []).filter((s) => ticked[s.key]);
  const narrowed = new Set();
  for (const s of picks) {
    // Splitting a bill you already track: narrow the existing one to its own amounts.
    if (s.splitFrom && !narrowed.has(s.splitFrom.billId)) {
      const rec = await DB.get('bills', s.splitFrom.billId);
      if (rec) { rec.amountMin = s.splitFrom.amountMin; rec.amountMax = s.splitFrom.amountMax; await saveBillRec(rec); }
      narrowed.add(s.splitFrom.billId);
    }
    await saveBillRec({
      id: uid(), name: s.name,
      categoryId: s.categoryId || null, storeId: s.storeId || null, carKey: s.carKey || '',
      amountMin: s.amountMin != null ? s.amountMin : null, amountMax: s.amountMax != null ? s.amountMax : null, descContains: '',
      frequency: s.frequency, dueMonth: null, fixedDay: null, fixedAmount: null
    });
  }
  billSuggestDraft = null;
  billMarkSuggestSeen();
  billsMonthKey = null;
  goBillsMain();
}

// Node test hook — ignored in the browser.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { billRuleMatches, billAmountClusters, billClusterRanges, billRangeText, billDetectSplits, billMatches, billEntryCarKey, billAssign, billMonthTotals, billStats, billDayRange, billDayText, billIsDueIn, billStatusIn, billNextDueKey, billClassifyGroup, billDetectSuggestions, billVirtualFromRecurring, billFreqForRecurring, billNiceName, billAddMonthsKey, billMonthsBetween };
}
