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
        getValue() { apiCalls++; return ((grid[r - 1] || [])[c - 1]) ?? ''; },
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
function makeBook(id, first) {
  const tabs = {};
  if (first) tabs[first] = makeSheet(first);
  const b = {
    id, tabs,
    getId: () => id,
    getSheets: () => Object.values(tabs),
    getSheetByName: (n) => tabs[n] || null,
    insertSheet: (n) => (tabs[n] = makeSheet(n)),
  };
  return b;
}
const book = makeBook('MAIN');
const sheets = book.tabs;
const books = { MAIN: book };
let booksCreated = 0;
const cacheStore = new Map();
let cacheCalls = 0;
const scriptCache = {
  get: (k) => { cacheCalls++; return cacheStore.has(k) ? cacheStore.get(k) : null; },
  getAll: (keys) => { cacheCalls++; const o = {}; keys.forEach((k) => { if (cacheStore.has(k)) o[k] = cacheStore.get(k); }); return o; },
  put: (k, v) => { cacheCalls++; assert.ok(v.length <= 100000, 'cache value too large'); cacheStore.set(k, v); },
  putAll: (o) => { cacheCalls++; Object.entries(o).forEach(([k, v]) => { assert.ok(v.length <= 100000, 'cache value too large'); cacheStore.set(k, v); }); },
  remove: (k) => { cacheCalls++; cacheStore.delete(k); },
  removeAll: (keys) => { cacheCalls++; keys.forEach((k) => cacheStore.delete(k)); },
};
const globals = {
  CacheService: { getScriptCache: () => scriptCache },
  SpreadsheetApp: {
    getActiveSpreadsheet: () => book,
    openById: (id) => { if (!books[id]) throw new Error('no spreadsheet ' + id); return books[id]; },
    create: (title) => {
      const id = 'BOOK' + (++booksCreated);
      const b = makeBook(id, 'Sheet1');
      b.title = title;
      b.tabs.Sheet1.setName = (n) => { b.tabs[n] = b.tabs.Sheet1; delete b.tabs.Sheet1; };
      return (books[id] = b);
    },
    flush() {}, getUi() { throw new Error('no ui'); },
  },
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
  fs.readFileSync(path.join(__dirname, '..', 'backend', 'Tenancy.gs'), 'utf8') + '\n' +
  fs.readFileSync(path.join(__dirname, '..', 'backend', 'Code.gs'), 'utf8') +
  '\nreturn { doPost, doGet, setup, loadSampleData, dailyMaintenance, resetAdminPassword, resetOwnerPassword, onEdit, keepWarm, refreshCache };';
const api = new Function(...Object.keys(globals), code)(...Object.values(globals));

const post = (action, data, token, company) => JSON.parse(api.doPost({ postData: { contents: JSON.stringify({ action, data, token, company }) } }).text);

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

// ---- Cache: reads skip the spreadsheet once warm ----
api.keepWarm();
apiCalls = 0;
r = post('dashboard.stats', {}, token);
assert.ok(r.ok, r.error);
assert.strictEqual(apiCalls, 0, 'a warm read should not touch the spreadsheet');
r = post('records.list', { entity: 'subscribers', pageSize: 25 }, token);
assert.strictEqual(apiCalls, 0, 'a warm list should not touch the spreadsheet');
console.log('Warm reads: 0 Sheets API calls.');

// Warm write: only small verification reads plus the writes themselves.
apiCalls = 0;
const sub2 = post('records.list', { entity: 'subscribers', filters: { status: 'Active' }, pageSize: 2 }, token).data.rows[1];
r = post('records.create', { entity: 'tickets', data: { subscriberId: sub2.id, category: 'Other', subject: 'Cache test' } }, token);
assert.ok(r.ok, r.error);
console.log('Warm complaint create used ' + apiCalls + ' Sheets API calls.');
assert.ok(apiCalls < 15);
assert.strictEqual(post('records.get', { entity: 'tickets', id: r.data.id }, token).data.subject, 'Cache test');

// A hand edit that onEdit cannot see (e.g. sorting): the write must detect it and redo from the sheet.
const tk = sheets.Tickets.grid;
const hdr = tk[0], body = tk.slice(1).filter((row) => row.some((v) => v !== ''));
body.reverse();
tk.splice(1, tk.length - 1, ...body);
const target = post('records.list', { entity: 'tickets', q: 'Cache test' }, token).data.rows[0];
r = post('records.update', { entity: 'tickets', id: target.id, data: { priority: 'Low' } }, token);
assert.ok(r.ok, r.error);
const rowNow = sheets.Tickets.grid.find((row) => row[0] === target.id);
assert.strictEqual(rowNow[hdr.indexOf('priority')], 'Low', 'update landed on the right row after a manual sort');
assert.strictEqual(sheets.Tickets.grid.filter((row) => row[0] === target.id).length, 1, 'no duplicate rows');
assert.strictEqual(sheets.Tickets.grid.slice(1).filter((row) => row[0]).length, body.length, 'no rows lost');

// A hand-typed row appended at the bottom is not overwritten by the next append.
const extraRow = hdr.map((h) => (h === 'id' ? 'TIC-MANUAL' : h === 'subject' ? 'Typed by hand' : ''));
sheets.Tickets.grid.push(extraRow);
r = post('records.create', { entity: 'tickets', data: { subscriberId: sub2.id, category: 'Other', subject: 'After manual row' } }, token);
assert.ok(r.ok, r.error);
assert.ok(sheets.Tickets.grid.some((row) => row[0] === 'TIC-MANUAL'), 'manual row kept');
assert.ok(sheets.Tickets.grid.some((row) => row[0] === r.data.id), 'new row written');

// onEdit drops the table from the cache, so reads see hand edits.
const setRow = sheets.Settings.grid.findIndex((row) => row[0] === 'companyName');
sheets.Settings.grid[setRow][1] = 'Edited In Sheet';
api.onEdit({ range: { getSheet: () => ({ getName: () => 'Settings' }) } });
assert.strictEqual(post('public.branding', {}).data.companyName, 'Edited In Sheet');
console.log('Cache safety checks passed.');

// ---- Multiple companies ----
assert.ok(sheets._Companies && sheets._Owners, 'registry sheets created by setup');
let o = post('owner.login', { username: 'owner', password: 'ChangeMe123' });
assert.ok(o.ok && o.data.mustChangePassword, o.error);
assert.ok(post('owner.changePassword', { currentPassword: 'ChangeMe123', newPassword: 'Owner1234' }, o.data.token).ok);
const ot = o.data.token;
r = post('owner.companies.create', { name: 'Skyline Fiber', code: 'skyline', adminPassword: 'Sky12345', primaryColor: '#1D4ED8', maxUsers: 5 }, ot);
assert.ok(r.ok, r.error);
assert.strictEqual(booksCreated, 1, 'one spreadsheet per new company');
const sky = books.BOOK1;
assert.strictEqual(sky.title, 'Skyline Fiber — CRM');
assert.ok(sky.tabs.Settings && sky.tabs.Users && sky.tabs.Subscribers && !sky.tabs.Sheet1, 'company spreadsheet has the CRM tables');
assert.ok(!sky.tabs._Companies, 'registry stays in the main spreadsheet');
assert.strictEqual(sky.tabs.Users.getLastRow(), 2, 'company starts with its own admin only');
assert.strictEqual(post('public.branding', {}, null, 'skyline').data.primaryColor, '#1D4ED8');
assert.notStrictEqual(post('public.branding', {}).data.primaryColor, '#1D4ED8');
const st = post('auth.login', { username: 'admin', password: 'Sky12345' }, null, 'skyline');
assert.ok(st.ok, st.error);
assert.strictEqual(post('auth.login', { username: 'admin', password: 'Sky12345' }).ok, false, 'Skyline password does not open the main company');
const mainSubs = sheets.Subscribers.getLastRow();
assert.ok(post('auth.changePassword', { currentPassword: 'Sky12345', newPassword: 'Sky123456' }, st.data.token, 'skyline').ok);
r = post('records.create', { entity: 'leads', data: { name: 'Skyline lead', phone: '9111111111' } }, st.data.token, 'skyline');
assert.ok(r.ok, r.error);
assert.strictEqual(sky.tabs.Leads.getLastRow(), 2, 'lead written to the company spreadsheet');
assert.ok(!sheets.Leads.grid.some((row) => row[0] === r.data.id), 'nothing written to the main spreadsheet');
assert.strictEqual(sheets.Subscribers.getLastRow(), mainSubs);
const list = post('owner.companies.list', {}, ot);
assert.ok(list.ok, list.error);
assert.deepStrictEqual(list.data.map((c) => c.code).sort(), ['main', 'skyline']);
api.keepWarm();
apiCalls = 0;
assert.ok(post('records.list', { entity: 'leads' }, st.data.token, 'skyline').ok);
assert.strictEqual(apiCalls, 0, 'warm company reads skip the spreadsheet');
// A hand edit in a company spreadsheet shows after "Refresh data" in the owner console.
const skyName = sky.tabs.Settings.grid.findIndex((row) => row[0] === 'tagline');
sky.tabs.Settings.grid[skyName][1] = 'Typed in the sheet';
assert.ok(post('owner.companies.refreshCache', { id: r.ok && list.data.find((c) => c.code === 'skyline').id }, ot).ok);
assert.strictEqual(post('public.branding', {}, null, 'skyline').data.tagline, 'Typed in the sheet');
api.resetOwnerPassword();
assert.ok(post('owner.login', { username: 'owner', password: 'ChangeMe123' }).ok, 'owner password reset works');
console.log('Multi-company spreadsheet checks passed.');

api.dailyMaintenance();
api.resetAdminPassword();
assert.ok(post('auth.login', { username: 'admin', password: 'ChangeMe123' }).ok, 'reset admin password works');
assert.strictEqual(JSON.parse(api.doGet().text).ok, true);
console.log('Sheets adapter checks passed.');
