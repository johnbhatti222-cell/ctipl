// Browser test of multi-company use in the demo build: the owner console, per-company links,
// branding, isolation, plan limits, suspension and the owner opening a company's CRM.
// Usage: serve frontend/ with an empty apiUrl (demo mode) on port 8765, then: node tools/smoke-companies.js
'use strict';
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const BASE = process.env.CRM_URL || 'http://127.0.0.1:8765/';
const OUT = process.env.SHOTS || path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  const watch = (p) => {
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  };
  watch(page);
  const shot = (p, name) => p.screenshot({ path: path.join(OUT, name + '.png') });
  const toastText = async (p) => {
    const t = (await p.locator('.toast').last().textContent({ timeout: 8000 })).trim();
    await p.evaluate(() => document.querySelectorAll('.toast').forEach((x) => x.remove()));
    return t;
  };
  const brand = (p) => p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim().toUpperCase());
  async function signIn(p, code, user, pass) {
    await p.goto(BASE + '?c=' + code);
    await p.waitForSelector('input[name=username]');
    await p.fill('input[name=username]', user);
    await p.fill('input[name=password]', pass);
    await p.click('button[type=submit]');
  }
  async function signOut(p) {
    await p.click('.user-menu summary');
    await p.click('.user-pop >> text=Sign out');
    await p.waitForSelector('.login-card');
  }

  await page.goto(BASE);
  await page.evaluate(() => localStorage.clear());

  // 1. Owner console: sign in and see the demo companies.
  await page.goto(BASE + 'owner.html');
  await page.fill('input[name=username]', 'owner');
  await page.fill('input[name=password]', 'Owner1234');
  await page.click('button[type=submit]');
  await page.waitForSelector('.owner-main table');
  const names = await page.locator('.owner-main tbody tr').allTextContents();
  assert.ok(names.some((t) => t.includes('Skyline Fiber')) && names.some((t) => t.includes('(main)')), 'demo companies listed');
  await shot(page, 'c01-owner-console');

  // 2. Add a company with a 2-user limit and its own colours.
  await page.click('text=Add company');
  await page.fill('.drawer input[name=name]', 'Metro Net');
  assert.strictEqual(await page.inputValue('.drawer input[name=code]'), 'metro-net', 'code suggested from the name');
  await page.fill('.drawer input[name=code]', 'metro');
  await page.fill('.drawer input[name=adminPassword]', 'Metro1234');
  await page.fill('.drawer input[name=tagline]', 'City broadband');
  await page.evaluate(() => { const i = document.querySelector('.drawer input[name=primaryColor]'); i.value = '#7C3AED'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.fill('.drawer input[name=maxUsers]', '2');
  await page.fill('.drawer input[name=contactName]', 'Rahul Mehta');
  await page.click('.drawer >> text=Create company');
  await page.waitForSelector('text=Metro Net is ready');
  const link = await page.inputValue('.drawer .copy-link input');
  assert.ok(link.endsWith('?c=metro'), 'staff link has the company code: ' + link);
  await shot(page, 'c02-company-created');
  await page.click('.drawer >> text=Done');

  // 3. Metro's own branded sign-in, first-login password change, and the user limit.
  const staff = await context.newPage();
  watch(staff);
  await staff.goto(link);
  await staff.waitForSelector('.login-card');
  assert.ok((await staff.textContent('.login-card')).includes('Metro Net'), 'company name on sign-in');
  assert.strictEqual(await brand(staff), '#7C3AED', 'company colour on sign-in');
  await shot(staff, 'c03-metro-signin');
  await signIn(staff, 'metro', 'admin', 'Metro1234');
  await staff.waitForSelector('text=Choose a new password');
  await staff.fill('input[name=currentPassword]', 'Metro1234');
  await staff.fill('input[name=newPassword]', 'Metro12345');
  await staff.fill('input[name=confirm]', 'Metro12345');
  await staff.click('.btn-primary');
  await staff.waitForSelector('.shell');
  await staff.evaluate(() => document.querySelectorAll('.toast').forEach((x) => x.remove()));
  await staff.goto(link + '#/users');
  await staff.waitForSelector('text=1 of 2 active users');
  const addUser = async (u) => {
    await staff.click('.page-actions >> text=Add user');
    await staff.fill('.drawer input[name=username]', u);
    await staff.fill('.drawer input[name=fullName]', u + ' Kumar');
    await staff.selectOption('.drawer select[name=roleId]', 'ROL-SUPPORT');
    await staff.fill('.drawer input[name=password]', 'Temp12345');
    await staff.click('.drawer button.btn-primary');
    return toastText(staff);
  };
  assert.match(await addUser('neha'), /added/);
  assert.match(await addUser('vikram'), /allows 2 active users/);
  await shot(staff, 'c04-user-limit');
  await staff.click('.drawer >> text=Cancel');

  // 4. Isolation: Skyline has its own branding and none of Metro's or the main company's data.
  await signOut(staff);
  await signIn(staff, 'skyline', 'admin', 'Admin1234');
  await staff.waitForSelector('.shell');
  assert.strictEqual(await brand(staff), '#1D4ED8', 'Skyline colour');
  assert.ok((await staff.textContent('.sidebar')).includes('Skyline Fiber'));
  await staff.goto(BASE + '?c=skyline#/subscribers');
  await staff.waitForSelector('.list-view .empty, .list-view table');
  assert.strictEqual(await staff.locator('.list-view tbody tr').count(), 0, 'Skyline sees no other company\'s subscribers');
  await staff.goto(BASE + '?c=skyline#/users');
  await staff.waitForSelector('.panel table');
  assert.ok(!(await staff.textContent('.panel table')).includes('neha'), 'Metro staff not listed in Skyline');
  assert.strictEqual(await staff.locator('input[name=username]').count(), 0);
  // The Metro password does not open Skyline.
  await signOut(staff);
  await signIn(staff, 'skyline', 'admin', 'Metro12345');
  await staff.waitForSelector('.form-alert:not([hidden])');

  // 5. Unknown code shows the company picker; the picker opens the right company.
  await staff.goto(BASE + '?c=nobody');
  await staff.waitForSelector('text=Which company do you work for?');
  await staff.fill('input[name=code]', 'skyline');
  await staff.click('text=Continue');
  await staff.waitForSelector('.login-card');
  assert.ok((await staff.textContent('.login-card')).includes('Skyline Fiber'));
  await staff.click('text=Switch company');
  await staff.waitForSelector('text=Which company do you work for?');

  // 6. Owner suspends Metro: its staff are blocked with a clear message.
  await page.bringToFront();
  await page.click('.owner-main tbody tr:has-text("Metro Net")');
  await page.click('.drawer button:has-text("Suspend")');
  await page.click('dialog button:has-text("Suspend")');
  await page.waitForSelector('.owner-main tbody tr:has-text("Metro Net") >> text=Suspended');
  await staff.goto(link);
  await staff.waitForSelector('.form-alert:not([hidden])');
  assert.match(await staff.textContent('.form-alert'), /suspended/);
  await signIn(staff, 'metro', 'admin', 'Metro12345');
  await staff.waitForSelector('.form-alert:not([hidden])');
  assert.match(await staff.textContent('.form-alert'), /suspended/);
  await shot(staff, 'c05-suspended');

  // 7. Owner opens Skyline's CRM with full rights and changes its branding.
  await page.click('.owner-main tbody tr:has-text("Skyline Fiber")');
  const [ownerTab] = await Promise.all([context.waitForEvent('page'), page.click('.drawer >> text=Open their CRM')]);
  watch(ownerTab);
  await ownerTab.waitForSelector('.company-banner');
  assert.match(await ownerTab.textContent('.company-banner'), /Platform owner view/);
  await ownerTab.goto(BASE + '?c=skyline#/settings');
  await ownerTab.waitForSelector('input[name=tagline]');
  await ownerTab.fill('input[name=tagline]', 'Managed by the platform owner');
  await ownerTab.click('text=Save settings');
  assert.match(await toastText(ownerTab), /saved/i);
  await shot(ownerTab, 'c06-owner-in-company');
  // (This browser now holds the owner's Skyline sign-in, so the staff tab opens Skyline's CRM directly.)
  await staff.goto(BASE + '?c=skyline');
  await staff.waitForSelector('.sidebar .brand');
  assert.ok((await staff.textContent('.sidebar .brand')).includes('Managed by the platform owner'), 'branding change visible');

  // 8. The main company still works without a code.
  await signIn(staff, 'main', 'admin', 'Admin1234');
  await staff.waitForSelector('.stats');

  assert.deepStrictEqual(errors, [], errors.join('\n'));
  console.log('Multi-company browser checks passed. Screenshots in ' + OUT);
  await browser.close();
})().catch(async (e) => { console.error(e); process.exit(1); });
