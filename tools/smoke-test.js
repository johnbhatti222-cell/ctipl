// Browser smoke test of the demo build: signs in as each role, opens every screen,
// runs the key flows and fails on any page error. Saves screenshots to ./screenshots.
// Usage: serve frontend/ (python3 -m http.server 8765 -d frontend) then: node tools/smoke-test.js
'use strict';
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const BASE = process.env.CRM_URL || 'http://127.0.0.1:8765/';
const OUT = process.env.SHOTS || path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  const shot = (name) => page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: false });
  const clearToasts = () => page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
  const toast = async () => {
    const t = (await page.locator('.toast').last().textContent({ timeout: 8000 })).trim();
    if (await page.locator('.toast.tone-critical').count()) errors.push('error toast: ' + t);
    await clearToasts();
    return t;
  };

  async function login(u, p) {
    await page.goto(BASE);
    await page.evaluate(() => localStorage.removeItem('ispcrm.token'));
    await page.goto(BASE);
    await page.fill('input[name=username]', u);
    await page.fill('input[name=password]', p);
    await page.click('button[type=submit]');
    await page.waitForSelector('.shell', { timeout: 30000 });
  }

  await page.goto(BASE);
  await page.evaluate(() => Object.keys(localStorage).forEach((k) => localStorage.removeItem(k)));
  await page.goto(BASE);
  await page.waitForSelector('.login-card');
  await shot('01-login');

  await login('admin', 'Admin1234');
  await page.waitForSelector('.stats');
  await shot('02-dashboard');

  const screens = ['onboarding', 'subscribers', 'tickets', 'workorders', 'leads', 'invoices', 'payments', 'plans', 'network', 'inventory', 'reports', 'users', 'roles', 'settings', 'audit'];
  for (const s of screens) {
    await page.goto(BASE + '#/' + s);
    await page.waitForFunction(() => !document.querySelector('.content .loading'), null, { timeout: 15000 });
    await page.waitForTimeout(300);
    const empty = await page.locator('.content .empty-title').allTextContents();
    if (empty.some((t) => /could not load/.test(t))) errors.push(`screen ${s}: ${empty.join(' ')}`);
    await shot('screen-' + s);
  }

  // Subscriber 360
  await page.goto(BASE + '#/subscribers');
  await page.locator('tr.clickable').first().click();
  await page.waitForSelector('.summary-strip');
  await shot('03-subscriber-360');
  for (const tab of ['Complaints', 'Billing', 'Activity']) { await page.getByRole('tab', { name: new RegExp(tab) }).click(); await page.waitForTimeout(150); }

  // New application through onboarding
  await page.goto(BASE + '#/onboarding');
  await page.click('text=New application');
  await page.fill('.drawer input[name=name]', 'Smoke Test');
  await page.fill('.drawer input[name=phone]', '9800011122');
  await page.fill('.drawer textarea[name=address]', '12 Test Lane');
  await page.selectOption('.drawer select[name=planId]', { index: 1 });
  await page.click('.drawer .btn-primary');
  console.log('create application:', await toast());
  await page.goto(BASE + '#/onboarding');
  await page.waitForSelector('.kanban');
  await shot('04-onboarding');
  await page.locator('.kcard', { hasText: 'Smoke Test' }).click();
  await page.waitForSelector('.drawer .stepper');
  await shot('05-onboarding-card');
  await page.click('.drawer-foot .btn-primary');
  console.log('advance:', await toast());

  // Complaint flow
  await page.goto(BASE + '#/tickets');
  await page.click('text=Log complaint');
  await page.fill('.drawer .picker input[type=search]', 'aarav');
  await page.locator('.picker-hit').first().click();
  await page.selectOption('.drawer select[name=category]', 'Slow speed');
  await page.fill('.drawer input[name=subject]', 'Speed drops at night');
  await page.click('.drawer .btn-primary');
  console.log('ticket:', await toast());
  await page.waitForSelector('.thread');
  await page.fill('.composer textarea', 'Called the customer, checking line.');
  await page.click('.composer .btn-primary');
  console.log('comment:', await toast());
  await page.waitForTimeout(400);
  await shot('06-ticket');

  // Payment + receipt
  await page.goto(BASE + '#/payments');
  await page.click('.page-actions >> text=Record payment');
  await page.fill('.drawer .picker input[type=search]', 'diya');
  await page.locator('.picker-hit').first().click();
  await page.fill('.drawer input[name=amount]', '500');
  await page.click('.drawer .btn-primary');
  console.log('payment:', await toast());
  await page.goto(BASE + '#/invoices');
  await page.locator('tr.clickable').first().click();
  await page.waitForSelector('.doc');
  await shot('07-invoice');

  // Branding
  await page.goto(BASE + '#/settings');
  await page.fill('input[name=companyName]', 'Skyline Fibre');
  await page.evaluate(() => { const i = document.querySelector('input[name=primaryColor]'); i.value = '#3B3B98'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('.page-head .btn-primary').click();
  console.log('settings:', await toast());
  await page.goto(BASE + '#/dashboard');
  await page.waitForSelector('.stats');
  await shot('08-rebranded');
  // put the brand back
  await page.goto(BASE + '#/settings');
  await page.fill('input[name=companyName]', 'Demo Broadband');
  await page.evaluate(() => { const i = document.querySelector('input[name=primaryColor]'); i.value = '#0b6e69'; });
  await page.locator('.page-head .btn-primary').click();
  await toast();

  // Role-based access
  for (const [u, expectHidden] of [['suresh', 'Invoices'], ['rohit', 'Users'], ['kavya', 'Complaints']]) {
    await login(u, 'Demo1234');
    const navText = await page.locator('.nav').textContent();
    if (navText.includes(expectHidden)) errors.push(`${u} should not see ${expectHidden}`);
    await page.waitForTimeout(400);
    await shot('role-' + u);
  }

  // Mobile
  await page.setViewportSize({ width: 390, height: 844 });
  await login('admin', 'Admin1234');
  await page.waitForSelector('.stats');
  await shot('09-mobile');

  await browser.close();
  if (errors.length) { console.error('ERRORS:\n' + errors.join('\n')); process.exit(1); }
  console.log('Smoke test passed. Screenshots in ' + OUT);
})().catch((e) => { console.error(e); process.exit(1); });
