// Runs the shared CRM core against an in-memory store and checks the main flows.
// Usage: node tools/test-core.js
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'backend', 'Core.gs'), 'utf8');
const createCRM = new Function(src + '\nreturn createCRM;')();

function memoryPlatform() {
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
    withLock: (fn) => fn(),
  };
}

const platform = memoryPlatform();
const crm = createCRM(platform);
let passed = 0;
function ok(res, label) {
  if (!res.ok) throw new Error(label + ' failed: ' + res.error);
  passed++;
  return res.data;
}
function bad(res, label, re) {
  assert.strictEqual(res.ok, false, label + ' should fail');
  if (re) assert.match(res.error, re, label);
  passed++;
  return res;
}
const call = (action, data, token) => crm.handle({ action, data, token });

crm.bootstrap('Admin12345');
crm.seedSample();

// --- auth ---
bad(call('auth.login', { username: 'admin', password: 'wrong' }), 'bad password', /do not match/);
let { token } = ok(call('auth.login', { username: 'admin', password: 'Admin12345' }), 'admin login');
bad(call('dashboard.stats', {}, token), 'must change password first', /Change your password/);
ok(call('auth.changePassword', { currentPassword: 'Admin12345', newPassword: 'NewAdmin123' }, token), 'change password');
const boot = ok(call('app.bootstrap', {}, token), 'bootstrap');
assert.ok(boot.permissions.includes('*'));
assert.ok(boot.lookups.plans.length >= 5);

// --- dashboard & lists ---
const dash = ok(call('dashboard.stats', {}, token), 'dashboard');
assert.ok(dash.subscribers.active > 20, 'seeded active subscribers');
assert.strictEqual(dash.billing.revenueByMonth.length, 6);
const subs = ok(call('records.list', { entity: 'subscribers', q: '', pageSize: 10 }, token), 'list subscribers');
assert.strictEqual(subs.rows.length, 10);
assert.ok(subs.rows[0].planName, 'decorated with plan name');

// --- onboarding: new subscriber through every stage ---
const plan = boot.lookups.plans[1];
const area = boot.lookups.areas[0];
const tech = boot.lookups.users.find((u) => u.roleName === 'Field Technician');
let sub = ok(call('records.create', { entity: 'subscribers', data: { name: 'Test Person', phone: '9876543210', address: '1 Test Street', planId: plan.id } }, token), 'create subscriber');
assert.strictEqual(sub.status, 'Pending');
assert.match(sub.accountNo, /^ACC-\d{5}$/);
sub = ok(call('onboarding.advance', { id: sub.id }, token), 'to KYC');
bad(call('onboarding.advance', { id: sub.id, data: { kycType: 'PAN', kycNumber: 'ABCDE1234F' } }, token), 'kyc unverified', /Confirm/);
sub = ok(call('onboarding.advance', { id: sub.id, data: { kycType: 'PAN', kycNumber: 'ABCDE1234F', kycVerified: true } }, token), 'to Feasibility');
sub = ok(call('onboarding.advance', { id: sub.id, data: { areaId: area.id, feasible: true, technicianId: tech.id, scheduledDate: '2030-01-01' } }, token), 'to Installation');
bad(call('onboarding.advance', { id: sub.id }, token), 'installation not done', /completed first/);
const wo = ok(call('records.list', { entity: 'workorders', filters: { subscriberId: sub.id } }, token), 'find WO').rows[0];
bad(call('records.update', { entity: 'workorders', id: wo.id, data: { status: 'Completed' } }, token), 'needs notes', /completion notes/);
ok(call('records.update', { entity: 'workorders', id: wo.id, data: { status: 'Completed', completionNotes: 'Installed' } }, token), 'complete WO');
sub = ok(call('onboarding.advance', { id: sub.id, data: { pppoeUsername: 'testp', onuSerial: 'ZTEG1' } }, token), 'to Activation');
sub = ok(call('onboarding.advance', { id: sub.id }, token), 'activate');
assert.strictEqual(sub.status, 'Active');
const s360 = ok(call('subscribers.get360', { id: sub.id }, token), '360');
assert.strictEqual(s360.invoices.length, 1, 'first invoice raised');
const inv = s360.invoices[0];
assert.strictEqual(inv.total, Math.round((plan.price + 1000) * 1.18 * 100) / 100);

// --- billing ---
const pay = ok(call('billing.recordPayment', { subscriberId: sub.id, amount: inv.total + 100, method: 'UPI', reference: 'X1' }, token), 'payment');
assert.match(pay.receiptNo, /^RCP-/);
const after = ok(call('subscribers.get360', { id: sub.id }, token), '360 after pay');
assert.strictEqual(after.invoices[0].status, 'Paid');
assert.strictEqual(after.subscriber.creditBalance, 100);
const renewal = ok(call('billing.createInvoice', { subscriberId: sub.id }, token), 'renewal invoice');
assert.strictEqual(renewal.paid, 100, 'credit applied to new invoice');
assert.strictEqual(renewal.status, 'Partial');
bad(call('billing.voidInvoice', { id: renewal.id, reason: 'x' }, token), 'cannot void paid', /cannot be cancelled/);
const gen = ok(call('billing.generateRenewals', { days: 7 }, token), 'bulk renewals');
assert.ok(gen.created >= 0);

// --- complaints ---
let t = ok(call('records.create', { entity: 'tickets', data: { subscriberId: sub.id, category: 'Slow speed', subject: 'Slow at night', priority: 'High' } }, token), 'create ticket');
assert.strictEqual(t.status, 'Open');
t = ok(call('records.update', { entity: 'tickets', id: t.id, data: { assignedTo: tech.id } }, token), 'assign');
assert.strictEqual(t.status, 'Assigned');
bad(call('records.update', { entity: 'tickets', id: t.id, data: { status: 'Resolved' } }, token), 'resolve without note', /resolution/);
ok(call('tickets.comment', { ticketId: t.id, comment: 'Called customer', internal: false }, token), 'comment');
t = ok(call('records.update', { entity: 'tickets', id: t.id, data: { status: 'Resolved', resolution: 'Changed Wi-Fi channel' } }, token), 'resolve');
assert.ok(t.resolvedAt);
const tdetail = ok(call('tickets.get', { id: t.id }, token), 'ticket detail');
assert.ok(tdetail.comments.length >= 4, 'system comments recorded');

// --- RBAC ---
const techLogin = ok(call('auth.login', { username: 'suresh', password: 'Demo1234' }), 'tech login');
const techTickets = ok(call('records.list', { entity: 'tickets', pageSize: 500 }, techLogin.token), 'tech tickets');
assert.ok(techTickets.rows.every((r) => r.assignedTo === tech.id || r.createdBy === tech.id), 'tech sees only own complaints');
bad(call('billing.recordPayment', { subscriberId: sub.id, amount: 10, method: 'Cash' }, techLogin.token), 'tech cannot collect', /does not allow/);
bad(call('users.list', {}, techLogin.token), 'tech cannot manage users', /does not allow/);
bad(call('records.delete', { entity: 'subscribers', id: sub.id }, token), 'delete blocked by billing', /billing history/);

// --- leads ---
let lead = ok(call('records.create', { entity: 'leads', data: { name: 'Lead Person', phone: '9123456780', interestedPlanId: plan.id } }, token), 'create lead');
const conv = ok(call('leads.convert', { id: lead.id }, token), 'convert lead');
assert.strictEqual(conv.onboardingStage, 'Application');
bad(call('leads.convert', { id: lead.id }, token), 'double convert', /already/);

// --- users & roles ---
const role = ok(call('roles.save', { name: 'Auditor', permissions: ['audit.view', 'reports.view', 'bogus.perm'] }, token), 'create role');
assert.deepStrictEqual(role.permissions, ['audit.view', 'reports.view']);
bad(call('users.create', { username: 'aud', fullName: 'Aud', roleId: role.id, password: 'short' }, token), 'weak password', /at least/);
const u = ok(call('users.create', { username: 'auditor1', fullName: 'Audit Person', roleId: role.id, password: 'Audit12345' }, token), 'create user');
const audLogin = ok(call('auth.login', { username: 'auditor1', password: 'Audit12345' }), 'auditor login');
bad(call('audit.list', {}, audLogin.token), 'forced change first', /Change your password/);
bad(call('roles.delete', { id: role.id }, token), 'role in use', /Move the users/);
ok(call('users.update', { id: u.id, data: { status: 'Disabled' } }, token), 'disable user');
bad(call('audit.list', {}, audLogin.token), 'disabled session revoked', /sign in|disabled|expired/i);

// --- lockout ---
for (let i = 0; i < 5; i++) call('auth.login', { username: 'kavya', password: 'nope' });
bad(call('auth.login', { username: 'kavya', password: 'Demo1234' }), 'locked out', /Too many/);
ok(call('users.unlock', { id: boot.lookups.users.find((x) => x.name === 'Kavya Rao').id }, token), 'unlock');
ok(call('auth.login', { username: 'kavya', password: 'Demo1234' }), 'login after unlock');

// --- settings, reports, search, audit ---
ok(call('settings.update', { values: { companyName: 'Acme Fibre', primaryColor: '#123456' } }, token), 'branding');
bad(call('settings.update', { values: { primaryColor: 'blue' } }, token), 'bad colour', /hex/);
assert.strictEqual(ok(call('public.branding', {}), 'public branding').companyName, 'Acme Fibre');
['subscribers', 'tickets', 'collections', 'leads'].forEach((type) => {
  const r = ok(call('reports.run', { type }, token), 'report ' + type);
  assert.ok(r.sections.length >= 3);
});
assert.ok(ok(call('search', { q: 'test person' }, token), 'search').length >= 1);
assert.ok(ok(call('audit.list', {}, token), 'audit').total > 10);
ok(call('billing.runMaintenance', {}, token), 'maintenance');
ok(call('auth.logout', {}, token), 'logout');
bad(call('dashboard.stats', {}, token), 'after logout', /sign in|expired/i);

console.log('All ' + passed + ' checks passed.');
