/**
 * ISP CRM — Google Apps Script backend.
 *
 * Bind this script to the Google Sheet that holds your CRM data (Extensions → Apps Script),
 * add Core.gs next to it, run setup() once, then deploy as a web app.
 * Full steps: README.md in the GitHub repository.
 */

/* ------------------------------------------------------------------ *
 * Google Sheets storage adapter
 * ------------------------------------------------------------------ */
var SheetsStorage = {
  book_: null,
  book: function () {
    if (!this.book_) {
      var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
      this.book_ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
      if (!this.book_) throw new Error('No spreadsheet found. Bind the script to a sheet or set the SPREADSHEET_ID script property.');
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
    TableCache.clear(name);
  },
  /* Each table is kept in Apps Script's CacheService (see TableCache), so most requests never
   * open the spreadsheet. Within one request, reads are held in memory and writes are buffered,
   * then flushed to the sheet in batches and copied to the cache. */
  tables_: {},
  dirty_: {},
  noCache_: false,
  reset: function () { this.tables_ = {}; this.dirty_ = {}; TableCache.forget(); },
  load_: function (name) {
    if (!this.tables_[name]) {
      var cached = this.noCache_ ? null : TableCache.get(name);
      if (cached) {
        this.tables_[name] = { headers: cached.headers, rows: cached.rows, original: cached.rows.length, fromCache: true };
      } else {
        var sh = this.sheet(name);
        var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
        var values = lastCol ? sh.getRange(1, 1, Math.max(lastRow, 1), lastCol).getValues() : [[]];
        var headers = values.shift().map(String);
        var rows = values.map(function (r) {
          return r.map(function (v) { return v instanceof Date ? v.toISOString() : (v === null || v === undefined ? '' : String(v)); });
        });
        this.tables_[name] = { headers: headers, rows: rows, original: rows.length };
        TableCache.put(name, headers, rows);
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
      TableCache.put(name, t.headers, t.rows);
    });
    this.dirty_ = {};
  }
};

/* ------------------------------------------------------------------ *
 * Table cache: a copy of each sheet in CacheService, split into chunks
 * (CacheService values are limited to 100 KB). Kept up to date on every
 * CRM write; cleared by onEdit when someone edits the sheet by hand.
 * ------------------------------------------------------------------ */
var TableCache = {
  TTL: 21600,          // 6 hours, the CacheService maximum; keepWarm() refills it
  CHUNK: 40000,        // characters per cache entry, safely under 100 KB
  MAX_CHUNKS: 240,
  metas_: null,
  cache_: function () { return CacheService.getScriptCache(); },
  forget: function () { this.metas_ = null; },
  /* One cache call fetches the index entry of every table. */
  meta_: function (name) {
    if (!this.metas_) {
      var keys = TABLES_.map(function (t) { return 'crm:m:' + t; });
      try { this.metas_ = this.cache_().getAll(keys) || {}; } catch (e) { this.metas_ = {}; }
    }
    return this.metas_['crm:m:' + name];
  },
  get: function (name) {
    try {
      var meta = this.meta_(name);
      if (!meta) return null;
      meta = JSON.parse(meta);
      var keys = [];
      for (var i = 0; i < meta.n; i++) keys.push('crm:t:' + name + ':' + meta.v + ':' + i);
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
      for (var i = 0; i < text.length; i += this.CHUNK) { values['crm:t:' + name + ':' + v + ':' + n] = text.slice(i, i + this.CHUNK); n++; }
      if (n > this.MAX_CHUNKS) { this.clear(name); return; }   // too big: read this table from the sheet
      var c = this.cache_();
      c.putAll(values, this.TTL);
      c.put('crm:m:' + name, JSON.stringify({ v: v, n: n }), this.TTL);
      if (this.metas_) this.metas_['crm:m:' + name] = JSON.stringify({ v: v, n: n });
    } catch (e) { this.clear(name); }
  },
  clear: function (name) {
    try { this.cache_().remove('crm:m:' + name); } catch (e) { /* ignore */ }
    if (this.metas_) delete this.metas_['crm:m:' + name];
  },
  clearAll: function () {
    try { this.cache_().removeAll(TABLES_.map(function (t) { return 'crm:m:' + t; })); } catch (e) { /* ignore */ }
    this.metas_ = null;
  }
};
var TABLES_ = ['Settings', 'Roles', 'Users', 'Sessions', 'Areas', 'Plans', 'Leads', 'Subscribers', 'Tickets',
  'TicketComments', 'WorkOrders', 'Invoices', 'Payments', 'Inventory', 'AuditLog'];

var SheetsPlatform = {
  storage: SheetsStorage,
  sha256Hex: function (text) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
    return bytes.map(function (b) { var h = (b & 0xff).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
  },
  uuid: function () { return Utilities.getUuid(); },
  withLock: function (fn) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) throw new Error('The CRM is busy. Try again in a few seconds.');
    try {
      try {
        SheetsStorage.reset();
        var out = fn();
        SheetsStorage.flush();
        return out;
      } catch (e) {
        if (!e || !e.staleCache) throw e;
        // The sheet was edited by hand since it was cached: start again from the sheet itself.
        TableCache.clearAll();
        SheetsStorage.reset();
        SheetsStorage.noCache_ = true;
        var again = fn();
        SheetsStorage.flush();
        return again;
      }
    } finally {
      SheetsStorage.noCache_ = false;
      SheetsStorage.reset();
      SpreadsheetApp.flush();
      lock.releaseLock();
    }
  }
};

var CRM_ = null;
function crm_() { return CRM_ || (CRM_ = createCRM(SheetsPlatform)); }

/* ------------------------------------------------------------------ *
 * Web API
 * The frontend POSTs {action, token, data} as text/plain (no CORS preflight).
 * ------------------------------------------------------------------ */
function doPost(e) {
  var req;
  try { req = JSON.parse(e && e.postData ? e.postData.contents : '{}'); }
  catch (err) { return json_({ ok: false, error: 'The request was not valid JSON.', code: 'BAD_REQUEST' }); }
  SheetsStorage.reset();
  return json_(crm_().handle(req));
}

function doGet() {
  return json_({ ok: true, data: { service: 'ISP CRM API', version: CRM_VERSION, status: 'running' } });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ *
 * Admin functions — run these from the Apps Script editor
 * ------------------------------------------------------------------ */

/** Creates every sheet, default settings, built-in roles and the first admin (username: admin). */
function setup() {
  TableCache.clearAll();
  var res = crm_().bootstrap('ChangeMe123');
  var msg = res.adminCreated
    ? 'Setup complete. Sign in as "admin" with password "ChangeMe123". You will be asked to choose a new password.'
    : 'Setup complete. Sheets and settings are up to date; existing users were not changed.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* run from the editor without a UI */ }
}

/** Optional: loads sample subscribers, complaints and billing so you can explore. Only runs on an empty CRM. */
function loadSampleData() {
  TableCache.clearAll();
  var res = crm_().seedSample();
  Logger.log(res.skipped ? 'Skipped: the CRM already has subscribers.' : 'Sample data loaded. Sample staff use password "Demo1234".');
}

/** Suspends subscribers whose plan expired past the grace period and clears old sessions. */
function dailyMaintenance() {
  Logger.log(JSON.stringify(crm_().runMaintenance()));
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

/** Keeps the script loaded and every table in the cache, so staff never wait for a cold start. */
function keepWarm() {
  SheetsStorage.reset();
  TABLES_.forEach(function (name) {
    try { SheetsStorage.load_(name); } catch (e) { /* a missing sheet is reported elsewhere */ }
  });
  SheetsStorage.reset();
}

/** Run this after editing or importing data directly in the spreadsheet. */
function refreshCache() {
  TableCache.clearAll();
  keepWarm();
  Logger.log('CRM cache refreshed from the spreadsheet.');
  try { SpreadsheetApp.getActive().toast('CRM cache refreshed from the spreadsheet.'); } catch (e) { /* no UI */ }
}

/** Simple trigger: a hand edit in the sheet drops that table from the cache. */
function onEdit(e) {
  try { TableCache.clear(e.range.getSheet().getName()); } catch (err) { /* ignore */ }
}

/** Emergency access: resets the admin password to "ChangeMe123" and unlocks the account. */
function resetAdminPassword() {
  var sh = SheetsStorage.sheet('Users');
  var data = sh.getDataRange().getValues(), h = data[0];
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][h.indexOf('username')]).toLowerCase() === 'admin') {
      var salt = Utilities.getUuid().replace(/-/g, '');
      var hash = salt + ':ChangeMe123';
      for (var n = 0; n < 300; n++) hash = SheetsPlatform.sha256Hex(salt + ':' + hash);
      sh.getRange(i + 1, h.indexOf('salt') + 1).setValue(salt);
      sh.getRange(i + 1, h.indexOf('passwordHash') + 1).setValue(hash);
      sh.getRange(i + 1, h.indexOf('mustChangePassword') + 1).setValue('true');
      sh.getRange(i + 1, h.indexOf('failedAttempts') + 1).setValue('0');
      sh.getRange(i + 1, h.indexOf('lockedUntil') + 1).setValue('');
      sh.getRange(i + 1, h.indexOf('status') + 1).setValue('Active');
      TableCache.clear('Users');
      Logger.log('Admin password reset to ChangeMe123.');
      return;
    }
  }
  Logger.log('No user named admin was found.');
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
    .addItem('Reset admin password', 'resetAdminPassword')
    .addToUi();
}
