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
  },
  /* Reads are cached and writes are buffered for the length of one request, then flushed in batches. */
  tables_: {},
  dirty_: {},
  reset: function () { this.tables_ = {}; this.dirty_ = {}; },
  load_: function (name) {
    if (!this.tables_[name]) {
      var sh = this.sheet(name);
      var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
      var values = lastCol ? sh.getRange(1, 1, Math.max(lastRow, 1), lastCol).getValues() : [[]];
      var headers = values.shift().map(String);
      var rows = values.map(function (r) {
        return r.map(function (v) { return v instanceof Date ? v.toISOString() : (v === null || v === undefined ? '' : String(v)); });
      });
      this.tables_[name] = { headers: headers, rows: rows, original: rows.length };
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
  flush: function () {
    var self = this;
    Object.keys(this.dirty_).forEach(function (name) {
      var t = self.tables_[name], d = self.dirty_[name], sh = self.sheet(name), w = t.headers.length;
      var norm = function (r) { r = r.slice(0, w); while (r.length < w) r.push(''); return self.safe_(r); };
      if (d.rewrite) {
        var last = sh.getLastRow();
        if (last > 1) sh.getRange(2, 1, last - 1, Math.max(w, sh.getLastColumn())).clearContent();
        if (t.rows.length) sh.getRange(2, 1, t.rows.length, w).setNumberFormat('@').setValues(t.rows.map(norm));
      } else {
        Object.keys(d.updates).forEach(function (i) { sh.getRange(Number(i) + 2, 1, 1, w).setValues([norm(t.rows[i])]); });
        var extra = t.rows.slice(t.original);
        if (extra.length) sh.getRange(t.original + 2, 1, extra.length, w).setNumberFormat('@').setValues(extra.map(norm));
      }
      t.original = t.rows.length;
    });
    this.dirty_ = {};
  }
};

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
    SheetsStorage.reset();
    try {
      var out = fn();
      SheetsStorage.flush();
      return out;
    } finally {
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
  var res = crm_().bootstrap('ChangeMe123');
  var msg = res.adminCreated
    ? 'Setup complete. Sign in as "admin" with password "ChangeMe123". You will be asked to choose a new password.'
    : 'Setup complete. Sheets and settings are up to date; existing users were not changed.';
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* run from the editor without a UI */ }
}

/** Optional: loads sample subscribers, complaints and billing so you can explore. Only runs on an empty CRM. */
function loadSampleData() {
  var res = crm_().seedSample();
  Logger.log(res.skipped ? 'Skipped: the CRM already has subscribers.' : 'Sample data loaded. Sample staff use password "Demo1234".');
}

/** Suspends subscribers whose plan expired past the grace period and clears old sessions. */
function dailyMaintenance() {
  Logger.log(JSON.stringify(crm_().runMaintenance()));
}

/** Schedules dailyMaintenance() to run every night at about 1 a.m. (script time zone). */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyMaintenance') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyMaintenance').timeBased().everyDays(1).atHour(1).create();
  Logger.log('Daily maintenance scheduled.');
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
    .addItem('Schedule daily maintenance', 'installDailyTrigger')
    .addSeparator()
    .addItem('Reset admin password', 'resetAdminPassword')
    .addToUi();
}
