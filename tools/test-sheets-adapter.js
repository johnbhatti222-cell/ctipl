// Runs Code.gs + Core.gs against a simulated Google Sheets / Apps Script runtime.
// Usage: node tools/test-sheets-adapter.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

let apiCalls = 0;
function makeSheet(name) {
  const grid = []; // grid[r][c] strings, 0-based
  const sheet = {
    name, grid,
    getLastRow() { for (let r = grid.length - 1; r >= 0; r--) if ((grid[r] || []).some((v) => v !== '')) return r + 1; return 0; },
    getLastColumn() { let m = 0; grid.forEach((row) => row.forEach((v, c) => { if (v !== '') m = Math.max(m, c + 1); })); return m; },
    getMaxRows() { return Math.max(1000, grid.length); },
    setFrozenRows() {},
    deleteRow(r) { apiCalls++; grid.splice(r - 1, 1); },
    getDataRange() { return sheet.getRange(1, 1, Math.max(1, sheet.getLastRow()), Math.max(1, sheet.getLastColumn())); },
    getRange(r, c, nr = 1, nc = 1) {
      const range = {
        setValues(vals) {
          apiCalls++;
          assert.strictEqual(vals.length, nr, 'row count mismatch');
          vals.forEach((row, i) => {
            assert.strictEqual(row.length, nc, 'column count mismatch');
            row.forEach((v, j) => {
              grid[r - 1 + i] = grid[r - 1 + i] || [];
              let s = String(v);
              if (s.startsWith("'")) s = s.slice(1); // Sheets hides the leading apostrophe
              grid[r - 1 + i][c - 1 + j] = s;
            });
          });
          return range;
        },
        setValue(v) { return range.setValues([[v]]); },
        getValues() {
          apiCalls++;
          const out = [];
          for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push(((grid[r - 1 + i] || [])[c - 1 + j]) ?? ''); out.push(row); }
          return out;
        },
        clearContent() { apiCalls++; for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (grid[r - 1 + i]) grid[r - 1 + i][c - 1 + j] = ''; return range; },
        setNumberFormat() { return range; }, setFontWeight() { return range; }, setBackground() { return range; },
      };
      return range;
    },
  };
  return sheet;
}
const sheets = {};
const book = {
  getSheetByName: (n) => sheets[n] || null,
  insertSheet: (n) => (sheets[n] = makeSheet(n)),
};
const globals = {
  SpreadsheetApp: { getActiveSpreadsheet: () => book, openById: () => book, flush() {}, getUi() { throw new Error('no ui'); } },
  PropertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  Utilities: {
    DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
    computeDigest: (alg, text) => Array.from(crypto.createHash('sha256').update(text, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
    getUuid: () => crypto.randomUUID(),
  },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ setMimeType: () => ({ text: t }) }) },
  Logger: { log() {} },
  ScriptApp: {},
};
const code = fs.readFileSync(path.join(__dirname, '..', 'backend', 'Core.gs'), 'utf8') + '\n' +
  fs.readFileSync(path.join(__dirname, '..', 'backend', 'Code.gs'), 'utf8') +
  '\nreturn { doPost, doGet, setup, loadSampleData, dailyMaintenance, resetAdminPassword };';
const api = new Function(...Object.keys(globals), code)(...Object.values(globals));

const post = (action, data, token) => JSON.parse(api.doPost({ postData: { contents: JSON.stringify({ action, data, token }) } }).text);

api.setup();
assert.ok(sheets.Users && sheets.Subscribers && sheets.AuditLog, 'sheets created');
apiCalls = 0;
api.loadSampleData();
console.log('Sample data load used ' + apiCalls + ' Sheets API calls.');
assert.ok(apiCalls < 200, 'sample data should be written in batches');
assert.ok(sheets.Subscribers.getLastRow() > 40);

let r = post('auth.login', { username: 'admin', password: 'ChangeMe123' });
assert.ok(r.ok, r.error);
const token = r.data.token;
assert.ok(post('auth.changePassword', { currentPassword: 'ChangeMe123', newPassword: 'Better12345' }, token).ok);

// Phone numbers and formula-looking text survive as plain text.
r = post('records.create', { entity: 'subscribers', data: { name: '=HYPERLINK("x")', phone: '+91 98765 43210', address: '007 Bond Street' } }, token);
assert.ok(r.ok, r.error);
const back = post('records.get', { entity: 'subscribers', id: r.data.id }, token).data;
assert.strictEqual(back.name, '=HYPERLINK("x")');
assert.strictEqual(back.phone, '+91 98765 43210');

// A failing request writes nothing (all-or-nothing).
const before = sheets.Tickets.getLastRow();
r = post('records.create', { entity: 'tickets', data: { subscriberId: 'SUB-NOPE', category: 'Other', subject: 'x' } }, token);
assert.strictEqual(r.ok, false);
assert.strictEqual(sheets.Tickets.getLastRow(), before);

// Failed logins are still counted, so lockout works.
for (let i = 0; i < 5; i++) post('auth.login', { username: 'kavya', password: 'wrong' });
r = post('auth.login', { username: 'kavya', password: 'Demo1234' });
assert.strictEqual(r.ok, false);
assert.match(r.error, /Too many/);

// Deletes rewrite the sheet correctly.
const lead = post('records.create', { entity: 'leads', data: { name: 'Delete Me', phone: '9000000000' } }, token).data;
const leadsBefore = sheets.Leads.getLastRow();
assert.ok(post('records.delete', { entity: 'leads', id: lead.id }, token).ok);
assert.strictEqual(sheets.Leads.getLastRow(), leadsBefore - 1);
assert.strictEqual(post('records.get', { entity: 'leads', id: lead.id }, token).ok, false);

// Payment updates several rows in one request.
const sub = post('records.list', { entity: 'subscribers', filters: { status: 'Active' }, pageSize: 1 }, token).data.rows[0];
const inv = post('billing.createInvoice', { subscriberId: sub.id }, token).data;
r = post('billing.recordPayment', { subscriberId: sub.id, invoiceId: inv.id, amount: inv.total, method: 'Cash' }, token);
assert.ok(r.ok, r.error);
assert.strictEqual(post('records.get', { entity: 'invoices', id: inv.id }, token).data.status, 'Paid');

api.dailyMaintenance();
api.resetAdminPassword();
assert.ok(post('auth.login', { username: 'admin', password: 'ChangeMe123' }).ok, 'reset admin password works');
assert.strictEqual(JSON.parse(api.doGet().text).ok, true);
console.log('Sheets adapter checks passed.');
