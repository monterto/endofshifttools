// ============================================
// END OF SHIFT TOOLS
//
// Two tools:
//   - Tip Breakdown: every worker. Time + cash-out numbers in, the values
//     for their spreadsheet row out (in the sheet's left-to-right order).
//   - End of Day: the last worker. Everyone's hours + tip contributions in,
//     each person's share of the pool out.
// ============================================

// ---------- Feature switches ----------
const FEATURES = {
  // "Send to End of Day" button on Tip Breakdown. Hidden because it ended up
  // unused; set to true to bring it back (the code below is kept working).
  sendToEndOfDay: false,
  // Tap the hub pig to preview the "old data" alert (for testing).
  debugOldDataTrigger: false
};

const OLD_DATA_MS = 2 * 60 * 60 * 1000; // "old" = more than 2 hours
const KEYS = {
  endOfDay: 'endOfDayData',               // server pool (original key, kept so saved data carries over)
  endOfDaySupport: 'endOfDaySupportData', // support staff pool
  eodPool: 'endOfDayPool',                // which pool is showing (sessionStorage)
  percents: 'tipCalcPreset',
  tipDraft: 'tipCalcDraft',
  lastApp: 'lastActiveApp'
};

// End of Day's two tip pools: same screen, separate data.
const POOLS = {
  server:  { key: KEYS.endOfDay,        emoji: '🍽️', name: 'Servers', noun: 'server' },
  support: { key: KEYS.endOfDaySupport, emoji: '🤝', name: 'Support', noun: 'support' }
};

// ---------- Pigs 🐷 ----------
const PIGS = ['🐽', '🐖', '🐷'];
const MONEY = ['💸', '💰', '💵'];
const CLOCKS = ['⏰', '🕐', '⏳'];
const DRINKS = ['🍹', '🍺', '🍸'];
function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

// ============================================
// SHARED HELPERS
// ============================================

function $(id) { return document.getElementById(id); }

// Remember exactly what this tab loaded. Never replace newer data from
// another tab with a stale draft, settings or pool.
const savedCopies = new Map();
const saveWarnings = new Set();

function warnOnce(key, message) {
  if (saveWarnings.has(key)) return;
  saveWarnings.add(key);
  alert(message);
}

function readJSON(key) {
  try {
    const raw = localStorage.getItem(key);
    savedCopies.set(key, raw);
    saveWarnings.delete(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    if (e instanceof SyntaxError) {
      console.warn('Ignoring unreadable saved data for', key, e);
    } else {
      savedCopies.delete(key);
      warnOnce(key, 'Cannot read saved data. Changes may not be saved on this device.');
    }
    return null;
  }
}

function saveJSON(key, value) {
  try {
    if (savedCopies.get(key) !== localStorage.getItem(key)) {
      warnOnce(key, 'Data changed in another tab. This change was not saved. Reopen the tool to see the latest numbers.');
      return false;
    }
    const raw = value === null ? null : JSON.stringify(value);
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
    savedCopies.set(key, raw);
    saveWarnings.delete(key);
    return true;
  } catch (e) {
    warnOnce(key, 'Could not save changes on this device. Copy your numbers before leaving this screen.');
    return false;
  }
}

// Both Add and Edit require a complete decimal number. Do not interpret
// a prefix such as "1" in "1,200.30" as the entire amount.
function readAmount(text) {
  const raw = text.trim();
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(Math.round(value * 100)) ? value : null;
}

const round2 = n => Math.round(n * 100) / 100;

// "$1,234.50" / "-$59.20"
function fmtMoney(n) {
  const v = round2(n);
  const abs = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '-$' : '$') + abs;
}

// "16:30" -> "4:30 PM" (in the phone's own time format)
function fmtClock(hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// 472 -> "7h 52m"
function fmtMinutes(min) {
  return Math.floor(min / 60) + 'h ' + (min % 60) + 'm';
}

function describeAge(savedAt) {
  const hours = Math.floor((Date.now() - savedAt) / 3600000);
  const days = Math.floor(hours / 24);
  const ago = hours < 1 ? 'earlier today'
    : hours < 24 ? hours + ' hour' + (hours === 1 ? '' : 's') + ' ago'
    : days + ' day' + (days === 1 ? '' : 's') + ' ago';
  const when = new Date(savedAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return 'From ' + ago + ' (' + when + ')';
}

// End of Day entries are {value, auto} objects (very old saves stored bare
// numbers). `entry.value || entry` was used before, which broke on $0.00.
function entryValue(entry) {
  if (entry && typeof entry === 'object') return Number(entry.value) || 0;
  return Number(entry) || 0;
}

function sumEntries(entries) {
  return (entries || []).reduce(function(sum, e) { return sum + entryValue(e); }, 0);
}

// Used by the (hidden) Send to End of Day feature.
function appendToEndOfDay(hours, tips) {
  const data = readJSON(KEYS.endOfDay) || {};
  if (!data.sessionStartTime) data.sessionStartTime = Date.now();
  if (!Array.isArray(data.hoursEntries)) data.hoursEntries = [];
  if (!Array.isArray(data.tipsEntries)) data.tipsEntries = [];
  if (hours > 0) data.hoursEntries.push({ value: hours, auto: true });
  if (tips > 0) data.tipsEntries.push({ value: round2(tips), auto: true });
  data.totalHours = sumEntries(data.hoursEntries);
  data.totalTips = sumEntries(data.tipsEntries);
  return saveJSON(KEYS.endOfDay, data);
}

// Split a pool across people by hours, in whole cents, so the shares always
// add up to the pool exactly. Each share is first rounded DOWN to the cent;
// the leftover cents go to the shares that were rounded down the most
// (ties: more hours first, then earlier row). Returns null per row when
// there's nothing to split.
function splitPoolByHours(pool, hoursList) {
  // Integer hundredths of an hour keep mathematically equal remainders tied.
  const units = hoursList.map(function(h) { return Math.round(h * 100); });
  const total = units.reduce(function(a, h) { return a + h; }, 0);
  if (total <= 0 || !(pool > 0)) return hoursList.map(function() { return null; });
  const poolCents = Math.round(pool * 100);
  const cents = [];
  const order = units.map(function(h, i) {
    const numerator = poolCents * h;
    cents.push(Math.floor(numerator / total));
    return { i, h, remainder: numerator % total };
  });
  order.sort(function(a, b) { return b.remainder - a.remainder || b.h - a.h || a.i - b.i; });
  const leftover = poolCents - cents.reduce(function(a, c) { return a + c; }, 0);
  for (let k = 0; k < leftover; k++) cents[order[k].i]++;
  return cents.map(function(c) { return c / 100; });
}

// ---------- Modals: one behavior for every pop-up ----------
function openModal(modal) { modal.classList.add('show'); }
function closeModal(modal) { if (modal) modal.classList.remove('show'); }

// Backdrop tap and any [data-close] button close the modal they're in.
function wireModals(root) {
  root.querySelectorAll('.modal').forEach(function(modal) {
    modal.addEventListener('click', function(e) { if (e.target === modal) closeModal(modal); });
  });
  root.querySelectorAll('[data-close]').forEach(function(btn) {
    btn.addEventListener('click', function() { closeModal(btn.closest('.modal')); });
  });
}

// Shared markup for a tool's ⓘ help pop-up.
function helpModalHTML(id, items, formula) {
  return '' +
    '<div class="modal" id="' + id + '" role="dialog" aria-modal="true">' +
    '  <div class="modal-card">' +
    '    <div class="modal-header">' +
    '      <span class="modal-title">Field explanations</span>' +
    '      <button class="icon-btn plain" type="button" data-close aria-label="Close">✕</button>' +
    '    </div>' +
    '    <ul class="help-list">' +
    items.map(function(it) { return '<li><strong>' + it[0] + '</strong>' + it[1] + '</li>'; }).join('') +
    '    </ul>' +
    (formula ? '<div class="help-formula">' + formula + '</div>' : '') +
    '  </div>' +
    '</div>';
}

// Shared markup for an "old data" alert.
function alertHTML(id, title, textId, keepId, clearId) {
  return '' +
    '<div class="alert" id="' + id + '" role="alert">' +
    '  <div class="alert-icon">⚠️</div>' +
    '  <div class="alert-text"><strong>' + title + '</strong><p id="' + textId + '"></p></div>' +
    '  <div class="alert-actions">' +
    '    <button class="btn btn-secondary" id="' + keepId + '" type="button">Keep</button>' +
    '    <button class="btn btn-danger" id="' + clearId + '" type="button">Clear</button>' +
    '  </div>' +
    '</div>';
}

// ============================================
// HUB
// ============================================

// Start time of the oldest saved End of Day pool (servers or support), or 0.
function oldestEndOfDayStart() {
  return Object.keys(POOLS).reduce(function(oldest, id) {
    const data = readJSON(POOLS[id].key);
    const t = data && data.sessionStartTime;
    return t && (!oldest || t < oldest) ? t : oldest;
  }, 0);
}

function checkForOldData() {
  const start = oldestEndOfDayStart();
  const old = start && Date.now() - start > OLD_DATA_MS;
  if (old) showOldDataAlert(start);
  else $('clearDataAlert').classList.remove('show');
  return old;
}

function showOldDataAlert(savedAt) {
  $('dataAgeText').textContent = describeAge(savedAt) + ' and still saved';
  $('clearDataAlert').classList.add('show');
}

document.addEventListener('DOMContentLoaded', function() {
  checkForOldData();
  wireModals(document.getElementById('hubView'));

  if (FEATURES.debugOldDataTrigger) {
    const pig = $('hubEmoji');
    pig.classList.add('debug-enabled');
    pig.addEventListener('click', function() {
      showOldDataAlert(oldestEndOfDayStart() || Date.now() - 3 * 3600000);
    });
  }

  $('tipCalcCard').addEventListener('click', function() { loadApp('tipcalc'); });
  $('endOfDayCard').addEventListener('click', function() { loadApp('endofday'); });
  $('backBtn').addEventListener('click', backToHub);
  $('infoBtn').addEventListener('click', function() { openModal($('infoModal')); });

  $('keepDataBtn').addEventListener('click', function() { $('clearDataAlert').classList.remove('show'); });
  $('clearDataBtn').addEventListener('click', function() {
    // If either pool has changed since the warning appeared, refresh the
    // warning first so an obsolete Clear cannot erase a new shift.
    const keys = Object.values(POOLS).map(p => p.key);
    const before = keys.map(key => savedCopies.get(key));
    if (!checkForOldData() || keys.some((key, i) => savedCopies.get(key) !== before[i])) return;
    keys.every(key => saveJSON(key, null));
    checkForOldData();
  });

  // Reopen the tool that was open last ("hourscalc" was merged into Tip Breakdown).
  let lastApp = null;
  try { lastApp = localStorage.getItem(KEYS.lastApp); } catch (e) { /* ignore */ }
  if (lastApp === 'hourscalc') lastApp = 'tipcalc';
  if (lastApp === 'tipcalc' || lastApp === 'endofday') {
    history.pushState({ app: 'hub' }, '', '');
    loadApp(lastApp);
  }
});

// ============================================
// NAVIGATION
// ============================================

function loadApp(appName) {
  $('hubView').style.display = 'none';
  $('appView').classList.add('active');
  $('appView').removeAttribute('data-pool');   // End of Day sets it again
  try { localStorage.setItem(KEYS.lastApp, appName); } catch (e) { /* ignore */ }
  history.pushState({ app: appName }, '', '');
  window.scrollTo(0, 0);

  const container = $('appContainer');
  if (appName === 'tipcalc') {
    $('currentAppTitle').textContent = 'Tip Breakdown';
    container.innerHTML = getTipCalcHTML();
    initTipCalc();
  } else if (appName === 'endofday') {
    $('currentAppTitle').textContent = 'End of Day';
    container.innerHTML = getEndOfDayHTML();
    initEndOfDay();
  }
  wireModals(container);
}

function showHub() {
  $('appView').classList.remove('active');
  $('appView').removeAttribute('data-pool');
  $('hubView').style.display = 'flex';
  $('appContainer').innerHTML = '';
  try { localStorage.removeItem(KEYS.lastApp); } catch (e) { /* navigation only */ }
  checkForOldData();
}

// The ← button shows the hub right away, then steps browser history back so
// the phone's back button stays in sync. That history step arrives a moment
// later as a "popstate" — if you'd already opened another tool by then, it
// would close it. So the one popstate our own ← causes is ignored.
let ignoreNextPopstate = false;

function backToHub() {
  showHub();
  if (history.state && history.state.app) {
    ignoreNextPopstate = true;
    history.back();
  }
}

// Phone/browser back button returns to the hub.
window.addEventListener('popstate', function() {
  if (ignoreNextPopstate) {
    ignoreNextPopstate = false;
    return;
  }
  if ($('appView').classList.contains('active')) showHub();
});

// ============================================
// TIP BREAKDOWN (time + tips, for every worker)
// ============================================

function getTipCalcHTML() {
  return '' +
    alertHTML('tipDraftAlert', 'Old numbers', 'tipDraftAge', 'tipDraftKeepBtn', 'tipDraftClearBtn') +

    '<section class="card">' +
    '  <span class="card-label">Time</span>' +
    '  <div class="grid-2">' +
    '    <label class="field"><span class="field-label">Start</span><input class="input" id="start" type="time"></label>' +
    '    <label class="field"><span class="field-label">End</span><input class="input" id="end" type="time"></label>' +
    '  </div>' +
    '</section>' +

    '<section class="card">' +
    '  <span class="card-label">From your cash-out</span>' +
    '  <div class="grid-2">' +
    '    <label class="field"><span class="field-label">Owed tips</span><input class="input" id="owed" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00"></label>' +
    '    <label class="field"><span class="field-label">Net sales</span><input class="input" id="sales" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00"></label>' +
    '  </div>' +
    // Cash tips: hidden behind a "+" button because it's usually empty.
    '  <label class="field reveal-field" id="cashField" hidden><span class="field-label">Cash tips</span>' +
    '    <input class="input" id="cash" type="number" step="0.01" min="0" inputmode="decimal" placeholder="0.00"></label>' +
    '  <div class="chip-row">' +
    '    <button class="chip" id="openPartyModalBtn" type="button">+ Large party</button>' +
    '    <button class="chip" id="addCashBtn" type="button">+ Cash tips</button>' +
    '  </div>' +
    '</section>' +

    '<div class="notice notice-danger" id="warningBox">⚠️ Tip contribution is negative. Check Owed tips and Net sales.</div>' +

    '<section class="card">' +
    '  <div class="card-label-row">' +
    '    <span class="card-label">Tip sheet</span>' +
    '    <button class="btn btn-ghost btn-sm" id="openPercentModalBtn" type="button">Edit %</button>' +
    '  </div>' +
    '  <div class="rows">' +
    '    <div class="row row-time"><span class="row-label">Start – End</span><span class="row-value" id="outTimes"></span></div>' +
    '    <div class="row row-time"><span class="row-label">Hours<small id="outHoursDetail"></small></span><span class="row-value" id="outHours"></span></div>' +
    '    <div class="row row-sales"><span class="row-label">Net sales</span><span class="row-value" id="outSales"></span></div>' +
    '    <div class="row row-tipout"><span class="row-label">BoH tips <small id="bohPercentDisplay">5%</small></span><span class="row-value" id="boh"></span></div>' +
    '    <div class="row row-tipout"><span class="row-label">FoH tips <small id="fohPercentDisplay">3%</small></span><span class="row-value" id="foh"></span></div>' +
    '    <div class="row row-optional" id="partyRow"><span class="row-label">Large party tip-out <small id="partyPercentDisplay"></small></span><span class="row-value" id="outParty"></span></div>' +
    '    <div class="row row-optional" id="cashRow"><span class="row-label">Cash tips</span><span class="row-value" id="outCash"></span></div>' +
    '    <div class="row row-total" id="tipsOutput"><span class="row-label">Tip contribution</span><span class="row-value" id="tips"></span></div>' +
    '  </div>' +
    '</section>' +

    (FEATURES.sendToEndOfDay
      ? '<button class="btn btn-primary btn-block" id="saveToEndOfDay" type="button">→ Send to End of Day</button>'
      : '') +
    '<button class="btn btn-danger-outline btn-block" id="clearBtn" type="button">🗑️ Clear all</button>' +
    '<div class="pigs" id="pigDisplay" aria-hidden="true"></div>' +

    // Large party pop-up
    '<div class="modal" id="partyModal" role="dialog" aria-modal="true">' +
    '  <div class="modal-card">' +
    '    <div class="modal-header">' +
    '      <span class="modal-title">Large parties</span>' +
    '      <button class="btn btn-primary btn-sm" type="button" data-close>Done</button>' +
    '    </div>' +
    '    <div id="partyContainer"></div>' +
    '    <button class="btn btn-secondary btn-block" id="addPartyBtn" type="button">+ Add party</button>' +
    '  </div>' +
    '</div>' +

    // Percent pop-up
    '<div class="modal" id="percentModal" role="dialog" aria-modal="true">' +
    '  <div class="modal-card">' +
    '    <div class="modal-header">' +
    '      <span class="modal-title">Tip-out percentages</span>' +
    '      <button class="icon-btn plain" type="button" data-close aria-label="Cancel">✕</button>' +
    '    </div>' +
    '    <label class="field"><span class="field-label">Back of House %</span><input class="input" type="number" id="bohPercentEdit" step="0.01" min="0" inputmode="decimal" placeholder="5"></label>' +
    '    <label class="field"><span class="field-label">Front of House support %</span><input class="input" type="number" id="fohPercentEdit" step="0.01" min="0" inputmode="decimal" placeholder="3"></label>' +
    '    <div class="card-label-row" style="margin-top:1rem">' +
    '      <strong id="partyRateLabel"></strong>' +
    '      <button class="btn btn-ghost btn-sm" id="changePartyRate" type="button" aria-expanded="false" aria-controls="partyRateField">Change rate</button>' +
    '    </div>' +
    '    <label class="field" id="partyRateField" hidden><span class="field-label">New large-party %</span>' +
    '      <input class="input" type="number" id="partyPercentEdit" step="0.01" min="0" inputmode="decimal">' +
    '      <span class="card-note">Applies to this shift and future shifts. You will confirm the change separately.</span></label>' +
    '    <div class="modal-actions">' +
    '      <button class="btn btn-secondary" id="resetPercentsBtn" type="button">Reset BoH/FoH</button>' +
    '      <button class="btn btn-primary" id="savePercentsBtn" type="button">Save</button>' +
    '    </div>' +
    '  </div>' +
    '</div>' +

    helpModalHTML('tipCalcInfoModal', [
      ['Start / End', 'When your shift began and ended. Overnight shifts work.'],
      ['Owed tips', 'Total tips owed, near the top of your cash-out.'],
      ['Net sales', 'Total net sales, further down your cash-out.'],
      ['+ Large party', 'Usually left empty. Headcount × $/head × the large-party rate shown on your sheet (default 1%).'],
      ['+ Cash tips', 'Usually left empty. Cash tips aren\'t in Toast\'s owed number, so enter them here; they\'re added to your tip contribution like card tips.'],
      ['Edit %', 'Change BoH and FoH. To change the large-party percentage, tap Change rate, then Save and confirm.'],
      ['Tip sheet', 'The rows follow the column order on the tip sheet.'],
      ['Hours', 'Time from Start to End, rounded DOWN to the quarter hour.'],
      ['Saved numbers', 'What you type is kept if you leave this screen. If it\'s more than 2 hours old you\'ll see a warning with a Clear button; 🗑️ Clear all wipes it any time.']
    ], 'Tip contribution = Owed tips − BoH − FoH − Large party + Cash tips<br>Hours = End − Start, rounded down to 0.25');
}

function initTipCalc() {
  const DEFAULT_BOH = 5;
  const DEFAULT_FOH = 3;
  const DEFAULT_COST_PER_HEAD = 65;

  const startInput = $('start');
  const endInput = $('end');
  const owed = $('owed');
  const sales = $('sales');
  const cash = $('cash');
  const cashField = $('cashField');
  const addCashBtn = $('addCashBtn');
  const partyContainer = $('partyContainer');
  const partyChip = $('openPartyModalBtn');
  const partyModal = $('partyModal');
  const percentModal = $('percentModal');
  const bohPercentEdit = $('bohPercentEdit');
  const fohPercentEdit = $('fohPercentEdit');
  const draftAlert = $('tipDraftAlert');

  let largeParties = [];
  let bohPercent = DEFAULT_BOH;
  let fohPercent = DEFAULT_FOH;
  let partyPercent = 1;
  const partyPercentEdit = $('partyPercentEdit');
  const partyRateField = $('partyRateField');
  let currentTipValue = 0;
  let currentHours = 0;

  $('pigDisplay').textContent = pick(PIGS) + pick(MONEY.concat(CLOCKS));

  // ---------- Hours ----------
  // Plain minute arithmetic, wrapping past midnight. (Building real Date
  // objects made overnight shifts an hour off on daylight-saving nights.)
  function computeHours() {
    if (!startInput.value || !endInput.value) return null;
    const s = startInput.value.split(':').map(Number);
    const e = endInput.value.split(':').map(Number);
    const worked = ((e[0] * 60 + e[1]) - (s[0] * 60 + s[1]) + 1440) % 1440;
    // Company policy: always round DOWN to the quarter hour.
    // (No break field: shifts are short enough that it was never used.)
    return { worked: worked, rounded: Math.floor(worked / 15) / 4 };
  }

  // ---------- Large parties ----------
  // Calculate each displayed deduction in cents, then use exactly those
  // cents for the contribution. Rates are entered in hundredths of a percent.
  function deductionCents(baseCents, percent) {
    return Math.round(baseCents * Math.round(percent * 100) / 10000);
  }

  function validParty(p) {
    return Number.isSafeInteger(p.headcount) && p.headcount >= 0 &&
      Number.isFinite(p.costPerHead) && readAmount(String(p.costPerHead)) !== null;
  }

  function partyDeductionCents(p) {
    return deductionCents(p.headcount * Math.round(p.costPerHead * 100), partyPercent);
  }

  function partyTotalCents() {
    return largeParties.reduce(function(sum, p) { return sum + partyDeductionCents(p); }, 0);
  }

  function partyCalcText(p) {
    if (!validParty(p)) return 'Enter a whole headcount and a non-negative price with up to two decimals.';
    return p.headcount + ' × ' + fmtMoney(p.costPerHead) + ' × ' + partyPercent + '% = ' + fmtMoney(partyDeductionCents(p) / 100);
  }

  // Updates the formula lines and the chip WITHOUT touching the input boxes
  // (rebuilding them on every keystroke used to throw away focus).
  function updatePartyTotals() {
    partyContainer.querySelectorAll('.party-calc').forEach(function(line) {
      const p = largeParties[parseInt(line.getAttribute('data-index'), 10)];
      if (p) line.textContent = partyCalcText(p);
    });
    if (!largeParties.every(validParty)) {
      partyChip.textContent = 'Check large party · edit';
      partyChip.classList.add('has-value');
      return;
    }
    const total = partyTotalCents() / 100;
    const count = largeParties.filter(function(p) { return p.headcount > 0; }).length;
    partyChip.textContent = count > 0
      ? 'Large party: ' + fmtMoney(total) + (count > 1 ? ' (' + count + ')' : '') + ' · edit'
      : '+ Large party';
    partyChip.classList.toggle('has-value', count > 0);
  }

  // Full rebuild: only when parties are added or removed.
  function renderParties() {
    partyContainer.innerHTML = largeParties.map(function(p, i) {
      return '' +
        '<div class="party-row">' +
        '  <label class="field"><span class="field-label">Headcount</span>' +
        '    <input class="input party-headcount" type="number" min="0" inputmode="numeric" placeholder="0" data-index="' + i + '" value="' + (p.headcount || '') + '"></label>' +
        '  <label class="field"><span class="field-label">$ / head</span>' +
        '    <input class="input party-cost" type="number" step="0.01" min="0" inputmode="decimal" placeholder="' + DEFAULT_COST_PER_HEAD + '" data-index="' + i + '" value="' + (p.costPerHead ?? '') + '"></label>' +
        '  <button class="btn btn-danger-outline party-remove" type="button" data-index="' + i + '" aria-label="Remove party">✕</button>' +
        '</div>' +
        '<div class="party-calc" data-index="' + i + '">' + partyCalcText(p) + '</div>';
    }).join('') || '<p class="empty-state">No large parties</p>';

    partyContainer.querySelectorAll('.party-headcount').forEach(function(input) {
      input.addEventListener('input', function() {
        const count = this.validity.badInput ? NaN : Number(this.value);
        largeParties[Number(this.dataset.index)].headcount = count;
        this.classList.toggle('error', !Number.isSafeInteger(count) || count < 0);
        onChange();
      });
    });
    partyContainer.querySelectorAll('.party-cost').forEach(function(input) {
      input.addEventListener('input', function() {
        // Blank means the default price — but the box is left alone while you type.
        const cost = this.validity.badInput ? NaN : (this.value === '' ? DEFAULT_COST_PER_HEAD : Number(this.value));
        largeParties[Number(this.dataset.index)].costPerHead = cost;
        this.classList.toggle('error', readAmount(String(cost)) === null);
        onChange();
      });
      input.addEventListener('change', function() {
        if (this.value === '' && !this.validity.badInput) this.value = DEFAULT_COST_PER_HEAD;
      });
    });
    partyContainer.querySelectorAll('.party-remove').forEach(function(btn) {
      btn.addEventListener('click', function() {
        largeParties.splice(parseInt(this.getAttribute('data-index'), 10), 1);
        renderParties();
        onChange();
      });
    });
    updatePartyTotals();
  }

  $('addPartyBtn').addEventListener('click', function() {
    largeParties.push({ headcount: 0, costPerHead: DEFAULT_COST_PER_HEAD });
    renderParties();
    const boxes = partyContainer.querySelectorAll('.party-headcount');
    if (boxes.length) boxes[boxes.length - 1].focus();
  });

  partyChip.addEventListener('click', function() {
    if (largeParties.length === 0) {
      largeParties.push({ headcount: 0, costPerHead: DEFAULT_COST_PER_HEAD });
      renderParties();
    }
    openModal(partyModal);
    const firstEmpty = [...partyContainer.querySelectorAll('.party-headcount')].find(function(i) { return !i.value; });
    if (firstEmpty) firstEmpty.focus();
  });

  // ---------- Cash tips ----------
  // Cash tips aren't part of Toast's owed number, so they're entered here and
  // added to the tip contribution just like card tips. The field stays out of
  // the way (behind "+ Cash tips") unless it has a value.
  function showCashField(show) {
    cashField.hidden = !show;
    addCashBtn.hidden = show;
  }

  addCashBtn.addEventListener('click', function() {
    showCashField(true);
    cash.focus();
  });

  cash.addEventListener('blur', function() {
    if (cash.value === '') showCashField(false);
  });

  // ---------- Percentages ----------
  function showPercents() {
    $('bohPercentDisplay').textContent = bohPercent + '%';
    $('fohPercentDisplay').textContent = fohPercent + '%';
    $('partyPercentDisplay').textContent = partyPercent + '%';
    $('partyRateLabel').textContent = 'Large party · ' + partyPercent + '%';
    updatePartyTotals();
  }

  function loadPercents() {
    const preset = readJSON(KEYS.percents);
    if (preset && Number.isFinite(preset.boh) && Number.isFinite(preset.foh)) {
      bohPercent = preset.boh;
      fohPercent = preset.foh;
      if (Number.isFinite(preset.party) && preset.party >= 0) partyPercent = preset.party;
    } else {
      bohPercent = DEFAULT_BOH;
      fohPercent = DEFAULT_FOH;
    }
    showPercents();
  }

  function editPartyRate(editing) {
    partyRateField.hidden = !editing;
    partyPercentEdit.value = partyPercent;
    $('changePartyRate').textContent = editing ? 'Cancel change' : 'Change rate';
    $('changePartyRate').setAttribute('aria-expanded', String(editing));
    if (editing) partyPercentEdit.focus();
  }

  $('changePartyRate').addEventListener('click', function() {
    editPartyRate(partyRateField.hidden);
  });

  $('openPercentModalBtn').addEventListener('click', function() {
    bohPercentEdit.value = bohPercent;
    fohPercentEdit.value = fohPercent;
    editPartyRate(false);
    openModal(percentModal);
  });

  function savePercents(boh, foh, party) {
    if (!saveJSON(KEYS.percents, { boh, foh, party })) return false;
    bohPercent = boh;
    fohPercent = foh;
    partyPercent = party;
    showPercents();
    update();
    return true;
  }

  $('savePercentsBtn').addEventListener('click', function() {
    const newBoh = readAmount(bohPercentEdit.value);
    const newFoh = readAmount(fohPercentEdit.value);
    const newParty = partyRateField.hidden ? partyPercent : readAmount(partyPercentEdit.value);
    if ([newBoh, newFoh, newParty].includes(null)) {
      alert('Enter percentages of 0 or greater with up to two decimal places.');
      return;
    }
    if (!confirm('Save Back of House at ' + newBoh + '% and Support at ' + newFoh + '%?')) return;
    if (newParty !== partyPercent && !confirm('Change the large-party rate from ' + partyPercent + '% to ' + newParty + '% for this and future shifts?')) return;
    if (savePercents(newBoh, newFoh, newParty)) closeModal(percentModal);
  });

  $('resetPercentsBtn').addEventListener('click', function() {
    if (!confirm('Reset Back of House to ' + DEFAULT_BOH + '% and Support to ' + DEFAULT_FOH + '%? The large-party rate will stay at ' + partyPercent + '%.')) return;
    if (savePercents(DEFAULT_BOH, DEFAULT_FOH, partyPercent)) {
      bohPercentEdit.value = bohPercent;
      fohPercentEdit.value = fohPercent;
      editPartyRate(false);
    }
  });

  // ---------- Results ("Tip sheet") ----------
  function setValue(id, text) {
    const node = $(id);
    node.textContent = text || '–';
    node.classList.toggle('empty', !text);
  }

  function isValidMoney(input) {
    const ok = !input.validity.badInput && (!input.value || readAmount(input.value) !== null);
    input.classList.toggle('error', !ok);
    return ok;
  }

  function update() {
    // Time
    setValue('outTimes', (startInput.value || endInput.value)
      ? (fmtClock(startInput.value) || '?') + ' – ' + (fmtClock(endInput.value) || '?')
      : '');
    const h = computeHours();
    currentHours = h ? h.rounded : 0;
    setValue('outHours', h ? h.rounded.toFixed(2) : '');
    $('outHoursDetail').textContent = h
      ? fmtMinutes(h.worked) + ' worked'
      : '';

    // Keep blank rows thin and aligned with the sheet. An entered zero is still a value.
    const hasParty = largeParties.some(p => p.headcount > 0);
    const hasCash = cash.value !== '';
    $('partyRow').classList.toggle('compact', !hasParty);
    $('cashRow').classList.toggle('compact', !hasCash);

    // Money
    const moneyOk = [isValidMoney(owed), isValidMoney(sales), isValidMoney(cash)].every(Boolean);
    if (!moneyOk || !largeParties.every(validParty)) {
      // Don't show or send numbers built from an invalid entry.
      currentTipValue = 0;
      ['outSales', 'boh', 'foh', 'outParty', 'outCash', 'tips'].forEach(function(id) { setValue(id, ''); });
      $('warningBox').classList.remove('show');
      $('tipsOutput').classList.remove('negative');
      return;
    }

    const salesCents = Math.round(Number(sales.value) * 100);
    const cashCents = Math.round(Number(cash.value) * 100);
    const bohCents = deductionCents(salesCents, bohPercent);
    const fohCents = deductionCents(salesCents, fohPercent);
    const partyCents = partyTotalCents();
    const tips = (Math.round(Number(owed.value) * 100) - bohCents - fohCents - partyCents + cashCents) / 100;
    const hasMoney = owed.value !== '' || sales.value !== '' || hasCash || hasParty;

    setValue('outSales', sales.value !== '' ? fmtMoney(salesCents / 100) : '');
    setValue('boh', sales.value !== '' ? fmtMoney(bohCents / 100) : '');
    setValue('foh', sales.value !== '' ? fmtMoney(fohCents / 100) : '');
    setValue('outParty', hasParty ? fmtMoney(partyCents / 100) : '');
    setValue('outCash', hasCash ? fmtMoney(cashCents / 100) : '');
    setValue('tips', hasMoney ? fmtMoney(tips) : '');

    currentTipValue = hasMoney ? tips : 0;
    const negative = hasMoney && round2(tips) < 0;
    $('warningBox').classList.toggle('show', negative);
    $('tipsOutput').classList.toggle('negative', negative);
  }

  // ---------- Saved draft ----------
  // What you type is kept, so leaving the tool or a page reload doesn't wipe
  // it mid-shift. Anything older than 2 hours gets the "Old numbers" banner.
  let unconfirmedDraftTime = null;
  function saveDraft() {
    // Keep invalid rows visible for correction, even after a reload.
    const parties = largeParties.filter(p => p.headcount !== 0 || !validParty(p));
    const anything = startInput.value || endInput.value || owed.value || sales.value || cash.value || parties.length;
    if (!anything) {
      return saveJSON(KEYS.tipDraft, null);
    }
    return saveJSON(KEYS.tipDraft, {
      start: startInput.value, end: endInput.value,
      owed: owed.value, sales: sales.value, cash: cash.value, parties: parties,
      savedAt: unconfirmedDraftTime ?? Date.now()
    });
    // The banner stays up while you type: editing one field shouldn't hide
    // the warning that the OTHER fields are old. Only Keep / Clear dismiss it.
  }

  function restoreDraft() {
    const d = readJSON(KEYS.tipDraft);
    if (!d) return;
    startInput.value = d.start || '';
    endInput.value = d.end || '';
    owed.value = d.owed || '';
    sales.value = d.sales || '';
    cash.value = d.cash || '';
    showCashField(!!cash.value);
    largeParties = Array.isArray(d.parties) ? d.parties.filter(Boolean).map(function(p) {
      return {
        headcount: p.headcount === null ? null : Number(p.headcount ?? 0),
        costPerHead: p.costPerHead === null ? null : Number(p.costPerHead ?? DEFAULT_COST_PER_HEAD)
      };
    }) : [];
    if (d.savedAt && Date.now() - d.savedAt > OLD_DATA_MS) {
      unconfirmedDraftTime = d.savedAt;
      $('tipDraftAge').textContent = describeAge(d.savedAt);
      draftAlert.classList.add('show');
    }
  }

  // Clears every typed number (and the saved copy). Percentages are a
  // separate setting and stay as they are.
  function clearAll() {
    if (!saveJSON(KEYS.tipDraft, null)) return;
    unconfirmedDraftTime = null;
    [startInput, endInput, owed, sales, cash].forEach(function(i) { i.value = ''; i.classList.remove('error'); });
    showCashField(false);
    largeParties = [];
    renderParties();
    draftAlert.classList.remove('show');
    update();
  }

  function onChange() {
    update();
    updatePartyTotals();
    saveDraft();
  }

  [startInput, endInput, owed, sales, cash].forEach(function(input) {
    input.addEventListener('input', onChange);
    input.addEventListener('change', onChange); // some phones only fire "change" for time pickers
  });

  $('clearBtn').addEventListener('click', clearAll);
  $('tipDraftClearBtn').addEventListener('click', clearAll);
  $('tipDraftKeepBtn').addEventListener('click', function() {
    const previousTime = unconfirmedDraftTime;
    unconfirmedDraftTime = null;
    if (!saveDraft()) {
      unconfirmedDraftTime = previousTime;
      return;
    }
    draftAlert.classList.remove('show');
  });

  // ---------- Send to End of Day (hidden unless FEATURES.sendToEndOfDay) ----------
  const sendBtn = $('saveToEndOfDay');
  if (sendBtn) {
    sendBtn.addEventListener('click', function() {
      if (sendBtn.disabled) return; // no double entries from a double-tap
      if (currentHours <= 0 && currentTipValue <= 0) {
        sendBtn.textContent = '⚠️ Nothing to send yet';
        setTimeout(function() { sendBtn.textContent = '→ Send to End of Day'; }, 2000);
        return;
      }
      if (!appendToEndOfDay(currentHours, currentTipValue)) return;
      sendBtn.disabled = true;
      sendBtn.classList.add('done');
      sendBtn.textContent = '✓ Sent to End of Day';
      setTimeout(function() {
        sendBtn.disabled = false;
        sendBtn.classList.remove('done');
        sendBtn.textContent = '→ Send to End of Day';
      }, 2000);
    });
  }

  // ---------- Help ----------
  $('appInfoBtn').onclick = function() { openModal($('tipCalcInfoModal')); };

  // ---------- Start ----------
  restoreDraft();   // before the first calculation
  loadPercents();
  renderParties();
  update();
}

// ============================================
// END OF DAY (tip pool, for the last worker)
// ============================================

// Each "Add" box is its own little form, for fast entry straight off the
// sheet: type 4, Enter, 5, Enter, 3, Enter. Being alone in its form (plus
// enterkeyhint) makes the phone keyboard show an Enter key that adds the
// number, instead of a "Next" key that jumps to the other box.
function addFormHTML(formId, inputId, statusId, label) {
  return '' +
    '<form class="field" id="' + formId + '" novalidate>' +
    '  <div class="field-label-row"><label class="field-label" for="' + inputId + '">' + label + '</label>' +
    '    <span class="field-status" id="' + statusId + '" aria-live="polite"></span></div>' +
    '  <div class="input-row">' +
    '    <input class="input" type="number" id="' + inputId + '" placeholder="0.00" step="0.01" min="0" inputmode="decimal" enterkeyhint="enter" autocomplete="off">' +
    '    <button class="btn btn-primary" type="submit">Add</button>' +
    '  </div>' +
    '</form>';
}

function getEndOfDayHTML() {
  return '' +
    // The screen is tinted by #appView's data-pool (see showPool):
    // blue for servers, purple for support.
    '<div class="eod" id="eodRoot">' +

    // Which pool you're working on. Same screen and tools for both; each
    // pool keeps its own hours and tips. (BoH is worked out by their own
    // staff, so it doesn't need one.)
    '<div class="segmented" role="tablist" aria-label="Whose tips">' +
    Object.keys(POOLS).map(function(id) {
      return '<button type="button" role="tab" id="poolTab-' + id + '" data-pool="' + id + '" aria-selected="false">' +
        '<span aria-hidden="true">' + POOLS[id].emoji + '</span> ' + POOLS[id].name + '</button>';
    }).join('') +
    '</div>' +

    '<section class="card">' +
    addFormHTML('hoursForm', 'hoursInput', 'hoursStatus', 'Add hours') +
    addFormHTML('tipsForm', 'tipsInput', 'tipsStatus', 'Add tip contribution') +
    '</section>' +

    // Same order as the totals on the spreadsheet: tips, then hours.
    '<section class="stats">' +
    '  <div class="stat"><span class="stat-label">Tip pool</span><span class="stat-value" id="totalTips">$0.00</span></div>' +
    '  <div class="stat"><span class="stat-label">Total hours</span><span class="stat-value" id="totalHours">0.00</span></div>' +
    '  <div class="stat accent"><span class="stat-label">Per hour</span><span class="stat-value" id="hourlyRate">$0.00</span></div>' +
    '</section>' +

    '<button class="btn btn-secondary btn-block" id="sharesBtn" type="button">💵 See tip breakdown</button>' +

    '<section class="card">' +
    '  <div class="card-label-row"><span class="card-label">Hours</span><span class="count" id="hoursCount">0 entries</span></div>' +
    '  <div class="rows" id="hoursList"></div>' +
    '</section>' +

    '<section class="card">' +
    '  <div class="card-label-row"><span class="card-label">Tip contributions</span><span class="count" id="tipsCount">0 entries</span></div>' +
    '  <div class="rows" id="tipsList"></div>' +
    '</section>' +

    '<button class="btn btn-secondary btn-block" id="undoBtn" type="button" style="display:none">↶ Undo last delete</button>' +
    '<button class="btn btn-danger-outline btn-block" id="resetBtn" type="button">🗑️ Clear data</button>' +
    '<div class="pigs" id="pigDisplay" aria-hidden="true"></div>' +

    // Each person's share: tucked into a pop-up, since it's only checked
    // when someone asks what they made.
    '<div class="modal" id="sharesModal" role="dialog" aria-modal="true" aria-labelledby="sharesTitle">' +
    '  <div class="modal-card">' +
    '    <div class="modal-header">' +
    '      <span class="modal-title" id="sharesTitle">Tip breakdown</span>' +
    '      <button class="icon-btn plain" type="button" data-close aria-label="Close">✕</button>' +
    '    </div>' +
    '    <div class="rows" id="sharesList"></div>' +
    '    <p class="card-note" id="shareNote"></p>' +
    '  </div>' +
    '</div>' +

    helpModalHTML('eodInfoModal', [
      [POOLS.server.emoji + ' Servers / ' + POOLS.support.emoji + ' Support', 'Two separate tip pools, each with its own hours and tips. Switch between them at the top; support is shown in purple so you can tell at a glance.'],
      ['Add hours', 'Each person\'s hours from the sheet, in row order. Press Enter (or Add) and the box clears, ready for the next number.'],
      ['Add tip contribution', 'Each person\'s tip contribution from the sheet, entered the same way.'],
      ['Tip pool', 'All tip contributions added together.'],
      ['Per hour', 'Tip pool ÷ total hours.'],
      ['See tip breakdown', 'Each person\'s share of the pool, in the same order as the hours. Shares are rounded to the cent and always add up to the pool exactly.'],
      ['Edit / ✕', 'Fix or remove an entry. ↶ Undo brings back the last one removed.'],
      ['Clear data', 'Clears the pool you\'re on. If any data is more than 2 hours old, the main screen offers to clear it all.']
    ], 'Share = Tip pool × (your hours ÷ total hours)') +

    '</div>';
}

function initEndOfDay() {
  $('pigDisplay').textContent = pick(PIGS) + pick(DRINKS);

  // Which pool is showing. Remembered for this visit only (sessionStorage),
  // so an update reload keeps your place but a fresh open starts on Servers.
  let poolId = 'server';
  try {
    const saved = sessionStorage.getItem(KEYS.eodPool);
    if (POOLS[saved]) poolId = saved;
  } catch (e) { /* ignore */ }

  let hoursEntries = [];
  let tipsEntries = [];
  let lastDeleted = null;
  let sessionStartTime;

  function normalize(list) {
    if (!Array.isArray(list)) return [];
    return list.map(function(e) {
      return (e && typeof e === 'object') ? { value: Number(e.value) || 0, auto: !!e.auto } : { value: Number(e) || 0, auto: false };
    });
  }

  function load() {
    const data = readJSON(POOLS[poolId].key);
    sessionStartTime = data && data.sessionStartTime;
    hoursEntries = data ? normalize(data.hoursEntries) : [];
    tipsEntries = data ? normalize(data.tipsEntries) : [];
  }

  function save() {
    const key = POOLS[poolId].key;
    if (hoursEntries.length === 0 && tipsEntries.length === 0) {
      sessionStartTime = null;
      return saveJSON(key, null);
    }
    if (!sessionStartTime) sessionStartTime = Date.now();
    return saveJSON(key, {
      sessionStartTime,
      totalHours: sumEntries(hoursEntries),
      totalTips: sumEntries(tipsEntries),
      hoursEntries: hoursEntries,
      tipsEntries: tipsEntries
    });
  }

  // Never show a stale edit as accepted. Keep the Add box intact for retry.
  function saveAndRender() {
    const saved = save();
    if (!saved) {
      lastDeleted = null;
      load();
    }
    render();
    return saved;
  }

  function entryRow(i, mainHTML, shareText, kind) {
    return '' +
      '<div class="entry">' +
      '  <span class="entry-num">' + (i + 1) + '</span>' +
      '  <span class="entry-main">' + mainHTML + '</span>' +
      '  <span class="entry-share">' + (shareText || '') + '</span>' +
      '  <span class="entry-actions">' +
      '    <button class="btn btn-secondary" type="button" data-kind="' + kind + '" data-action="edit" data-index="' + i + '">Edit</button>' +
      '    <button class="btn btn-danger-outline" type="button" data-kind="' + kind + '" data-action="delete" data-index="' + i + '" aria-label="Delete entry ' + (i + 1) + '">✕</button>' +
      '  </span>' +
      '</div>';
  }

  function sentBadge(e) {
    return e.auto ? ' <span class="badge">→Sent</span>' : '';
  }

  function render() {
    const totalHours = sumEntries(hoursEntries);
    const pool = sumEntries(tipsEntries);
    const rate = totalHours > 0 ? pool / totalHours : 0;
    const canSplit = totalHours > 0 && pool > 0;
    const shares = splitPoolByHours(pool, hoursEntries.map(entryValue));

    $('totalHours').textContent = totalHours.toFixed(2);
    $('totalTips').textContent = fmtMoney(pool);
    $('hourlyRate').textContent = fmtMoney(rate);
    $('hoursCount').textContent = hoursEntries.length + (hoursEntries.length === 1 ? ' entry' : ' entries');
    $('tipsCount').textContent = tipsEntries.length + (tipsEntries.length === 1 ? ' entry' : ' entries');

    $('hoursList').innerHTML = hoursEntries.length
      ? hoursEntries.map(function(e, i) {
          return entryRow(i, entryValue(e).toFixed(2) + ' h' + sentBadge(e), '', 'hours');
        }).join('')
      : '<div class="empty-state">No hours added yet</div>';

    $('tipsList').innerHTML = tipsEntries.length
      ? tipsEntries.map(function(e, i) {
          return entryRow(i, fmtMoney(entryValue(e)) + sentBadge(e), '', 'tips');
        }).join('')
      : '<div class="empty-state">No tip contributions added yet</div>';

    // "3 entered · last 3.00" next to each box: confirms the number went in
    // and shows which row of the sheet you're on, without scrolling.
    $('hoursStatus').textContent = statusText(hoursEntries, function(v) { return v.toFixed(2) + ' h'; });
    $('tipsStatus').textContent = statusText(tipsEntries, fmtMoney);

    // The shares pop-up
    $('sharesList').innerHTML = hoursEntries.length
      ? hoursEntries.map(function(e, i) {
          return '<div class="row"><span class="row-label">#' + (i + 1) + ' · ' + entryValue(e).toFixed(2) + ' h</span>' +
            '<span class="row-value' + (canSplit ? '' : ' empty') + '">' + (canSplit ? fmtMoney(shares[i]) : '—') + '</span></div>';
        }).join('')
      : '<div class="empty-state">Add hours to see each share</div>';

    $('shareNote').textContent = canSplit
      ? fmtMoney(rate) + ' per hour. Shares add up to ' + fmtMoney(pool) + ' exactly.'
      : (hoursEntries.length ? (totalHours > 0 ? 'Add tip contributions to see each share.' : 'Add hours to see each share.') : '');

    $('undoBtn').style.display = lastDeleted ? '' : 'none';
  }

  function statusText(list, fmt) {
    if (!list.length) return '';
    return list.length + ' entered · last ' + fmt(entryValue(list[list.length - 1]));
  }

  function flash(el) {
    el.classList.remove('pop');
    void el.offsetWidth;   // restart the animation
    el.classList.add('pop');
  }

  function addEntry(inputId, statusId, list, allowZero) {
    const input = $(inputId);
    const value = readAmount(input.value);
    if (value === null || (!allowZero && round2(value) <= 0)) {
      input.classList.add('error');
      input.focus();
      return;
    }
    input.classList.remove('error');
    list.push({ value: round2(value), auto: false });
    lastDeleted = null;
    if (!saveAndRender()) return;
    input.value = '';
    flash($(statusId));
    input.focus();   // stay in the same box for the next number
  }

  // Enter in a box, or tapping its Add button, submits that box's form.
  $('hoursForm').addEventListener('submit', function(e) {
    e.preventDefault();
    addEntry('hoursInput', 'hoursStatus', hoursEntries, false);
  });
  $('tipsForm').addEventListener('submit', function(e) {
    e.preventDefault();
    addEntry('tipsInput', 'tipsStatus', tipsEntries, true);
  });
  ['hoursForm', 'tipsForm'].forEach(function(id) {
    // Tapping Add shouldn't steal focus from the box, so the phone keyboard
    // stays up instead of closing and reopening.
    $(id).querySelector('button[type="submit"]').addEventListener('mousedown', function(e) { e.preventDefault(); });
  });
  ['hoursInput', 'tipsInput'].forEach(function(id) {
    $(id).addEventListener('input', function() { this.classList.remove('error'); });
  });

  $('sharesBtn').addEventListener('click', function() { openModal($('sharesModal')); });

  // Edit / delete (one listener per list, so re-rendering doesn't pile them up)
  function onListClick(e) {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const kind = btn.getAttribute('data-kind');
    const index = parseInt(btn.getAttribute('data-index'), 10);
    const list = kind === 'hours' ? hoursEntries : tipsEntries;
    if (!list[index]) return;

    if (btn.getAttribute('data-action') === 'delete') {
      lastDeleted = { kind: kind, index: index, entry: list[index] };
      list.splice(index, 1);
    } else {
      const current = entryValue(list[index]).toFixed(2);
      const label = kind === 'hours' ? 'Edit hours' : 'Edit tip contribution';
      const answer = prompt(label + ' (entry ' + (index + 1) + '):', current);
      if (answer === null) return;
      const value = readAmount(answer);
      if (value === null || (kind === 'hours' && round2(value) <= 0)) {
        alert('Enter ' + (kind === 'hours' ? 'positive hours' : 'a non-negative amount') + ' using a decimal point and up to two decimals, without commas.');
        return;
      }
      list[index] = { value: round2(value), auto: false };
    }
    saveAndRender();
  }
  $('hoursList').addEventListener('click', onListClick);
  $('tipsList').addEventListener('click', onListClick);

  $('undoBtn').addEventListener('click', function() {
    if (!lastDeleted) return;
    const list = lastDeleted.kind === 'hours' ? hoursEntries : tipsEntries;
    list.splice(lastDeleted.index, 0, lastDeleted.entry);
    lastDeleted = null;
    saveAndRender();
  });

  $('resetBtn').addEventListener('click', function() {
    if (!confirm('Clear all ' + POOLS[poolId].noun + ' hours and tips? This cannot be undone.')) return;
    hoursEntries = [];
    tipsEntries = [];
    lastDeleted = null;
    saveAndRender();
  });

  // ---------- Servers / Support switch ----------
  // Everything that says whose tips these are: the switch itself, the
  // screen's color, the pop-up title and the clear button.
  function showPool() {
    const p = POOLS[poolId];
    $('appView').setAttribute('data-pool', poolId);   // tints the top bar too
    Object.keys(POOLS).forEach(function(id) {
      $('poolTab-' + id).setAttribute('aria-selected', id === poolId ? 'true' : 'false');
    });
    $('sharesTitle').textContent = p.emoji + ' ' + p.noun.charAt(0).toUpperCase() + p.noun.slice(1) + ' tip breakdown';
    $('resetBtn').textContent = '🗑️ Clear ' + p.noun + ' data';
  }

  function switchPool(id) {
    if (id === poolId || !POOLS[id]) return;
    poolId = id;
    try { sessionStorage.setItem(KEYS.eodPool, id); } catch (e) { /* ignore */ }
    ['hoursInput', 'tipsInput'].forEach(function(inputId) {
      $(inputId).value = '';
      $(inputId).classList.remove('error');
    });
    lastDeleted = null;   // undo belongs to the pool it came from
    load();
    showPool();
    render();
  }

  Object.keys(POOLS).forEach(function(id) {
    $('poolTab-' + id).addEventListener('click', function() { switchPool(id); });
  });

  $('appInfoBtn').onclick = function() { openModal($('eodInfoModal')); };

  load();
  showPool();
  render();
}

// ============================================
// SERVICE WORKER (offline support)
// ============================================

// Getting updates onto phones: an installed app is often resumed from the
// background rather than reloaded, so it never noticed a new version. Now it
// checks whenever it's opened or brought back to the front, and when a new
// version takes over it reloads once so you're actually running it. That's
// safe here because everything you type is saved as you go.
if ('serviceWorker' in navigator) {
  // Only reload when an existing version is being REPLACED — on the very
  // first visit there's nothing to replace.
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', function() {
    if (!hadController || reloading) return;
    reloading = true;
    window.location.reload();
  });

  window.addEventListener('load', function() {
    navigator.serviceWorker.register('./service-worker.js').then(function(reg) {
      reg.update();
      document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'visible') reg.update();
      });
    }).catch(function(err) {
      console.error('Service Worker registration failed:', err);
    });
  });
}

// Stop the page itself from rubber-banding on iOS (lists still scroll).
document.body.addEventListener('touchmove', function(e) {
  if (e.target === document.body) e.preventDefault();
}, { passive: false });
