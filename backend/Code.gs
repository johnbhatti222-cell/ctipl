/**
 * ISP CRM — Google Apps Script backend.
 *
 * Bind this script to the Google Sheet that holds your CRM data (Extensions → Apps Script),
 * add Core.gs and Tenancy.gs next to it, run setup() once, then deploy as a web app.
 * The bound sheet holds the company registry and the main company; each further company
 * gets its own spreadsheet in your Drive, created from the owner console.
 * Full steps: README.md in the GitHub repository.
 */

/* ------------------------------------------------------------------ *
 * Google Sheets storage adapter
 * One store per spreadsheet: the main spreadsheet (storeId '') holds the
 * company registry and the original company; every other company has its
 * own spreadsheet, created from the owner console.
 * ------------------------------------------------------------------ */
var TABLES_ = ['Settings', 'Roles', 'Users', 'Sessions', 'Areas', 'Plans', 'Leads', 'Subscribers', 'Tickets',
  'TicketComments', 'WorkOrders', 'Invoices', 'Payments', 'Inventory', 'AuditLog'];
var REGISTRY_TABLES_ = ['_Companies', '_Owners', '_OwnerSessions'];

function SheetsStore_(storeId) {
  this.storeId = storeId || '';
  this.book_ = null;
  this.tables_ = {};
  this.dirty_ = {};
  this.noCache_ = false;
  this.cache = new TableCache_('crm:' + (this.storeId ? this.storeId.slice(0, 60) : 'main') + ':',
    this.storeId ? TABLES_ : TABLES_.concat(REGISTRY_TABLES_));
}
SheetsStore_.prototype = {
  book: function () {
    if (!this.book_) {
      if (this.storeId) {
        this.book_ = SpreadsheetApp.openById(this.storeId);
      } else {
        var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
        this.book_ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
        if (!this.book_) throw new Error('No spreadsheet found. Bind the script to a sheet or set the SPREADSHEET_ID script property.');
      }
    }
    return this.book_;
  },
  sheet: function (name) {
    var sh = this.book().getSheetByName(name);
    if (!sh) throw new Error('Sheet "' + name + '" is missing. Run setup() from the Apps Script editor.');
    return sh;
  },
  ensureTable: function (name, headers) {
    var book = this.book(), sh = book.getSheetByName(name);
    if (!sh) {
      sh = book.insertSheet(name);
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    } else {
      var lastCol = Math.max(1, sh.getLastColumn());
      var current = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String).filter(function (h) { return h; });
      var missing = headers.filter(function (h) { return current.indexOf(h) < 0; });
      if (missing.length) sh.getRange(1, current.length + 1, 1, missing.length).setValues([missing]);
    }
    var cols = sh.getLastColumn();
    // Store everything as plain text so Sheets never re-types phone numbers, IDs or dates.
    sh.getRange(1, 1, sh.getMaxRows(), cols).setNumberFormat('@');
    sh.getRange(1, 1, 1, cols).setFontWeight('bold').setBackground('#E6EEEC');
    sh.setFrozenRows(1);
    delete this.tables_[name];
    this.cache.clear(name);
  },
  /* Each table is kept in Apps Script's CacheService (see TableCache_), so most requests never
   * open the spreadsheet. Within one request, reads are held in memory and writes are buffered,
   * then flushed to the sheet in batches and copied to the cache. */
  reset: function () { this.tables_ = {}; this.dirty_ = {}; this.cache.forget(); },
  load_: function (name) {
    if (!this.tables_[name]) {
      var cached = this.noCache_ ? null : this.cache.get(name);
      if (cached) {
        this.tables_[name] = { headers: cached.headers, rows: cached.rows, original: cached.rows.length, fromCache: true };
      } else {
        var sh = this.book().getSheetByName(name);
        if (!sh && name.charAt(0) === '_') return { headers: [], rows: [], original: 0, keys: [], missing: true }; // registry not set up yet
        if (!sh) sh = this.sheet(name);
        var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
        var values = lastCol ? sh.getRange(1, 1, Math.max(lastRow, 1), lastCol).getValues() : [[]];
        var headers = values.shift().map(String);
        var rows = values.map(function (r) {
          return r.map(function (v) { return v instanceof Date ? v.toISOString() : (v === null || v === undefined ? '' : String(v)); });
        });
        this.tables_[name] = { headers: headers, rows: rows, original: rows.length };
        this.cache.put(name, headers, rows);
      }
      this.tables_[name].keys = this.tables_[name].rows.map(function (r) { return r[0]; });
    }
    return this.tables_[name];
  },
  mark_: function (name) {
    return this.dirty_[name] || (this.dirty_[name] = { updates: {}, rewrite: false });
  },
  readTable: function (name) {
    var t = this.load_(name);
    return { headers: t.headers.slice(), rows: t.rows.map(function (r) { return r.slice(); }) };
  },
  appendRow: function (name, values) { this.load_(name).rows.push(values.slice()); this.mark_(name); },
  writeRow: function (name, rowIndex, values) {
    var t = this.load_(name);
    t.rows[rowIndex] = values.slice();
    if (rowIndex < t.original) this.mark_(name).updates[rowIndex] = true;
    else this.mark_(name);
  },
  deleteRow: function (name, rowIndex) { this.load_(name).rows.splice(rowIndex, 1); this.mark_(name).rewrite = true; },
  safe_: function (values) {
    // A leading apostrophe stops Sheets treating user text such as "=HYPERLINK(...)" or "+91..." as a formula.
    return values.map(function (v) { v = String(v); return /^[=+\-@]/.test(v) ? "'" + v : v; });
  },
  /* Before writing a table that came from the cache, check the sheet still has the same rows in
   * the same order (one small read of column A). If someone edited the sheet by hand, the request
   * is re-run from the sheet instead of overwriting their change. */
  verify_: function () {
    var self = this;
    Object.keys(this.dirty_).forEach(function (name) {
      var t = self.tables_[name];
      if (!t.fromCache) return;
      var sh = self.sheet(name), last = sh.getLastRow(), d = self.dirty_[name];
      var keys = t.keys.slice(0, t.original), same;
      if (!d.rewrite && !Object.keys(d.updates).length) {
        // Append only: the row count and the last key are enough.
        same = last - 1 === keys.length && (!keys.length || String(sh.getRange(last, 1).getValue()) === keys[keys.length - 1]);
      } else {
        var live = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
        same = live.length === keys.length && live.join('\u0001') === keys.join('\u0001');
      }
      if (!same) {
        var err = new Error('stale cache for ' + name);
        err.staleCache = true;
        throw err;
      }
    });
  },
  flush: function () {
    var self = this;
    this.verify_();
    Object.keys(this.dirty_).forEach(function (name) {
      var t = self.tables_[name], d = self.dirty_[name], sh = self.sheet(name), w = t.headers.length;
      var norm = function (r) { r = r.slice(0, w); while (r.length < w) r.push(''); return r; };
      if (d.rewrite) {
        var last = sh.getLastRow();
        if (last > 1) sh.getRange(2, 1, last - 1, Math.max(w, sh.getLastColumn())).clearContent();
        if (t.rows.length) sh.getRange(2, 1, t.rows.length, w).setNumberFormat('@').setValues(t.rows.map(function (r) { return self.safe_(norm(r)); }));
      } else {
        Object.keys(d.updates).forEach(function (i) { sh.getRange(Number(i) + 2, 1, 1, w).setValues([self.safe_(norm(t.rows[i]))]); });
        var extra = t.rows.slice(t.original);
        if (extra.length) sh.getRange(t.original + 2, 1, extra.length, w).setNumberFormat('@').setValues(extra.map(function (r) { return self.safe_(norm(r)); }));
      }
      t.rows = t.rows.map(norm);
      t.original = t.rows.length;
      self.cache.put(name, t.headers, t.rows);
    });
    this.dirty_ = {};
  },
  /* Loads every table into the cache (used by keepWarm). */
  warm: function () {
    var self = this;
    this.reset();
    this.cache.names.forEach(function (name) {
      try { if (self.book().getSheetByName(name)) self.load_(name); } catch (e) { /* reported when used */ }
    });
    this.reset();
  }
};

/* ------------------------------------------------------------------ *
 * Table cache: a copy of each sheet in CacheService, split into chunks
 * (CacheService values are limited to 100 KB). Kept up to date on every
 * CRM write; cleared by onEdit when someone edits the sheet by hand.
 * ------------------------------------------------------------------ */
function TableCache_(prefix, names) { this.prefix = prefix; this.names = names; this.metas_ = null; }
TableCache_.prototype = {
  TTL: 21600,          // 6 hours, the CacheService maximum; keepWarm() refills it
  CHUNK: 40000,        // characters per cache entry, safely under 100 KB
  MAX_CHUNKS: 240,
  cache_: function () { return CacheService.getScriptCache(); },
  forget: function () { this.metas_ = null; },
  metaKey_: function (name) { return this.prefix + 'm:' + name; },
  /* One cache call fetches the index entry of every table. */
  meta_: function (name) {
    if (!this.metas_) {
      var self = this;
      try { this.metas_ = this.cache_().getAll(this.names.map(function (t) { return self.metaKey_(t); })) || {}; } catch (e) { this.metas_ = {}; }
    }
    return this.metas_[this.metaKey_(name)];
  },
  get: function (name) {
    try {
      var meta = this.meta_(name);
      if (!meta) return null;
      meta = JSON.parse(meta);
      var keys = [];
      for (var i = 0; i < meta.n; i++) keys.push(this.prefix + 't:' + name + ':' + meta.v + ':' + i);
      var got = this.cache_().getAll(keys), parts = [];
      for (var j = 0; j < keys.length; j++) { if (got[keys[j]] == null) return null; parts.push(got[keys[j]]); }
      var data = JSON.parse(parts.join(''));
      return data && data.headers ? data : null;
    } catch (e) { return null; }
  },
  put: function (name, headers, rows) {
    try {
      var text = JSON.stringify({ headers: headers, rows: rows });
      var v = Utilities.getUuid().slice(0, 8), values = {}, n = 0;
      for (var i = 0; i < text.length; i += this.CHUNK) { values[this.prefix + 't:' + name + ':' + v + ':' + n] = text.slice(i, i + this.CHUNK); n++; }
      if (n > this.MAX_CHUNKS) { this.clear(name); return; }   // too big: read this table from the sheet
      var c = this.cache_(), meta = JSON.stringify({ v: v, n: n });
      c.putAll(values, this.TTL);
      c.put(this.metaKey_(name), meta, this.TTL);
      if (this.metas_) this.metas_[this.metaKey_(name)] = meta;
    } catch (e) { this.clear(name); }
  },
  clear: function (name) {
    try { this.cache_().remove(this.metaKey_(name)); } catch (e) { /* ignore */ }
    if (this.metas_) delete this.metas_[this.metaKey_(name)];
  },
  clearAll: function () {
    var self = this;
    try { this.cache_().removeAll(this.names.map(function (t) { return self.metaKey_(t); })); } catch (e) { /* ignore */ }
    this.metas_ = null;
  }
};

var STORES_ = {};
function storeFor_(storeId) {
  var k = storeId || '';
  return STORES_[k] || (STORES_[k] = new SheetsStore_(k));
}
function resetStores_() { Object.keys(STORES_).forEach(function (k) { STORES_[k].reset(); }); }

function sha256Hex_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { var h = (b & 0xff).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
}

/* The platform object Core.gs and Tenancy.gs use for one spreadsheet. */
function platformFor_(storeId) {
  var store = storeFor_(storeId);
  return {
    storage: store,
    sha256Hex: sha256Hex_,
    uuid: function () { return Utilities.getUuid(); },
    withLock: function (fn) {
      var lock = LockService.getScriptLock();
      if (!lock.tryLock(20000)) throw new Error('The CRM is busy. Try again in a few seconds.');
      try {
        try {
          store.reset();
          var out = fn();
          store.flush();
          return out;
        } catch (e) {
          if (!e || !e.staleCache) throw e;
          // The sheet was edited by hand since it was cached: start again from the sheet itself.
          store.cache.clearAll();
          store.reset();
          store.noCache_ = true;
          var again = fn();
          store.flush();
          return again;
        }
      } finally {
        store.noCache_ = false;
        store.reset();
        SpreadsheetApp.flush();
        lock.releaseLock();
      }
    }
  };
}

var HOST_ = null;
function host_() {
  return HOST_ || (HOST_ = createHost({
    registry: platformFor_(''),
    openStore: platformFor_,
    createStore: function (title) {
      var book = SpreadsheetApp.create(title);
      // The new file's first tab becomes the Settings table.
      var first = book.getSheets()[0];
      if (first) first.setName('Settings');
      return book.getId();
    },
    clearStoreCache: function (storeId) { storeFor_(storeId).cache.clearAll(); },
    createCRM: createCRM
  }));
}
/* The original company, in the main spreadsheet. */
function mainCrm_() { return createCRM(platformFor_('')); }

/* ------------------------------------------------------------------ *
 * Web API
 * The frontend POSTs {action, token, data} as text/plain (no CORS preflight).
 * ------------------------------------------------------------------ */
function doPost(e) {
  var req;
  try { req = JSON.parse(e && e.postData ? e.postData.contents : '{}'); }
  catch (err) { return json_({ ok: false, error: 'The request was not valid JSON.', code: 'BAD_REQUEST' }); }
  resetStores_();
  return json_(host_().handle(req));
}

function doGet() {
  return json_({ ok: true, data: { service: 'ISP CRM API', version: CRM_VERSION, multiCompany: true, status: 'running' } });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ *
 * Admin functions — run these from the Apps Script editor
 * ------------------------------------------------------------------ */

/** Creates every sheet, default settings, built-in roles, the first admin (username: admin),
 *  the company registry and the platform owner account (username: owner). Safe to run again. */
function setup() {
  storeFor_('').cache.clearAll();
  var res = mainCrm_().bootstrap('ChangeMe123');
  host_().ensureRegistry();
  var own = host_().ensureOwner('ChangeMe123');
  var msg = (res.adminCreated
    ? 'Setup complete. Sign in to the CRM as "admin" with password "ChangeMe123". '
    : 'Setup complete. Sheets and settings are up to date; existing users were not changed. ')
    + (own.created ? 'Owner console: sign in as "owner" with password "ChangeMe123". You will be asked to choose new passwords.' : '');
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* run from the editor without a UI */ }
}

/** Optional: loads sample subscribers, complaints and billing into the main company. Only runs on an empty CRM. */
function loadSampleData() {
  storeFor_('').cache.clearAll();
  var res = mainCrm_().seedSample();
  Logger.log(res.skipped ? 'Skipped: the CRM already has subscribers.' : 'Sample data loaded. Sample staff use password "Demo1234".');
}

/** For every company: suspends subscribers whose plan expired past the grace period and clears old sessions. */
function dailyMaintenance() {
  resetStores_();
  Logger.log(JSON.stringify(host_().eachCompany(function (crm) { return crm.runMaintenance(); })));
}

/** Schedules dailyMaintenance() every night at about 1 a.m., and keepWarm() every 10 minutes. */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['dailyMaintenance', 'keepWarm'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyMaintenance').timeBased().everyDays(1).atHour(1).create();
  ScriptApp.newTrigger('keepWarm').timeBased().everyMinutes(10).create();
  Logger.log('Daily maintenance and keep-warm scheduled.');
}

/** Keeps the script loaded and every active company's tables in the cache, so staff never wait for a cold start. */
function keepWarm() {
  resetStores_();
  storeFor_('').warm();
  host_().eachCompany(function (crm, company, storeId) {
    if (storeId && company.status === 'Active') storeFor_(storeId).warm();
  });
}

/** Run this after editing or importing data directly in any company's spreadsheet. */
function refreshCache() {
  resetStores_();
  storeFor_('').cache.clearAll();
  host_().eachCompany(function (crm, company, storeId) { storeFor_(storeId).cache.clearAll(); });
  keepWarm();
  Logger.log('CRM cache refreshed from the spreadsheets.');
  try { SpreadsheetApp.getActive().toast('CRM cache refreshed from the spreadsheets.'); } catch (e) { /* no UI */ }
}

/** Simple trigger: a hand edit in the main spreadsheet drops that table from the cache.
 *  (Other companies' spreadsheets: use the owner console's "Refresh data" or refreshCache.) */
function onEdit(e) {
  try { storeFor_('').cache.clear(e.range.getSheet().getName()); } catch (err) { /* ignore */ }
}

/** Emergency access: resets the main company's admin password to "ChangeMe123" and unlocks the account.
 *  For other companies, use "Reset admin password" in the owner console. */
function resetAdminPassword() {
  var store = storeFor_('');
  var sh = store.sheet('Users');
  var data = sh.getDataRange().getValues(), h = data[0];
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][h.indexOf('username')]).toLowerCase() === 'admin') {
      var salt = Utilities.getUuid().replace(/-/g, '');
      var hash = salt + ':ChangeMe123';
      for (var n = 0; n < 300; n++) hash = sha256Hex_(salt + ':' + hash);
      sh.getRange(i + 1, h.indexOf('salt') + 1).setValue(salt);
      sh.getRange(i + 1, h.indexOf('passwordHash') + 1).setValue(hash);
      sh.getRange(i + 1, h.indexOf('mustChangePassword') + 1).setValue('true');
      sh.getRange(i + 1, h.indexOf('failedAttempts') + 1).setValue('0');
      sh.getRange(i + 1, h.indexOf('lockedUntil') + 1).setValue('');
      sh.getRange(i + 1, h.indexOf('status') + 1).setValue('Active');
      store.cache.clear('Users');
      Logger.log('Admin password reset to ChangeMe123.');
      return;
    }
  }
  Logger.log('No user named admin was found.');
}

/** Emergency access to the owner console: resets the owner password to "ChangeMe123". */
function resetOwnerPassword() {
  resetStores_();
  var r = host_().resetOwnerPassword('ChangeMe123');
  var msg = 'Owner console password for "' + r.username + '" reset to ChangeMe123. You will be asked to choose a new one.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* no UI */ }
}

/** Adds a CRM menu to the spreadsheet for admins. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('ISP CRM')
    .addItem('Run setup', 'setup')
    .addItem('Load sample data', 'loadSampleData')
    .addItem('Run daily maintenance now', 'dailyMaintenance')
    .addItem('Refresh cache after editing the sheet', 'refreshCache')
    .addItem('Schedule daily maintenance', 'installDailyTrigger')
    .addSeparator()
    .addItem('Reset admin password (main company)', 'resetAdminPassword')
    .addItem('Reset owner console password', 'resetOwnerPassword')
    .addToUi();
}
