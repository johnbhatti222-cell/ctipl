// Checks the browser's speed features against a slow fake server: the read cache,
// the quiet redraw when the server has newer data, and prefetching of screens.
// The fake server runs the real core in memory and answers after a delay, like Apps Script.
// Usage: node tools/test-live-client.js
'use strict';
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const DELAY = 900; // milliseconds per server call
const FRONTEND = path.join(__dirname, '..', 'frontend');
const src = fs.readFileSync(path.join(__dirname, '..', 'backend', 'Core.gs'), 'utf8');
const createCRM = new Function(src + '\nreturn createCRM;')();

const tables = {};
const crm = createCRM({
  storage: {
    ensureTable(name, headers) {
      if (!tables[name]) tables[name] = { headers: headers.slice(), rows: [] };
      headers.forEach((h) => { if (!tables[name].headers.includes(h)) tables[name].headers.push(h); });
    },
    readTable(name) { const t = tables[name] || { headers: [], rows: [] }; return { headers: t.headers.slice(), rows: t.rows.map((r) => r.slice()) }; },
    appendRow(name, values) { tables[name].rows.push(values.map(String)); },
    writeRow(name, i, values) { tables[name].rows[i] = values.map(String); },
    deleteRow(name, i) { tables[name].rows.splice(i, 1); },
  },
  sha256Hex: (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex'),
  uuid: () => crypto.randomUUID(),
  withLock: (fn) => fn(),
});
crm.bootstrap('Admin1234');
crm.seedSample();
{ // skip the first-sign-in password change
  const u = tables.Users; const c = u.headers.indexOf('mustChangePassword');
  u.rows.forEach((r) => { r[c] = ''; });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const calls = [];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('http://crm.local/**', (r) => {
    let p = new URL(r.request().url()).pathname.replace(/^\/+/, '') || 'index.html';
    if (p === 'js/config.js') return r.fulfill({ status: 200, contentType: 'text/javascript', body: "window.CRM_CONFIG = { apiUrl: 'https://api.local/exec' };" });
    const file = path.join(FRONTEND, p);
    if (!file.startsWith(FRONTEND) || !fs.existsSync(file)) return r.fulfill({ status: 404, body: '' });
    r.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.route('https://api.local/**', async (r) => {
    const body = JSON.parse(r.request().postData());
    calls.push(body.action + (body.data && body.data.entity ? ':' + body.data.entity : ''));
    await new Promise((res) => setTimeout(res, DELAY));
    r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(crm.handle(body)) });
  });
  const timeTo = async (fn, selector) => { const t = Date.now(); await fn(); await page.waitForSelector(selector, { timeout: 15000 }); return Date.now() - t; };

  // Sign in: the first screen needs the server.
  await page.goto('http://crm.local/');
  await page.fill('input[name=username]', 'admin');
  await page.fill('input[name=password]', 'Admin1234');
  await page.click('button[type=submit]');
  await page.waitForSelector('.stats', { timeout: 20000 });

  // Prefetch: while idle, the next screens load in the background.
  await page.waitForTimeout(12000);
  const prefetched = calls.filter((c) => c === 'records.list:subscribers').length;
  assert.ok(prefetched >= 1, 'subscribers list was not prefetched');
  const tSubs = await timeTo(() => page.click('a.nav-item[data-path=subscribers]'), '.list-view table');
  console.log(`Subscribers after prefetch: ${tSubs} ms`);
  assert.ok(tSubs < 400, 'prefetched screen was slow: ' + tSubs);

  // Going back to a visited screen is instant.
  await page.click('a.nav-item[data-path=tickets]');
  await page.waitForSelector('.list-view table', { timeout: 15000 });
  const tBack = await timeTo(() => page.click('a.nav-item[data-path=dashboard]'), '.stats');
  console.log(`Dashboard revisit: ${tBack} ms`);
  assert.ok(tBack < 400, 'cached screen was slow: ' + tBack);

  // Reloading the page starts from the cached copy.
  const tReload = await timeTo(() => page.reload(), '.shell .stats');
  console.log(`Reload to dashboard: ${tReload} ms`);
  assert.ok(tReload < DELAY, 'reload waited for the server: ' + tReload);

  // Someone else changes data: the cached list shows first, then the new row appears by itself.
  const token = await page.evaluate(() => localStorage.getItem('ispcrm.token'));
  const sub = crm.handle({ action: 'records.list', token, data: { entity: 'subscribers', pageSize: 1 } }).data.rows[0];
  const made = crm.handle({ action: 'records.create', token, data: { entity: 'tickets', data: { subscriberId: sub.id, category: 'No internet', priority: 'High', subject: 'Raised by another user' } } });
  assert.ok(made.ok, made.error);
  await page.waitForTimeout(3500); // let the cached copy age past its fresh window
  await page.click('a.nav-item[data-path=tickets]');
  await page.waitForSelector('.list-view table', { timeout: 2000 });
  await page.waitForSelector('text=Raised by another user', { timeout: DELAY * 4 });
  console.log('Change by another user appeared without a reload.');

  // A write clears the copy, so your own change always shows.
  await page.click('a.nav-item[data-path=subscribers]');
  await page.waitForSelector('.list-view table');
  const before = calls.length;
  await page.evaluate(async () => { const m = await import('./js/api.js'); await m.api('records.create', { entity: 'leads', data: { name: 'Cache Check Lead', phone: '0300 1234567', source: 'Walk-in' } }); });
  await page.click('a.nav-item[data-path=leads]');
  await page.waitForSelector('text=Cache Check Lead', { timeout: DELAY * 4 });
  assert.ok(calls.length > before + 1, 'leads list did not go back to the server after a write');
  console.log('Own write shows at once on the next screen.');

  // Signing out clears the copy.
  await page.click('.user-menu summary');
  await page.click('text=Sign out');
  await page.waitForSelector('.login-card');
  assert.strictEqual(await page.evaluate(() => localStorage.getItem('ispcrm.cache')), null, 'cache kept after sign-out');

  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join('; '));
  console.log(`Live client checks passed (${calls.length} server calls).`);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
