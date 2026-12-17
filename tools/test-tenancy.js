// Tests the multi-company host (backend/Tenancy.gs) with in-memory stores:
// company isolation, branding, plan limits, suspension and expiry, and the owner console.
// Usage: node tools/test-tenancy.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const load = (f, name) => new Function(fs.readFileSync(path.join(__dirname, '..', 'backend', f), 'utf8') + '\nreturn ' + name + ';')();
const createCRM = load('Core.gs', 'createCRM');
const createHost = load('Tenancy.gs', 'createHost');

function memoryStore() {
  const tables = {};
  return {
    tables,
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
    withLock(fn) {
      // All-or-nothing, like the Sheets adapter.
      const snap = JSON.stringify(tables);
      try { return fn(); } catch (e) { const back = JSON.parse(snap); Object.keys(tables).forEach((k) => delete tables[k]); Object.assign(tables, back); throw e; }
    },
  };
}

// The main spreadsheet holds the registry and the original (default) company.
const main = memoryStore();
const stores = { '': main };
let created = 0;
const host = createHost({
  registry: main,
  openStore: (id) => { if (!stores[id]) throw new Error('No store ' + id); return stores[id]; },
  createStore: () => { const id = 'store-' + (++created); stores[id] = memoryStore(); return id; },
  clearStoreCache: () => {},
  createCRM,
});

let passed = 0;
const call = (req) => host.handle(req);
function ok(res, label) { if (!res.ok) throw new Error(label + ' failed: ' + res.error); passed++; return res.data; }
function bad(res, label, re, code) {
  if (res.ok) throw new Error(label + ' should have failed');
  if (re && !re.test(res.error)) throw new Error(label + ': unexpected error "' + res.error + '"');
  if (code) assert.strictEqual(res.code, code, label + ' code');
  passed++;
}

// An existing single-company CRM, as it was before the upgrade.
createCRM(main).bootstrap('Admin1234');
const mainAdmin = main.tables.Users.rows[0];
mainAdmin[main.tables.Users.headers.indexOf('mustChangePassword')] = 'false';

// 1. Upgrade: the first request creates the registry; old links without a company code keep working.
const b0 = ok(call({ action: 'public.branding' }), 'branding without a company code');
assert.strictEqual(b0.companyCode, 'main');
const mainTok = ok(call({ action: 'auth.login', data: { username: 'admin', password: 'Admin1234' } }), 'old login').token;
ok(call({ action: 'app.bootstrap', token: mainTok }), 'old session');
ok(call({ action: 'app.bootstrap', token: mainTok, company: 'main' }), 'same company by code');
bad(call({ action: 'public.branding', company: 'nobody' }), 'unknown company', /no company with the code "nobody"/, 'COMPANY');

// 2. Owner console: created by setup with a temporary password that must be changed.
assert.strictEqual(host.ensureOwner('ChangeMe123').created, true);
assert.strictEqual(host.ensureOwner('Other123').created, false);
bad(call({ action: 'owner.login', data: { username: 'owner', password: 'wrong' } }), 'owner wrong password', /do not match/, 'AUTH');
let own = ok(call({ action: 'owner.login', data: { username: 'owner', password: 'ChangeMe123' } }), 'owner login');
assert.strictEqual(own.mustChangePassword, true);
bad(call({ action: 'owner.companies.list', token: own.token }), 'owner must change password first', /Change your password/, 'PASSWORD_CHANGE');
ok(call({ action: 'owner.changePassword', token: own.token, data: { currentPassword: 'ChangeMe123', newPassword: 'Owner1234' } }), 'owner password change');
const ot = own.token;
bad(call({ action: 'owner.companies.list' }), 'owner list needs sign-in', /sign in/, 'AUTH');
bad(call({ action: 'owner.companies.list', token: mainTok }), 'staff token is not an owner token', /sign in/, 'AUTH');
let list = ok(call({ action: 'owner.companies.list', token: ot }), 'list companies');
assert.strictEqual(list.length, 1);
assert.strictEqual(list[0].users, 1);

// 3. New companies get their own store, admin and branding.
const sky = ok(call({ action: 'owner.companies.create', token: ot, data: {
  name: 'Skyline Fiber', code: 'Skyline', adminPassword: 'Sky12345', maxUsers: 3, maxSubscribers: 2, expiresOn: '2099-12-31',
  primaryColor: '#1D4ED8', accentColor: '#F59E0B', tagline: 'Fast homes' } }), 'create Skyline');
assert.strictEqual(sky.code, 'skyline');
bad(call({ action: 'owner.companies.create', token: ot, data: { name: 'Copy', code: 'skyline', adminPassword: 'Abc12345' } }), 'duplicate code', /already uses/);
bad(call({ action: 'owner.companies.create', token: ot, data: { name: 'Bad', code: 'x', adminPassword: 'Abc12345' } }), 'short code', /2–30/);
bad(call({ action: 'owner.companies.create', token: ot, data: { name: 'Bad', code: 'owner', adminPassword: 'Abc12345' } }), 'reserved code', /reserved/);
bad(call({ action: 'owner.companies.create', token: ot, data: { name: 'Weak', code: 'weak', adminPassword: 'short' } }), 'weak admin password', /8 characters/);
assert.strictEqual(created, 1, 'a failed create must not make a store');
const metro = ok(call({ action: 'owner.companies.create', token: ot, data: { name: 'Metro Net', code: 'metro', adminPassword: 'Metro1234', sampleData: true } }), 'create Metro with sample data');

const skyBrand = ok(call({ action: 'public.branding', company: 'skyline' }), 'Skyline branding');
assert.strictEqual(skyBrand.companyName, 'Skyline Fiber');
assert.strictEqual(skyBrand.primaryColor, '#1D4ED8');
assert.notStrictEqual(ok(call({ action: 'public.branding' }), 'main branding').primaryColor, '#1D4ED8');

// 4. Isolation: each company's staff and data stay in its own store.
bad(call({ action: 'auth.login', company: 'skyline', data: { username: 'admin', password: 'Admin1234' } }), 'main password does not open Skyline', /do not match/);
const skyAdminTok = ok(call({ action: 'auth.login', company: 'skyline', data: { username: 'admin', password: 'Sky12345' } }), 'Skyline admin login').token;
bad(call({ action: 'app.bootstrap', company: 'skyline', token: mainTok }), 'main session does not work in Skyline', /expired/, 'AUTH');
bad(call({ action: 'app.bootstrap', company: 'metro', token: skyAdminTok }), 'Skyline session does not work in Metro', /expired/, 'AUTH');
assert.ok(ok(call({ action: 'records.list', company: 'metro', token: ok(call({ action: 'auth.login', company: 'metro', data: { username: 'meera', password: 'Demo1234' } }), 'Metro staff login').token, data: { entity: 'subscribers' } }), 'Metro subscribers').total > 0);

// 5. Plan limits: 3 users and 2 subscribers for Skyline.
ok(call({ action: 'auth.changePassword', company: 'skyline', token: skyAdminTok, data: { currentPassword: 'Sky12345', newPassword: 'Sky123456' } }), 'Skyline admin password');
const sk = (action, data) => call({ action, company: 'skyline', token: skyAdminTok, data });
const boot = ok(sk('app.bootstrap'), 'Skyline bootstrap');
assert.deepStrictEqual([boot.company.maxUsers, boot.company.users, boot.company.maxSubscribers], [3, 1, 2]);
ok(sk('users.create', { username: 'amy', fullName: 'Amy', roleId: 'ROL-SUPPORT', password: 'Amy12345' }), 'user 2');
const ben = ok(sk('users.create', { username: 'ben', fullName: 'Ben', roleId: 'ROL-SUPPORT', password: 'Ben12345' }), 'user 3');
bad(sk('users.create', { username: 'cal', fullName: 'Cal', roleId: 'ROL-SUPPORT', password: 'Cal12345' }), 'user limit', /allows 3 active users/, 'LIMIT');
ok(sk('users.create', { username: 'cal', fullName: 'Cal', roleId: 'ROL-SUPPORT', password: 'Cal12345', status: 'Disabled' }), 'disabled users do not count');
bad(sk('users.update', { id: ok(sk('users.list'), 'users').find((u) => u.username === 'cal').id, data: { status: 'Active' } }), 'enabling past the limit', /allows 3/);
ok(sk('users.update', { id: ben.id, data: { status: 'Disabled' } }), 'free a seat');
ok(sk('users.update', { id: ok(sk('users.list'), 'users').find((u) => u.username === 'cal').id, data: { status: 'Active' } }), 'use the seat');
const area = ok(sk('records.create', { entity: 'areas', data: { name: 'North', type: 'Area' } }), 'area');
const plan = ok(sk('records.create', { entity: 'plans', data: { name: 'Home 50', price: 500, validityDays: 30, speedMbps: 50 } }), 'plan');
const subData = (n) => ({ entity: 'subscribers', data: { name: 'Sub ' + n, phone: '0300000000' + n, address: 'Street ' + n, areaId: area.id, planId: plan.id, connectionType: 'FTTH' } });
ok(sk('records.create', subData(1)), 'subscriber 1');
ok(sk('records.create', subData(2)), 'subscriber 2');
bad(sk('records.create', subData(3)), 'subscriber limit', /allows 2 subscribers/, 'LIMIT');
ok(call({ action: 'owner.companies.update', token: ot, data: { id: sky.id, data: { maxSubscribers: 0 } } }), 'remove the subscriber limit');
ok(sk('records.create', subData(3)), 'subscriber 3 after the limit was lifted');

// 6. Owner opens a company's CRM with full rights, without a staff account there.
const ownerInSky = (action, data) => call({ action, company: 'skyline', token: 'own.' + ot, data });
const ob = ok(ownerInSky('app.bootstrap'), 'owner opens Skyline');
assert.deepStrictEqual(ob.permissions, ['*']);
assert.strictEqual(ob.platformOwner, true);
ok(ownerInSky('settings.update', { values: { tagline: 'Set by the owner' } }), 'owner edits Skyline branding');
assert.strictEqual(ok(call({ action: 'public.branding', company: 'skyline' }), 'branding').tagline, 'Set by the owner');
ok(ownerInSky('roles.save', { name: 'Night shift', permissions: ['tickets.view'] }), 'owner manages roles');
ok(ownerInSky('auth.logout'), 'owner logout from a company does nothing harmful');
bad(call({ action: 'app.bootstrap', company: 'skyline', token: 'own.fake' }), 'fake owner token', /owner session has expired/, 'AUTH');
const audit = ok(sk('audit.list', {}), 'Skyline audit');
assert.ok(audit.rows.some((a) => a.username === 'platform.owner'), 'owner actions are audited');

// 7. Suspension and expiry block staff but keep the branded sign-in page.
bad(call({ action: 'owner.companies.update', token: ot, data: { id: list[0].id, data: { status: 'Suspended' } } }), 'main cannot be suspended', /cannot be suspended/);
ok(call({ action: 'owner.companies.update', token: ot, data: { id: sky.id, data: { status: 'Suspended' } } }), 'suspend Skyline');
bad(sk('app.bootstrap'), 'suspended company', /suspended/, 'AUTH');
bad(call({ action: 'auth.login', company: 'skyline', data: { username: 'amy', password: 'Amy12345' } }), 'suspended login', /suspended/, 'AUTH');
bad(call({ action: 'auth.login', company: 'skyline', token: 'own.fake', data: { username: 'amy', password: 'Amy12345' } }), 'fake owner token does not bypass suspension', /suspended/);
assert.match(ok(call({ action: 'public.branding', company: 'skyline' }), 'suspended branding').notice, /suspended/);
ok(ownerInSky('app.bootstrap'), 'owner can still open a suspended company');
ok(call({ action: 'owner.companies.update', token: ot, data: { id: sky.id, data: { status: 'Active', expiresOn: '2020-01-01' } } }), 'expired Skyline');
bad(sk('app.bootstrap'), 'expired company', /ended on 2020-01-01/, 'AUTH');
ok(call({ action: 'owner.companies.update', token: ot, data: { id: sky.id, data: { expiresOn: '' } } }), 'renew Skyline');
ok(sk('app.bootstrap'), 'renewed company works');
ok(call({ action: 'app.bootstrap', token: mainTok }), 'main company unaffected throughout');

// 8. Owner tools: list with usage, rename, reset a company admin.
list = ok(call({ action: 'owner.companies.list', token: ot }), 'list');
assert.deepStrictEqual(list.map((c) => c.code).sort(), ['main', 'metro', 'skyline']);
const skyRow = list.find((c) => c.code === 'skyline');
assert.deepStrictEqual([skyRow.users, skyRow.subscribers], [3, 3]);
ok(call({ action: 'owner.companies.update', token: ot, data: { id: sky.id, data: { name: 'Skyline Fibre' } } }), 'rename');
assert.strictEqual(ok(call({ action: 'public.branding', company: 'skyline' }), 'renamed branding').companyName, 'Skyline Fibre');
bad(call({ action: 'owner.companies.update', token: ot, data: { id: sky.id, data: { code: 'metro' } } }), 'code clash on update', /already uses/);
for (let i = 0; i < 5; i++) call({ action: 'auth.login', company: 'skyline', data: { username: 'admin', password: 'nope' } });
bad(call({ action: 'auth.login', company: 'skyline', data: { username: 'admin', password: 'Sky123456' } }), 'admin locked out', /Too many/);
assert.strictEqual(ok(call({ action: 'owner.companies.resetAdmin', token: ot, data: { id: sky.id, password: 'Fresh1234' } }), 'reset admin').username, 'admin');
ok(call({ action: 'auth.login', company: 'skyline', data: { username: 'admin', password: 'Fresh1234' } }), 'admin back in with the new password');

// 9. Owner sign-out and password reset from Apps Script.
ok(call({ action: 'owner.logout', token: ot }), 'owner logout');
bad(call({ action: 'owner.companies.list', token: ot }), 'owner token gone', /sign in/);
bad(call({ action: 'app.bootstrap', company: 'skyline', token: 'own.' + ot }), 'owner token gone in companies too', /expired/);
host.resetOwnerPassword('Reset1234');
own = ok(call({ action: 'owner.login', data: { username: 'owner', password: 'Reset1234' } }), 'login after reset');
assert.strictEqual(own.mustChangePassword, true);
const each = host.eachCompany((crm) => crm.usage().users);
assert.strictEqual(each.length, 3);
passed++;

console.log(`All ${passed} multi-company checks passed.`);
