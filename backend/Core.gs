/**
 * ISP CRM — core business logic.
 *
 * This one file runs in two places, unchanged:
 *   1. Google Apps Script (as Core.gs), where Code.gs gives it a Google Sheets storage adapter.
 *   2. The browser demo (as frontend/js/crm-core.js), where demo-platform.js gives it localStorage.
 *
 * Keep it a plain script: no import/export, no DOM, no Apps Script services.
 * Everything platform-specific goes through the `platform` object:
 *   platform.storage.ensureTable(name, headers)
 *   platform.storage.readTable(name)            -> { headers: [], rows: [[string]] }
 *   platform.storage.appendRow(name, values)
 *   platform.storage.writeRow(name, rowIndex, values)   (rowIndex is 0-based, header excluded)
 *   platform.storage.deleteRow(name, rowIndex)
 *   platform.sha256Hex(text)   platform.uuid()   platform.withLock(fn)
 * Optional, supplied by the multi-company host (Tenancy.gs):
 *   platform.authenticate(token) -> { user, perms } for a platform-owner token, or null
 *   platform.limits()            -> { maxUsers, maxSubscribers }  (0 = no limit)
 *   platform.companyInfo()       -> { code, name, expiresOn, maxUsers, maxSubscribers }
 */
var CRM_VERSION = '1.0.0';

function createCRM(platform) {
  'use strict';

  /* =====================================================================
   * Schema
   * ===================================================================== */
  var SCHEMA_DEF = {
    Settings: 'key,value',
    Roles: 'id,name,description,permissions:j,system:b,createdAt,updatedAt',
    Users: 'id,username,fullName,email,phone,roleId,status,passwordHash,salt,mustChangePassword:b,failedAttempts:n,lockedUntil,lastLogin,createdAt,updatedAt',
    Sessions: 'token,userId,createdAt,expiresAt,lastSeen',
    Areas: 'id,code,name,type,parentId,address,capacity:n,status,notes,createdAt,updatedAt',
    Plans: 'id,code,name,connectionType,speedDown:n,speedUp:n,dataLimitGb:n,validityDays:n,price:n,taxPercent:n,installationFee:n,status,description,createdAt,updatedAt',
    Leads: 'id,leadNo,name,phone,email,address,areaId,source,interestedPlanId,stage,assignedTo,followUpDate,notes,lostReason,subscriberId,createdBy,createdAt,updatedAt',
    Subscribers: 'id,accountNo,name,phone,altPhone,email,address,areaId,planId,connectionType,status,onboardingStage,onboardingLog:j,kycType,kycNumber,kycVerified:b,pppoeUsername,ipAddress,macAddress,onuSerial,gpsLocation,activationDate,expiryDate,creditBalance:n,leadId,notes,createdBy,createdAt,updatedAt',
    Tickets: 'id,ticketNo,subscriberId,category,priority,status,channel,subject,description,assignedTo,slaDueAt,firstResponseAt,resolvedAt,closedAt,resolution,rating:n,createdBy,createdAt,updatedAt',
    TicketComments: 'id,ticketId,userId,comment,internal:b,system:b,createdAt',
    WorkOrders: 'id,woNo,type,subscriberId,ticketId,assignedTo,priority,status,scheduledDate,address,notes,completionNotes,completedAt,createdBy,createdAt,updatedAt',
    Invoices: 'id,invoiceNo,subscriberId,planId,description,periodStart,periodEnd,amount:n,installationFee:n,discount:n,taxPercent:n,tax:n,total:n,paid:n,balance:n,status,dueDate,notes,createdBy,createdAt,updatedAt',
    Payments: 'id,receiptNo,subscriberId,invoiceId,amount:n,method,reference,paidAt,receivedBy,notes,allocations:j,createdAt',
    Inventory: 'id,sku,name,category,serialNo,quantity:n,unit,status,subscriberId,location,cost:n,notes,createdAt,updatedAt',
    AuditLog: 'id,at,userId,username,action,entity,entityId,details'
  };
  var ID_PREFIX = {
    Roles: 'ROL', Users: 'USR', Areas: 'ARE', Plans: 'PLN', Leads: 'LEA', Subscribers: 'SUB', Tickets: 'TIC',
    TicketComments: 'CMT', WorkOrders: 'WOR', Invoices: 'INV', Payments: 'PAY', Inventory: 'ITM', AuditLog: 'LOG'
  };
  var SCHEMA = {};
  Object.keys(SCHEMA_DEF).forEach(function (t) {
    SCHEMA[t] = SCHEMA_DEF[t].split(',').map(function (f) {
      var p = f.split(':');
      return { name: p[0], type: p[1] || 's' };
    });
  });
  var KEY_FIELD = { Settings: 'key', Sessions: 'token' };

  /* =====================================================================
   * Reference data
   * ===================================================================== */
  var DEFAULT_SETTINGS = {
    companyName: 'Demo Broadband', tagline: 'Subscriber operations', logoUrl: '',
    primaryColor: '#0B6E69', accentColor: '#E8A317',
    address: '', phone: '', email: '', website: '', taxId: '', taxLabel: 'GSTIN',
    currencyCode: 'INR', currencySymbol: '₹', locale: 'en-IN',
    defaultTaxPercent: '18', invoiceDueDays: '7', invoiceFooter: 'Thank you for choosing us. Please quote your account number with every payment.',
    accountPrefix: 'ACC', ticketPrefix: 'TKT', woPrefix: 'WO', leadPrefix: 'LD', invoicePrefix: 'INV', receiptPrefix: 'RCP',
    slaCritical: '4', slaHigh: '8', slaMedium: '24', slaLow: '48',
    ticketCategories: 'No internet,Slow speed,Intermittent connection,Billing,Router / ONT,Relocation,Plan change,Other',
    leadSources: 'Walk-in,Phone call,Website,Referral,Field sales,Social media',
    kycTypes: 'Aadhaar,PAN,Voter ID,Passport,Driving licence',
    paymentMethods: 'Cash,UPI,Card,Bank transfer,Cheque,Online',
    autoSuspendGraceDays: '3',
    sessionHours: '12', passwordMinLength: '8', maxLoginAttempts: '5', lockMinutes: '15'
  };
  var PUBLIC_SETTINGS = ['companyName', 'tagline', 'logoUrl', 'primaryColor', 'accentColor'];

  var PERMISSIONS = [
    { group: 'Dashboard', items: [['dashboard.view', 'View dashboard']] },
    { group: 'Subscribers', items: [['subscribers.view', 'View'], ['subscribers.create', 'Create'], ['subscribers.edit', 'Edit and change status'], ['subscribers.delete', 'Delete'], ['subscribers.export', 'Export to CSV']] },
    { group: 'Onboarding', items: [['onboarding.manage', 'Move applications through onboarding']] },
    { group: 'Leads', items: [['leads.view', 'View'], ['leads.create', 'Create'], ['leads.edit', 'Edit and convert'], ['leads.delete', 'Delete'], ['leads.viewAll', 'See every lead, not only their own']] },
    { group: 'Complaints', items: [['tickets.view', 'View'], ['tickets.create', 'Log complaints'], ['tickets.edit', 'Update and resolve'], ['tickets.assign', 'Assign to staff'], ['tickets.delete', 'Delete'], ['tickets.viewAll', 'See every complaint, not only their own']] },
    { group: 'Work orders', items: [['workorders.view', 'View'], ['workorders.create', 'Create'], ['workorders.edit', 'Update'], ['workorders.delete', 'Delete'], ['workorders.viewAll', 'See every work order, not only their own']] },
    { group: 'Billing', items: [['billing.view', 'View invoices and payments'], ['billing.invoice', 'Raise invoices'], ['billing.collect', 'Record payments'], ['billing.void', 'Cancel invoices']] },
    { group: 'Plans', items: [['plans.view', 'View'], ['plans.manage', 'Create and edit']] },
    { group: 'Network', items: [['network.view', 'View areas and POPs'], ['network.manage', 'Create and edit']] },
    { group: 'Inventory', items: [['inventory.view', 'View'], ['inventory.manage', 'Create, edit and assign']] },
    { group: 'Reports', items: [['reports.view', 'View reports']] },
    { group: 'Administration', items: [['users.manage', 'Manage users'], ['roles.manage', 'Manage roles'], ['settings.manage', 'Branding and settings'], ['audit.view', 'View audit log']] }
  ];
  var ALL_PERMS = [];
  PERMISSIONS.forEach(function (g) { g.items.forEach(function (i) { ALL_PERMS.push(i[0]); }); });

  var DEFAULT_ROLES = [
    { id: 'ROL-ADMIN', name: 'Super Admin', description: 'Full access to everything, including users, roles and settings.', permissions: ['*'], system: true },
    { id: 'ROL-MANAGER', name: 'Operations Manager', description: 'Runs day-to-day operations. No access to users, roles or settings.',
      permissions: ALL_PERMS.filter(function (p) { return ['users.manage', 'roles.manage', 'settings.manage'].indexOf(p) < 0; }), system: true },
    { id: 'ROL-SUPPORT', name: 'Support Agent', description: 'Handles complaints and subscriber queries.',
      permissions: ['dashboard.view', 'subscribers.view', 'subscribers.edit', 'tickets.view', 'tickets.create', 'tickets.edit', 'tickets.assign', 'tickets.viewAll', 'workorders.view', 'workorders.create', 'workorders.viewAll', 'billing.view', 'plans.view', 'network.view', 'leads.view', 'leads.create'], system: true },
    { id: 'ROL-BILLING', name: 'Billing Executive', description: 'Raises invoices and records collections.',
      permissions: ['dashboard.view', 'subscribers.view', 'subscribers.export', 'billing.view', 'billing.invoice', 'billing.collect', 'billing.void', 'plans.view', 'reports.view', 'tickets.view', 'tickets.create'], system: true },
    { id: 'ROL-TECH', name: 'Field Technician', description: 'Sees and completes the jobs assigned to them.',
      permissions: ['dashboard.view', 'subscribers.view', 'tickets.view', 'tickets.edit', 'workorders.view', 'workorders.edit', 'inventory.view', 'network.view'], system: true },
    { id: 'ROL-SALES', name: 'Sales Executive', description: 'Works leads and onboards new subscribers.',
      permissions: ['dashboard.view', 'leads.view', 'leads.create', 'leads.edit', 'subscribers.view', 'subscribers.create', 'onboarding.manage', 'plans.view', 'network.view'], system: true }
  ];

  var ONBOARDING_STAGES = ['Application', 'KYC', 'Feasibility', 'Installation', 'Activation', 'Completed'];
  var TICKET_OPEN = ['Open', 'Assigned', 'In Progress', 'On Hold', 'Reopened'];
  var ENUMS = {
    ticketStatus: ['Open', 'Assigned', 'In Progress', 'On Hold', 'Resolved', 'Closed', 'Reopened'],
    priority: ['Critical', 'High', 'Medium', 'Low'],
    subscriberStatus: ['Pending', 'Active', 'Suspended', 'Disconnected', 'Cancelled'],
    leadStage: ['New', 'Contacted', 'Site survey', 'Qualified', 'Won', 'Lost'],
    woType: ['Installation', 'Repair', 'Relocation', 'Disconnection', 'Equipment swap', 'Survey'],
    woStatus: ['Pending', 'Scheduled', 'In Progress', 'Completed', 'Cancelled'],
    connectionType: ['FTTH', 'Wireless', 'Cable', 'Leased line'],
    areaType: ['Area', 'POP', 'OLT', 'Tower'],
    inventoryCategory: ['ONT', 'Router', 'Switch', 'Cable', 'Splitter', 'Antenna', 'Other'],
    inventoryStatus: ['In stock', 'Assigned', 'Faulty', 'Returned', 'Retired'],
    channel: ['Phone', 'Walk-in', 'WhatsApp', 'Email', 'Web', 'Field'],
    invoiceStatus: ['Unpaid', 'Partial', 'Paid', 'Cancelled']
  };

  /* Generic CRUD entities. Users, roles, invoices and payments have their own actions. */
  var ENTITIES = {
    areas: { table: 'Areas', view: 'network.view', create: 'network.manage', edit: 'network.manage', del: 'network.manage',
      search: ['code', 'name', 'address'], required: ['name', 'type'] },
    plans: { table: 'Plans', view: 'plans.view', create: 'plans.manage', edit: 'plans.manage', del: 'plans.manage',
      search: ['code', 'name', 'description'], required: ['name', 'price', 'validityDays'] },
    inventory: { table: 'Inventory', view: 'inventory.view', create: 'inventory.manage', edit: 'inventory.manage', del: 'inventory.manage',
      search: ['sku', 'name', 'serialNo', 'location'], required: ['name', 'category'] },
    leads: { table: 'Leads', view: 'leads.view', create: 'leads.create', edit: 'leads.edit', del: 'leads.delete', viewAll: 'leads.viewAll',
      number: ['leadNo', 'leadPrefix'], search: ['leadNo', 'name', 'phone', 'email', 'address'], required: ['name', 'phone'],
      readonly: ['subscriberId'] },
    subscribers: { table: 'Subscribers', view: 'subscribers.view', create: 'subscribers.create', edit: 'subscribers.edit', del: 'subscribers.delete',
      number: ['accountNo', 'accountPrefix'], search: ['accountNo', 'name', 'phone', 'altPhone', 'email', 'pppoeUsername', 'address', 'onuSerial'],
      required: ['name', 'phone', 'address'], readonly: ['status', 'onboardingStage', 'onboardingLog', 'creditBalance', 'activationDate', 'leadId'] },
    tickets: { table: 'Tickets', view: 'tickets.view', create: 'tickets.create', edit: 'tickets.edit', del: 'tickets.delete', viewAll: 'tickets.viewAll',
      number: ['ticketNo', 'ticketPrefix'], search: ['ticketNo', 'subject', 'description'], required: ['subscriberId', 'category', 'subject'],
      readonly: ['slaDueAt', 'firstResponseAt', 'resolvedAt', 'closedAt'] },
    workorders: { table: 'WorkOrders', view: 'workorders.view', create: 'workorders.create', edit: 'workorders.edit', del: 'workorders.delete', viewAll: 'workorders.viewAll',
      number: ['woNo', 'woPrefix'], search: ['woNo', 'address', 'notes'], required: ['type', 'subscriberId'], readonly: ['completedAt'] },
    invoices: { table: 'Invoices', view: 'billing.view', noWrite: true, search: ['invoiceNo', 'description'] },
    payments: { table: 'Payments', view: 'billing.view', noWrite: true, search: ['receiptNo', 'reference', 'method'] }
  };

  /* Foreign keys: decorate() adds a readable name next to each one (subscriberId -> subscriberName). */
  var REFS = {
    subscriberId: ['Subscribers', 'name'], planId: ['Plans', 'name'], interestedPlanId: ['Plans', 'name'],
    areaId: ['Areas', 'name'], parentId: ['Areas', 'name'], assignedTo: ['Users', 'fullName'], createdBy: ['Users', 'fullName'],
    receivedBy: ['Users', 'fullName'], userId: ['Users', 'fullName'], roleId: ['Roles', 'name'], ticketId: ['Tickets', 'ticketNo'],
    invoiceId: ['Invoices', 'invoiceNo']
  };

  /* =====================================================================
   * Errors and small helpers
   * ===================================================================== */
  function UserError(message, code) { var e = new Error(message); e.userFacing = true; e.code = code || 'BAD_REQUEST'; return e; }
  function fail(message, code) { throw UserError(message, code); }
  function nowIso() { return new Date().toISOString(); }
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
  function ymd(d) { d = d || new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2); }
  function today() { return ymd(new Date()); }
  function parseYmd(s) { if (!s) return null; var p = String(s).slice(0, 10).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(s, days) { var d = parseYmd(s) || new Date(); d.setDate(d.getDate() + Number(days || 0)); return ymd(d); }
  function daysBetween(a, b) { return Math.round((parseYmd(b) - parseYmd(a)) / 86400000); }
  function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }
  function str(v) { return v == null ? '' : String(v).trim(); }
  function lc(v) { return str(v).toLowerCase(); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function setting(key) { var s = getSettings(); return s[key] != null && s[key] !== '' ? s[key] : DEFAULT_SETTINGS[key]; }
  function settingNum(key) { return Number(setting(key)) || 0; }
  function listSetting(key) { return String(setting(key) || '').split(',').map(str).filter(Boolean); }
  function oneOf(value, list, label) { if (value && list.indexOf(value) < 0) fail(label + ' must be one of: ' + list.join(', ')); }

  /* =====================================================================
   * Data access: typed rows over the string-only storage adapter
   * ===================================================================== */
  var cache = {};

  function decode(table, headers, raw, idx) {
    var obj = { _row: idx };
    SCHEMA[table].forEach(function (f) {
      var col = headers.indexOf(f.name);
      var v = col < 0 ? '' : raw[col];
      v = v == null ? '' : String(v);
      if (f.type === 'n') obj[f.name] = v === '' ? 0 : Number(v) || 0;
      else if (f.type === 'b') obj[f.name] = v === 'true' || v === 'TRUE' || v === '1';
      else if (f.type === 'j') { try { obj[f.name] = v ? JSON.parse(v) : null; } catch (e) { obj[f.name] = null; } }
      else obj[f.name] = v;
    });
    return obj;
  }
  function encode(table, headers, obj) {
    var types = {};
    SCHEMA[table].forEach(function (f) { types[f.name] = f.type; });
    return headers.map(function (h) {
      var v = obj[h], t = types[h];
      if (v == null) return '';
      if (t === 'j') return JSON.stringify(v);
      if (t === 'b') return v ? 'true' : 'false';
      if (t === 'n') return String(Number(v) || 0);
      return String(v);
    });
  }
  function load(table) {
    if (!cache[table]) {
      var res = platform.storage.readTable(table);
      var headers = res.headers && res.headers.length ? res.headers : SCHEMA[table].map(function (f) { return f.name; });
      cache[table] = { headers: headers, rows: res.rows.map(function (r, i) { return decode(table, headers, r, i); }) };
    }
    return cache[table];
  }
  function all(table) { return load(table).rows; }
  function keyOf(table) { return KEY_FIELD[table] || 'id'; }
  function find(table, id) {
    if (!id) return null;
    var k = keyOf(table), rows = all(table);
    for (var i = 0; i < rows.length; i++) if (rows[i][k] === id) return rows[i];
    return null;
  }
  function mustFind(table, id, label) { var r = find(table, id); if (!r) fail((label || 'Record') + ' not found.', 'NOT_FOUND'); return r; }
  function newId(table) { return (ID_PREFIX[table] || 'ID') + '-' + platform.uuid().replace(/-/g, '').slice(0, 12).toUpperCase(); }
  function insert(table, obj) {
    var t = load(table), now = nowIso();
    var row = clone(obj);
    if (keyOf(table) === 'id' && !row.id) row.id = newId(table);
    if (SCHEMA[table].some(function (f) { return f.name === 'createdAt'; }) && !row.createdAt) row.createdAt = now;
    if (SCHEMA[table].some(function (f) { return f.name === 'updatedAt'; })) row.updatedAt = row.updatedAt || now;
    platform.storage.appendRow(table, encode(table, t.headers, row));
    var decoded = decode(table, t.headers, encode(table, t.headers, row), t.rows.length);
    t.rows.push(decoded);
    return decoded;
  }
  function update(table, id, patch) {
    var t = load(table), row = mustFind(table, id);
    Object.keys(patch).forEach(function (k) { if (k !== '_row') row[k] = patch[k]; });
    if (SCHEMA[table].some(function (f) { return f.name === 'updatedAt'; })) row.updatedAt = nowIso();
    platform.storage.writeRow(table, row._row, encode(table, t.headers, row));
    var fresh = decode(table, t.headers, encode(table, t.headers, row), row._row);
    t.rows[row._row] = fresh;
    return fresh;
  }
  function remove(table, id) {
    var row = mustFind(table, id);
    platform.storage.deleteRow(table, row._row);
    delete cache[table];
    return true;
  }
  function strip(row) {
    if (!row) return row;
    var o = {};
    Object.keys(row).forEach(function (k) { if (k !== '_row' && k !== 'passwordHash' && k !== 'salt') o[k] = row[k]; });
    return o;
  }

  /* Running numbers such as TKT-00042 are kept in Settings as counter.<field>. */
  function nextNumber(field, prefixKey) {
    var key = 'counter.' + field;
    var row = find('Settings', key);
    var n = row ? Number(row.value) + 1 : 1;
    if (row) update('Settings', key, { value: String(n) }); else insert('Settings', { key: key, value: String(n) });
    settingsCache = null;
    return setting(prefixKey) + '-' + pad(n, 5);
  }

  var settingsCache = null;
  function getSettings() {
    if (!settingsCache) {
      settingsCache = {};
      Object.keys(DEFAULT_SETTINGS).forEach(function (k) { settingsCache[k] = DEFAULT_SETTINGS[k]; });
      all('Settings').forEach(function (r) { settingsCache[r.key] = r.value; });
    }
    return settingsCache;
  }

  /* Adds <field>Name for every foreign key, plus subscriberAccountNo. */
  function decorate(rows) {
    var maps = {};
    function lookup(field, id) {
      var ref = REFS[field];
      if (!maps[field]) {
        maps[field] = {};
        all(ref[0]).forEach(function (r) { maps[field][r.id] = r; });
      }
      return maps[field][id];
    }
    return rows.map(function (row) {
      var o = strip(row);
      Object.keys(REFS).forEach(function (f) {
        if (o[f] === undefined) return;
        var target = o[f] ? lookup(f, o[f]) : null;
        o[f.replace(/Id$/, '') + 'Name'] = target ? target[REFS[f][1]] : '';
        if (f === 'subscriberId') o.subscriberAccountNo = target ? target.accountNo : '';
      });
      return o;
    });
  }

  /* =====================================================================
   * Auth, sessions, permissions
   * ===================================================================== */
  function hashPassword(password, salt) {
    var h = salt + ':' + password;
    for (var i = 0; i < 300; i++) h = platform.sha256Hex(salt + ':' + h);
    return h;
  }
  function checkPasswordPolicy(pw) {
    var min = settingNum('passwordMinLength') || 8;
    if (!pw || String(pw).length < min) fail('Password must be at least ' + min + ' characters.');
    if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) fail('Password must contain at least one letter and one number.');
  }
  function setPassword(userId, pw, mustChange) {
    checkPasswordPolicy(pw);
    var salt = platform.uuid().replace(/-/g, '');
    return update('Users', userId, { salt: salt, passwordHash: hashPassword(pw, salt), mustChangePassword: !!mustChange, failedAttempts: 0, lockedUntil: '' });
  }
  function permsFor(user) {
    var role = find('Roles', user.roleId);
    return role && role.permissions ? role.permissions : [];
  }
  function can(ctx, perm) { return ctx.perms.indexOf('*') >= 0 || ctx.perms.indexOf(perm) >= 0; }
  function need(ctx, perm) { if (!can(ctx, perm)) fail('Your role does not allow this (' + perm + '). Ask an administrator for access.', 'FORBIDDEN'); }

  function authenticate(token) {
    if (!token) fail('Please sign in.', 'AUTH');
    var ext = platform.authenticate ? platform.authenticate(token) : null;
    if (ext) return { user: ext.user, perms: ext.perms, token: token, session: null, external: true };
    var s = find('Sessions', token);
    if (!s || s.expiresAt < nowIso()) fail('Your session has expired. Please sign in again.', 'AUTH');
    var user = find('Users', s.userId);
    if (!user || user.status !== 'Active') fail('This account is disabled.', 'AUTH');
    return { user: user, perms: permsFor(user), token: token, session: s };
  }
  /* Plan limits set by the platform owner for this company (0 = no limit). */
  function limits() { var l = platform.limits ? platform.limits() : null; return { maxUsers: Number(l && l.maxUsers) || 0, maxSubscribers: Number(l && l.maxSubscribers) || 0 }; }
  function activeUserCount() { return all('Users').filter(function (u) { return u.status === 'Active'; }).length; }
  function countedSubscribers() { return all('Subscribers').filter(function (s) { return s.status !== 'Cancelled' && s.status !== 'Disconnected'; }).length; }
  function checkUserLimit() {
    var max = limits().maxUsers;
    if (max && activeUserCount() >= max) fail('Your plan allows ' + max + ' active users. Disable a user first, or ask your CRM provider to raise the limit.', 'LIMIT');
  }
  function checkSubscriberLimit() {
    var max = limits().maxSubscribers;
    if (max && countedSubscribers() >= max) fail('Your plan allows ' + max + ' subscribers. Ask your CRM provider to raise the limit.', 'LIMIT');
  }
  function userSummary(user) {
    var role = find('Roles', user.roleId);
    return { id: user.id, username: user.username, fullName: user.fullName, email: user.email, phone: user.phone,
      roleId: user.roleId, roleName: role ? role.name : '', mustChangePassword: user.mustChangePassword, lastLogin: user.lastLogin };
  }

  function audit(ctx, action, entity, entityId, details) {
    insert('AuditLog', {
      at: nowIso(), userId: ctx && ctx.user ? ctx.user.id : '', username: ctx && ctx.user ? ctx.user.username : 'system',
      action: action, entity: entity || '', entityId: entityId || '',
      details: typeof details === 'string' ? details : JSON.stringify(details || {})
    });
  }
  function diff(before, after, fields) {
    var out = {};
    fields.forEach(function (f) {
      var a = JSON.stringify(before[f]), b = JSON.stringify(after[f]);
      if (a !== b && f !== 'updatedAt') out[f] = [before[f], after[f]];
    });
    return out;
  }

  /* =====================================================================
   * Action registry
   * ===================================================================== */
  var ACTIONS = {};
  function action(name, opts, fn) { ACTIONS[name] = { fn: fn, pub: !!opts.pub, write: !!opts.write }; }

  /* ---------- public ---------- */
  action('public.branding', { pub: true }, function () {
    var s = getSettings(), out = {};
    PUBLIC_SETTINGS.forEach(function (k) { out[k] = s[k]; });
    return out;
  });

  action('auth.login', { pub: true, write: true }, function (d) {
    var username = lc(d.username), pw = String(d.password || '');
    var user = all('Users').filter(function (u) { return lc(u.username) === username; })[0];
    var generic = 'That username and password do not match.';
    if (!user) fail(generic, 'AUTH');
    if (user.status !== 'Active') fail('This account is disabled. Contact your administrator.', 'AUTH');
    if (user.lockedUntil && user.lockedUntil > nowIso()) fail('Too many failed attempts. Try again after ' + settingNum('lockMinutes') + ' minutes or ask an administrator to unlock you.', 'AUTH');
    if (hashPassword(pw, user.salt) !== user.passwordHash) {
      var attempts = (user.failedAttempts || 0) + 1, patch = { failedAttempts: attempts };
      if (attempts >= settingNum('maxLoginAttempts')) {
        patch.lockedUntil = new Date(Date.now() + settingNum('lockMinutes') * 60000).toISOString();
        patch.failedAttempts = 0;
      }
      update('Users', user.id, patch);
      audit({ user: user }, 'login.failed', 'Users', user.id, { attempts: attempts });
      var err = UserError(generic, 'AUTH');
      err.commit = true; // keep the failed-attempt counter even though the request fails
      throw err;
    }
    // Clean up this user's expired sessions while we hold the lock.
    var now = nowIso();
    all('Sessions').filter(function (s) { return s.expiresAt < now; }).map(function (s) { return s.token; })
      .forEach(function (t) { remove('Sessions', t); });
    var token = platform.uuid() + platform.uuid().replace(/-/g, '');
    insert('Sessions', { token: token, userId: user.id, createdAt: now, lastSeen: now,
      expiresAt: new Date(Date.now() + settingNum('sessionHours') * 3600000).toISOString() });
    update('Users', user.id, { failedAttempts: 0, lockedUntil: '', lastLogin: now });
    audit({ user: user }, 'login', 'Users', user.id, '');
    return { token: token };
  });

  /* ---------- session ---------- */
  action('auth.logout', {}, function (d, ctx) { if (ctx.session) remove('Sessions', ctx.token); return true; });

  action('auth.changePassword', { write: true }, function (d, ctx) {
    if (ctx.external) fail('Change the platform owner password in the owner console.');
    var u = ctx.user;
    if (hashPassword(String(d.currentPassword || ''), u.salt) !== u.passwordHash) fail('Your current password is not correct.');
    if (d.currentPassword === d.newPassword) fail('Choose a password you have not used just now.');
    setPassword(u.id, String(d.newPassword || ''), false);
    audit(ctx, 'password.change', 'Users', u.id, '');
    return true;
  });

  action('app.bootstrap', {}, function (d, ctx) {
    var s = clone(getSettings());
    Object.keys(s).forEach(function (k) { if (k.indexOf('counter.') === 0) delete s[k]; });
    return {
      version: CRM_VERSION, me: userSummary(ctx.user), permissions: ctx.perms, settings: s,
      enums: ENUMS, onboardingStages: ONBOARDING_STAGES, permissionCatalog: PERMISSIONS,
      lookups: lookups(), company: companyInfo(), platformOwner: !!ctx.external
    };
  });
  function companyInfo() {
    var c = platform.companyInfo ? platform.companyInfo() : null;
    if (!c) return null;
    var l = limits();
    return { code: c.code, name: c.name, expiresOn: c.expiresOn || '', maxUsers: l.maxUsers, maxSubscribers: l.maxSubscribers,
      users: activeUserCount(), subscribers: countedSubscribers() };
  }
  function lookups() {
    return {
      plans: all('Plans').map(function (p) { return { id: p.id, name: p.name, price: p.price, validityDays: p.validityDays, status: p.status, connectionType: p.connectionType, speedDown: p.speedDown }; }),
      areas: all('Areas').map(function (a) { return { id: a.id, name: a.name, code: a.code, type: a.type, status: a.status }; }),
      users: all('Users').filter(function (u) { return u.status === 'Active'; }).map(function (u) {
        var r = find('Roles', u.roleId); return { id: u.id, name: u.fullName, roleName: r ? r.name : '', roleId: u.roleId };
      })
    };
  }
  action('app.lookups', {}, function () { return lookups(); });

  /* ---------- generic records ---------- */
  function entityOf(name) { var e = ENTITIES[name]; if (!e) fail('Unknown record type: ' + name); return e; }
  function scoped(e, ctx, rows) {
    if (!e.viewAll || can(ctx, e.viewAll)) return rows;
    var me = ctx.user.id;
    return rows.filter(function (r) { return r.assignedTo === me || r.createdBy === me; });
  }
  function canSee(e, ctx, row) { return scoped(e, ctx, [row]).length === 1; }
  function writableFields(e) {
    var sys = ['id', 'createdAt', 'updatedAt', 'createdBy'].concat(e.readonly || []);
    if (e.number) sys.push(e.number[0]);
    return SCHEMA[e.table].map(function (f) { return f.name; }).filter(function (f) { return sys.indexOf(f) < 0; });
  }
  function pick(obj, fields) {
    var o = {};
    fields.forEach(function (f) { if (obj[f] !== undefined) o[f] = typeof obj[f] === 'string' ? obj[f].trim() : obj[f]; });
    return o;
  }

  function applyFilters(entity, rows, d, ctx) {
    var q = lc(d.q), f = d.filters || {}, e = ENTITIES[entity];
    if (q) {
      rows = rows.filter(function (r) {
        return e.search.some(function (k) { return lc(r[k]).indexOf(q) >= 0; });
      });
    }
    Object.keys(f).forEach(function (k) {
      var v = f[k];
      if (v === '' || v == null || (Array.isArray(v) && !v.length)) return;
      if (k === '_mine') { if (v) rows = rows.filter(function (r) { return r.assignedTo === ctx.user.id; }); return; }
      if (k === '_notDone') { if (v) rows = rows.filter(function (r) { return ['Completed', 'Cancelled'].indexOf(r.status) < 0; }); return; }
      if (k === '_open') { if (v) rows = rows.filter(function (r) { return TICKET_OPEN.indexOf(r.status) >= 0; }); return; }
      if (k === '_breached') { var n = nowIso(); if (v) rows = rows.filter(function (r) { return TICKET_OPEN.indexOf(r.status) >= 0 && r.slaDueAt && r.slaDueAt < n; }); return; }
      if (k === '_expiringDays') {
        var lim = addDays(today(), Number(v));
        rows = rows.filter(function (r) { return r.status === 'Active' && r.expiryDate && r.expiryDate <= lim; }); return;
      }
      if (k === '_from') { rows = rows.filter(function (r) { return String(r.createdAt || r.paidAt || '').slice(0, 10) >= v; }); return; }
      if (k === '_to') { rows = rows.filter(function (r) { return String(r.createdAt || r.paidAt || '').slice(0, 10) <= v; }); return; }
      if (k === '_inOnboarding') { if (v) rows = rows.filter(function (r) { return r.onboardingStage && r.onboardingStage !== 'Completed' && r.status === 'Pending'; }); return; }
      if (Array.isArray(v)) rows = rows.filter(function (r) { return v.indexOf(r[k]) >= 0; });
      else rows = rows.filter(function (r) { return String(r[k]) === String(v); });
    });
    return rows;
  }
  function sortRows(rows, sort, dir) {
    sort = sort || 'createdAt';
    var m = dir === 'asc' ? 1 : -1;
    return rows.slice().sort(function (a, b) {
      var x = a[sort], y = b[sort];
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * m;
      return String(x || '').localeCompare(String(y || '')) * m;
    });
  }
  function paginate(rows, d) {
    var size = d.pageSize === 0 ? rows.length || 1 : Math.min(Number(d.pageSize) || 25, 1000);
    var page = Math.max(1, Number(d.page) || 1);
    return { total: rows.length, page: page, pageSize: size, rows: rows.slice((page - 1) * size, page * size) };
  }

  action('records.list', {}, function (d, ctx) {
    var e = entityOf(d.entity);
    need(ctx, e.view);
    if (d.pageSize === 0 && d.entity === 'subscribers') need(ctx, 'subscribers.export');
    var rows = applyFilters(d.entity, scoped(e, ctx, all(e.table)), d, ctx);
    var p = paginate(sortRows(rows, d.sort, d.dir), d);
    p.rows = decorate(p.rows);
    return p;
  });

  action('records.get', {}, function (d, ctx) {
    var e = entityOf(d.entity);
    need(ctx, e.view);
    var row = mustFind(e.table, d.id);
    if (!canSee(e, ctx, row)) fail('This record is not assigned to you.', 'FORBIDDEN');
    return decorate([row])[0];
  });

  function validate(entity, obj, isCreate) {
    var e = ENTITIES[entity];
    if (isCreate) (e.required || []).forEach(function (f) { if (obj[f] === undefined || obj[f] === '' || obj[f] === null) fail('Please fill in ' + f.replace(/([A-Z])/g, ' $1').toLowerCase() + '.'); });
    if (obj.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(obj.email)) fail('That email address does not look right.');
    ['phone', 'altPhone'].forEach(function (k) { if (obj[k] && !/^[+0-9 ()-]{6,20}$/.test(obj[k])) fail('That phone number does not look right.'); });
    if (entity === 'tickets') { oneOf(obj.priority, ENUMS.priority, 'Priority'); oneOf(obj.status, ENUMS.ticketStatus, 'Status'); }
    if (entity === 'workorders') { oneOf(obj.type, ENUMS.woType, 'Type'); oneOf(obj.status, ENUMS.woStatus, 'Status'); }
    if (entity === 'leads') oneOf(obj.stage, ENUMS.leadStage, 'Stage');
    if (entity === 'areas') oneOf(obj.type, ENUMS.areaType, 'Type');
    if (entity === 'inventory') { oneOf(obj.category, ENUMS.inventoryCategory, 'Category'); oneOf(obj.status, ENUMS.inventoryStatus, 'Status'); }
    ['subscriberId', 'planId', 'areaId', 'assignedTo', 'interestedPlanId', 'ticketId', 'parentId'].forEach(function (k) {
      if (obj[k] && !find(REFS[k][0], obj[k])) fail('The selected ' + k.replace(/Id$/, '').replace(/([A-Z])/g, ' $1').toLowerCase() + ' no longer exists.');
    });
    if (entity === 'plans') {
      if (Number(obj.price) < 0 || (obj.validityDays !== undefined && Number(obj.validityDays) <= 0)) fail('Price must be zero or more and validity at least one day.');
    }
  }

  /* Hooks run inside the write lock. */
  var HOOKS = {
    subscribers: {
      beforeCreate: function (o) {
        o.status = 'Pending'; o.onboardingStage = 'Application'; o.creditBalance = 0;
        o.onboardingLog = []; o.connectionType = o.connectionType || 'FTTH';
      }
    },
    plans: { beforeCreate: function (o) { o.status = o.status || 'Active'; if (o.taxPercent === undefined || o.taxPercent === '') o.taxPercent = settingNum('defaultTaxPercent'); } },
    areas: { beforeCreate: function (o) { o.status = o.status || 'Active'; } },
    inventory: {
      beforeCreate: function (o) { o.status = o.subscriberId ? 'Assigned' : (o.status || 'In stock'); o.quantity = o.quantity || 1; o.unit = o.unit || 'pcs'; },
      beforeUpdate: function (old, p) {
        if (p.subscriberId !== undefined && p.subscriberId !== old.subscriberId) {
          if (p.subscriberId) p.status = 'Assigned';
          else if (old.status === 'Assigned') p.status = 'In stock';
        }
      }
    },
    leads: { beforeCreate: function (o, ctx) { o.stage = o.stage || 'New'; o.assignedTo = o.assignedTo || ctx.user.id; } },
    tickets: {
      beforeCreate: function (o, ctx) {
        o.priority = o.priority || 'Medium';
        if (o.assignedTo && !can(ctx, 'tickets.assign') && o.assignedTo !== ctx.user.id) fail('Your role cannot assign complaints to others.', 'FORBIDDEN');
        o.status = o.assignedTo ? 'Assigned' : 'Open';
        o.channel = o.channel || 'Phone';
        o.slaDueAt = new Date(Date.now() + slaHours(o.priority) * 3600000).toISOString();
      },
      afterCreate: function (row, ctx) { systemComment(row.id, ctx, 'Complaint logged' + (row.assignedTo ? ' and assigned to ' + userName(row.assignedTo) : '') + '.'); },
      beforeUpdate: function (old, p, ctx) {
        var notes = [];
        if (p.assignedTo !== undefined && p.assignedTo !== old.assignedTo) {
          need(ctx, 'tickets.assign');
          notes.push(p.assignedTo ? 'Assigned to ' + userName(p.assignedTo) + '.' : 'Unassigned.');
          if (!p.status && old.status === 'Open' && p.assignedTo) p.status = 'Assigned';
        }
        if (p.priority && p.priority !== old.priority) {
          p.slaDueAt = new Date(new Date(old.createdAt).getTime() + slaHours(p.priority) * 3600000).toISOString();
          notes.push('Priority changed from ' + old.priority + ' to ' + p.priority + '.');
        }
        if (p.status && p.status !== old.status) {
          if ((p.status === 'Resolved' || p.status === 'Closed') && !str(p.resolution || old.resolution)) fail('Add a resolution note before resolving the complaint.');
          if (p.status === 'Resolved') p.resolvedAt = nowIso();
          if (p.status === 'Closed') { p.closedAt = nowIso(); if (!old.resolvedAt) p.resolvedAt = nowIso(); }
          if (p.status === 'Reopened') { p.resolvedAt = ''; p.closedAt = ''; }
          if (!old.firstResponseAt && p.status !== 'Open') p.firstResponseAt = nowIso();
          notes.push('Status changed from ' + old.status + ' to ' + p.status + '.');
        }
        return notes;
      },
      afterUpdate: function (row, ctx, notes) { (notes || []).forEach(function (n) { systemComment(row.id, ctx, n); }); }
    },
    workorders: {
      beforeCreate: function (o, ctx) {
        o.status = o.status || (o.scheduledDate ? 'Scheduled' : 'Pending'); o.priority = o.priority || 'Medium';
        if (!o.address && o.subscriberId) { var s = find('Subscribers', o.subscriberId); if (s) o.address = s.address; }
      },
      beforeUpdate: function (old, p, ctx) {
        if (p.assignedTo !== undefined && p.assignedTo !== old.assignedTo && !can(ctx, 'workorders.create')) fail('Your role cannot reassign work orders.', 'FORBIDDEN');
        if (p.status === 'Completed' && old.status !== 'Completed') {
          if (!str(p.completionNotes || old.completionNotes)) fail('Add completion notes before closing the job.');
          p.completedAt = nowIso();
        }
      },
      afterUpdate: function (row, ctx) {
        if (row.status === 'Completed' && row.ticketId) {
          var t = find('Tickets', row.ticketId);
          if (t) systemComment(t.id, ctx, 'Work order ' + row.woNo + ' completed: ' + row.completionNotes);
        }
      }
    }
  };
  function slaHours(priority) { return settingNum('sla' + (priority || 'Medium')) || 24; }
  function userName(id) { if (id === 'OWNER') return 'Platform owner'; var u = find('Users', id); return u ? u.fullName : 'unknown user'; }
  function systemComment(ticketId, ctx, text) {
    insert('TicketComments', { ticketId: ticketId, userId: ctx.user.id, comment: text, internal: true, system: true, createdAt: nowIso() });
  }

  function createRecord(entity, data, ctx) {
    var e = entityOf(entity);
    if (e.noWrite) fail('Use the billing screens to change ' + entity + '.');
    need(ctx, e.create);
    var o = pick(data, writableFields(e));
    if (HOOKS[entity] && HOOKS[entity].beforeCreate) HOOKS[entity].beforeCreate(o, ctx);
    validate(entity, o, true);
    if (e.table === 'Subscribers') checkSubscriberLimit();
    if (e.number) o[e.number[0]] = nextNumber(e.number[0], e.number[1]);
    if (SCHEMA[e.table].some(function (f) { return f.name === 'createdBy'; })) o.createdBy = ctx.user.id;
    var row = insert(e.table, o);
    if (HOOKS[entity] && HOOKS[entity].afterCreate) HOOKS[entity].afterCreate(row, ctx);
    audit(ctx, 'create', e.table, row.id, e.number ? row[e.number[0]] : (row.name || ''));
    return decorate([row])[0];
  }
  function updateRecord(entity, id, data, ctx) {
    var e = entityOf(entity);
    if (e.noWrite) fail('Use the billing screens to change ' + entity + '.');
    need(ctx, e.edit);
    var old = clone(mustFind(e.table, id));
    if (!canSee(e, ctx, old)) fail('This record is not assigned to you.', 'FORBIDDEN');
    var p = pick(data, writableFields(e));
    validate(entity, p, false);
    var notes = HOOKS[entity] && HOOKS[entity].beforeUpdate ? HOOKS[entity].beforeUpdate(old, p, ctx) : null;
    var row = update(e.table, id, p);
    if (HOOKS[entity] && HOOKS[entity].afterUpdate) HOOKS[entity].afterUpdate(row, ctx, notes);
    var changes = diff(old, row, Object.keys(p));
    if (Object.keys(changes).length) audit(ctx, 'update', e.table, id, changes);
    return decorate([row])[0];
  }

  action('records.create', { write: true }, function (d, ctx) { return createRecord(d.entity, d.data || {}, ctx); });
  action('records.update', { write: true }, function (d, ctx) { return updateRecord(d.entity, d.id, d.data || {}, ctx); });
  action('records.delete', { write: true }, function (d, ctx) {
    var e = entityOf(d.entity);
    if (e.noWrite) fail('Invoices and payments cannot be deleted. Cancel the invoice instead.');
    need(ctx, e.del);
    var row = mustFind(e.table, d.id);
    var blockers = {
      subscribers: function () {
        if (all('Invoices').some(function (i) { return i.subscriberId === row.id; })) return 'This subscriber has billing history. Change their status to Disconnected instead.';
        if (all('Tickets').some(function (t) { return t.subscriberId === row.id; })) return 'This subscriber has complaints on record. Change their status to Disconnected instead.';
      },
      plans: function () { if (all('Subscribers').some(function (s) { return s.planId === row.id; })) return 'Subscribers are on this plan. Mark it Inactive instead.'; },
      areas: function () {
        if (all('Subscribers').some(function (s) { return s.areaId === row.id; })) return 'Subscribers are linked to this area. Mark it Inactive instead.';
        if (all('Areas').some(function (a) { return a.parentId === row.id; })) return 'Other network nodes sit under this one. Move them first.';
      }
    };
    var reason = blockers[d.entity] && blockers[d.entity]();
    if (reason) fail(reason);
    if (d.entity === 'tickets') all('TicketComments').filter(function (c) { return c.ticketId === row.id; }).map(function (c) { return c.id; }).forEach(function (cid) { remove('TicketComments', cid); });
    remove(e.table, d.id);
    audit(ctx, 'delete', e.table, d.id, e.number ? row[e.number[0]] : (row.name || ''));
    return true;
  });

  /* ---------- subscribers ---------- */
  function outstandingFor(subId) {
    return round2(all('Invoices').filter(function (i) { return i.subscriberId === subId && (i.status === 'Unpaid' || i.status === 'Partial'); })
      .reduce(function (s, i) { return s + i.balance; }, 0));
  }
  action('subscribers.get360', {}, function (d, ctx) {
    need(ctx, 'subscribers.view');
    var s = mustFind('Subscribers', d.id, 'Subscriber');
    var bySub = function (t) { return all(t).filter(function (r) { return r.subscriberId === s.id; }); };
    var out = { subscriber: decorate([s])[0], outstanding: outstandingFor(s.id) };
    out.plan = s.planId ? strip(find('Plans', s.planId)) : null;
    if (can(ctx, 'tickets.view')) out.tickets = decorate(sortRows(scoped(ENTITIES.tickets, ctx, bySub('Tickets'))));
    if (can(ctx, 'workorders.view')) out.workorders = decorate(sortRows(scoped(ENTITIES.workorders, ctx, bySub('WorkOrders'))));
    if (can(ctx, 'billing.view')) { out.invoices = decorate(sortRows(bySub('Invoices'))); out.payments = decorate(sortRows(bySub('Payments'), 'paidAt')); }
    if (can(ctx, 'inventory.view')) out.equipment = decorate(bySub('Inventory'));
    out.activity = all('AuditLog').filter(function (a) { return a.entityId === s.id; }).slice(-30).reverse().map(strip);
    return out;
  });

  action('subscribers.setStatus', { write: true }, function (d, ctx) {
    need(ctx, 'subscribers.edit');
    var s = mustFind('Subscribers', d.id, 'Subscriber');
    oneOf(d.status, ['Active', 'Suspended', 'Disconnected'], 'Status');
    if (s.status === 'Pending' || s.status === 'Cancelled') fail('Finish onboarding before changing the service status.');
    if (!str(d.reason)) fail('Give a reason for the status change.');
    var row = update('Subscribers', s.id, { status: d.status });
    audit(ctx, 'status', 'Subscribers', s.id, { from: s.status, to: d.status, reason: d.reason });
    return decorate([row])[0];
  });

  action('subscribers.changePlan', { write: true }, function (d, ctx) {
    need(ctx, 'subscribers.edit');
    var s = mustFind('Subscribers', d.id, 'Subscriber');
    var p = mustFind('Plans', d.planId, 'Plan');
    if (p.status !== 'Active') fail('That plan is not active.');
    var row = update('Subscribers', s.id, { planId: p.id });
    audit(ctx, 'plan.change', 'Subscribers', s.id, { from: s.planId, to: p.id, note: d.note || '' });
    return decorate([row])[0];
  });

  /* ---------- onboarding ---------- */
  function logStage(s, ctx, stage, note) {
    var log = (s.onboardingLog || []).slice();
    log.push({ stage: stage, at: nowIso(), by: ctx.user.fullName, note: note || '' });
    return log;
  }
  action('onboarding.board', {}, function (d, ctx) {
    need(ctx, 'subscribers.view');
    var rows = all('Subscribers').filter(function (s) { return s.status === 'Pending' && ONBOARDING_STAGES.indexOf(s.onboardingStage) >= 0 && s.onboardingStage !== 'Completed'; });
    var wos = all('WorkOrders');
    return { stages: ONBOARDING_STAGES.slice(0, 5), rows: decorate(sortRows(rows, 'createdAt', 'asc')).map(function (s) {
      var wo = wos.filter(function (w) { return w.subscriberId === s.id && w.type === 'Installation' && w.status !== 'Cancelled'; })[0];
      s.installation = wo ? { id: wo.id, woNo: wo.woNo, status: wo.status, assignedToName: userName(wo.assignedTo), scheduledDate: wo.scheduledDate } : null;
      s.daysInPipeline = daysBetween(String(s.createdAt).slice(0, 10), today());
      return s;
    }) };
  });

  action('onboarding.advance', { write: true }, function (d, ctx) {
    need(ctx, 'onboarding.manage');
    var s = mustFind('Subscribers', d.id, 'Subscriber');
    if (s.status !== 'Pending') fail('This subscriber is not in onboarding.');
    var stage = s.onboardingStage, x = d.data || {}, patch = {};
    if (stage === 'Application') {
      if (!s.planId || !s.address || !s.phone) fail('Add a plan, phone number and address before moving to KYC.');
      patch.onboardingStage = 'KYC';
    } else if (stage === 'KYC') {
      var kt = str(x.kycType || s.kycType), kn = str(x.kycNumber || s.kycNumber);
      if (!kt || !kn) fail('Enter the ID document type and number.');
      if (!x.kycVerified && !s.kycVerified) fail('Confirm that you have checked the original ID document.');
      patch = { kycType: kt, kycNumber: kn, kycVerified: true, onboardingStage: 'Feasibility' };
    } else if (stage === 'Feasibility') {
      var area = x.areaId || s.areaId;
      if (!area) fail('Choose the area or POP that will serve this address.');
      if (!x.feasible) fail('Confirm that the address can be served before booking installation.');
      patch = { areaId: area, gpsLocation: x.gpsLocation || s.gpsLocation, onboardingStage: 'Installation' };
      var wo = insert('WorkOrders', {
        woNo: nextNumber('woNo', 'woPrefix'), type: 'Installation', subscriberId: s.id, assignedTo: x.technicianId || '',
        priority: 'Medium', status: x.scheduledDate ? 'Scheduled' : 'Pending', scheduledDate: x.scheduledDate || '',
        address: s.address, notes: x.note || 'New connection for ' + s.name, createdBy: ctx.user.id
      });
      audit(ctx, 'create', 'WorkOrders', wo.id, wo.woNo + ' (onboarding)');
    } else if (stage === 'Installation') {
      var done = all('WorkOrders').some(function (w) { return w.subscriberId === s.id && w.type === 'Installation' && w.status === 'Completed'; });
      if (!done) fail('The installation work order must be completed first.');
      patch = { onboardingStage: 'Activation', pppoeUsername: str(x.pppoeUsername) || s.pppoeUsername, ipAddress: str(x.ipAddress) || s.ipAddress,
        macAddress: str(x.macAddress) || s.macAddress, onuSerial: str(x.onuSerial) || s.onuSerial };
    } else if (stage === 'Activation') {
      if (!s.pppoeUsername) fail('Set the PPPoE username before activating.');
      var plan = mustFind('Plans', s.planId, 'Plan');
      var start = today(), end = addDays(start, plan.validityDays - 1);
      patch = { onboardingStage: 'Completed', status: 'Active', activationDate: start, expiryDate: end };
      if (x.generateInvoice !== false) {
        makeInvoice(s, plan, start, end, { installationFee: plan.installationFee, description: 'New connection: ' + plan.name }, ctx);
      }
      if (s.leadId) { var lead = find('Leads', s.leadId); if (lead) update('Leads', lead.id, { stage: 'Won', subscriberId: s.id }); }
    } else fail('Onboarding is already complete.');
    patch.onboardingLog = logStage(s, ctx, patch.onboardingStage, d.note);
    var row = update('Subscribers', s.id, patch);
    audit(ctx, 'onboarding', 'Subscribers', s.id, { from: stage, to: patch.onboardingStage, note: d.note || '' });
    return decorate([row])[0];
  });

  action('onboarding.cancel', { write: true }, function (d, ctx) {
    need(ctx, 'onboarding.manage');
    var s = mustFind('Subscribers', d.id, 'Subscriber');
    if (s.status !== 'Pending') fail('Only applications still in onboarding can be cancelled.');
    if (!str(d.reason)) fail('Give a reason for cancelling the application.');
    var row = update('Subscribers', s.id, { status: 'Cancelled', onboardingLog: logStage(s, ctx, 'Cancelled', d.reason) });
    all('WorkOrders').filter(function (w) { return w.subscriberId === s.id && w.status !== 'Completed'; })
      .forEach(function (w) { update('WorkOrders', w.id, { status: 'Cancelled', completionNotes: 'Application cancelled: ' + d.reason }); });
    audit(ctx, 'onboarding.cancel', 'Subscribers', s.id, d.reason);
    return decorate([row])[0];
  });

  /* ---------- leads ---------- */
  action('leads.convert', { write: true }, function (d, ctx) {
    need(ctx, 'leads.edit'); need(ctx, 'subscribers.create');
    var l = mustFind('Leads', d.id, 'Lead');
    if (!canSee(ENTITIES.leads, ctx, l)) fail('This lead is not assigned to you.', 'FORBIDDEN');
    if (l.subscriberId) fail('This lead has already been converted.');
    var sub = createRecord('subscribers', {
      name: l.name, phone: l.phone, email: l.email, address: l.address || 'Address to be confirmed', areaId: l.areaId,
      planId: d.planId || l.interestedPlanId, connectionType: d.connectionType || 'FTTH', notes: l.notes
    }, ctx);
    update('Subscribers', sub.id, { leadId: l.id });
    update('Leads', l.id, { stage: 'Qualified', subscriberId: sub.id });
    audit(ctx, 'lead.convert', 'Leads', l.id, sub.accountNo);
    return sub;
  });

  /* ---------- complaints ---------- */
  action('tickets.get', {}, function (d, ctx) {
    need(ctx, 'tickets.view');
    var t = mustFind('Tickets', d.id, 'Complaint');
    if (!canSee(ENTITIES.tickets, ctx, t)) fail('This complaint is not assigned to you.', 'FORBIDDEN');
    var comments = decorate(sortRows(all('TicketComments').filter(function (c) { return c.ticketId === t.id; }), 'createdAt', 'asc'));
    var sub = find('Subscribers', t.subscriberId);
    return {
      ticket: decorate([t])[0], comments: comments,
      subscriber: sub ? decorate([sub])[0] : null,
      workorders: decorate(all('WorkOrders').filter(function (w) { return w.ticketId === t.id; })),
      history: sub ? decorate(sortRows(all('Tickets').filter(function (x) { return x.subscriberId === sub.id && x.id !== t.id; }))).slice(0, 5) : []
    };
  });
  action('tickets.comment', { write: true }, function (d, ctx) {
    need(ctx, 'tickets.view');
    var t = mustFind('Tickets', d.ticketId, 'Complaint');
    if (!canSee(ENTITIES.tickets, ctx, t)) fail('This complaint is not assigned to you.', 'FORBIDDEN');
    if (!str(d.comment)) fail('Write a note first.');
    var c = insert('TicketComments', { ticketId: t.id, userId: ctx.user.id, comment: str(d.comment), internal: !!d.internal, system: false, createdAt: nowIso() });
    if (!t.firstResponseAt) update('Tickets', t.id, { firstResponseAt: nowIso() });
    return decorate([c])[0];
  });

  /* ---------- billing ---------- */
  function makeInvoice(s, plan, start, end, opts, ctx) {
    opts = opts || {};
    var amount = round2(opts.amount != null ? opts.amount : plan.price);
    var fee = round2(opts.installationFee || 0), discount = round2(opts.discount || 0);
    var taxPct = plan.taxPercent != null && plan.taxPercent !== '' ? Number(plan.taxPercent) : settingNum('defaultTaxPercent');
    var taxable = Math.max(0, amount + fee - discount);
    var tax = round2(taxable * taxPct / 100), total = round2(taxable + tax);
    var inv = insert('Invoices', {
      invoiceNo: nextNumber('invoiceNo', 'invoicePrefix'), subscriberId: s.id, planId: plan.id,
      description: opts.description || (plan.name + ' internet service'),
      periodStart: start, periodEnd: end, amount: amount, installationFee: fee, discount: discount, taxPercent: taxPct, tax: tax,
      total: total, paid: 0, balance: total, status: 'Unpaid', dueDate: opts.dueDate || addDays(today(), settingNum('invoiceDueDays')),
      notes: opts.notes || '', createdBy: ctx.user.id
    });
    audit(ctx, 'invoice.create', 'Invoices', inv.id, inv.invoiceNo + ' for ' + s.accountNo);
    // Apply any advance the subscriber already paid.
    if (s.creditBalance > 0) {
      var use = Math.min(s.creditBalance, inv.balance);
      inv = applyToInvoice(inv, use);
      update('Subscribers', s.id, { creditBalance: round2(s.creditBalance - use) });
      settleIfPaid(inv);
    }
    return inv;
  }
  function applyToInvoice(inv, amt) {
    var paid = round2(inv.paid + amt), bal = round2(inv.total - paid);
    return update('Invoices', inv.id, { paid: paid, balance: bal, status: bal <= 0 ? 'Paid' : 'Partial' });
  }
  function settleIfPaid(inv) {
    if (inv.status !== 'Paid') return;
    var s = find('Subscribers', inv.subscriberId);
    if (!s || s.status === 'Pending') return;
    var patch = {};
    if (inv.periodEnd && (!s.expiryDate || inv.periodEnd > s.expiryDate)) patch.expiryDate = inv.periodEnd;
    if (s.status === 'Suspended') patch.status = 'Active';
    if (Object.keys(patch).length) update('Subscribers', s.id, patch);
  }
  function renewalPeriod(s, plan) {
    var start = s.expiryDate && s.expiryDate >= today() ? addDays(s.expiryDate, 1) : today();
    return [start, addDays(start, plan.validityDays - 1)];
  }

  action('billing.createInvoice', { write: true }, function (d, ctx) {
    need(ctx, 'billing.invoice');
    var s = mustFind('Subscribers', d.subscriberId, 'Subscriber');
    if (s.status === 'Cancelled') fail('This subscriber is cancelled.');
    var plan = mustFind('Plans', d.planId || s.planId, 'Plan');
    var per = renewalPeriod(s, plan);
    var inv = makeInvoice(s, plan, d.periodStart || per[0], d.periodEnd || per[1], {
      amount: d.amount !== undefined && d.amount !== '' ? Number(d.amount) : undefined,
      discount: Number(d.discount || 0), installationFee: Number(d.installationFee || 0), description: d.description, notes: d.notes, dueDate: d.dueDate
    }, ctx);
    return decorate([inv])[0];
  });

  action('billing.generateRenewals', { write: true }, function (d, ctx) {
    need(ctx, 'billing.invoice');
    var days = Number(d.days == null ? 7 : d.days), lim = addDays(today(), days), made = [];
    var invoices = all('Invoices');
    all('Subscribers').filter(function (s) {
      return (s.status === 'Active' || s.status === 'Suspended') && s.planId && s.expiryDate && s.expiryDate <= lim;
    }).forEach(function (s) {
      var open = invoices.some(function (i) { return i.subscriberId === s.id && i.status !== 'Cancelled' && i.periodEnd > s.expiryDate; });
      if (open) return;
      var plan = find('Plans', s.planId);
      if (!plan) return;
      var per = renewalPeriod(s, plan);
      made.push(makeInvoice(s, plan, per[0], per[1], {}, ctx).invoiceNo);
    });
    audit(ctx, 'billing.renewals', 'Invoices', '', { days: days, created: made.length });
    return { created: made.length, invoiceNos: made };
  });

  action('billing.recordPayment', { write: true }, function (d, ctx) {
    need(ctx, 'billing.collect');
    var s = mustFind('Subscribers', d.subscriberId, 'Subscriber');
    var amount = round2(d.amount);
    if (!(amount > 0)) fail('Enter an amount greater than zero.');
    oneOf(d.method, listSetting('paymentMethods'), 'Payment method');
    if (!d.method) fail('Choose how the subscriber paid.');
    var targets = all('Invoices').filter(function (i) { return i.subscriberId === s.id && (i.status === 'Unpaid' || i.status === 'Partial'); });
    targets = sortRows(targets, 'createdAt', 'asc');
    if (d.invoiceId) {
      var first = targets.filter(function (i) { return i.id === d.invoiceId; });
      if (!first.length) fail('That invoice is already paid or cancelled.');
      targets = first.concat(targets.filter(function (i) { return i.id !== d.invoiceId; }));
    }
    var left = amount, allocations = [];
    targets.forEach(function (inv) {
      if (left <= 0) return;
      var use = Math.min(left, inv.balance);
      var fresh = applyToInvoice(inv, use);
      settleIfPaid(fresh);
      allocations.push({ invoiceId: inv.id, invoiceNo: inv.invoiceNo, amount: round2(use) });
      left = round2(left - use);
    });
    if (left > 0) update('Subscribers', s.id, { creditBalance: round2(find('Subscribers', s.id).creditBalance + left) });
    var pay = insert('Payments', {
      receiptNo: nextNumber('receiptNo', 'receiptPrefix'), subscriberId: s.id, invoiceId: allocations.length ? allocations[0].invoiceId : '',
      amount: amount, method: d.method, reference: str(d.reference), paidAt: d.paidAt || nowIso(), receivedBy: ctx.user.id,
      notes: str(d.notes) + (left > 0 ? (d.notes ? ' ' : '') + '(' + left + ' kept as advance credit)' : ''), allocations: allocations
    });
    audit(ctx, 'payment', 'Payments', pay.id, pay.receiptNo + ' ' + amount + ' from ' + s.accountNo);
    return decorate([pay])[0];
  });

  action('billing.voidInvoice', { write: true }, function (d, ctx) {
    need(ctx, 'billing.void');
    var inv = mustFind('Invoices', d.id, 'Invoice');
    if (inv.paid > 0) fail('Payments have been applied to this invoice, so it cannot be cancelled.');
    if (inv.status === 'Cancelled') fail('This invoice is already cancelled.');
    if (!str(d.reason)) fail('Give a reason for cancelling the invoice.');
    var row = update('Invoices', inv.id, { status: 'Cancelled', balance: 0, notes: (inv.notes ? inv.notes + ' | ' : '') + 'Cancelled: ' + d.reason });
    audit(ctx, 'invoice.cancel', 'Invoices', inv.id, d.reason);
    return decorate([row])[0];
  });

  action('billing.document', {}, function (d, ctx) {
    need(ctx, 'billing.view');
    var table = d.kind === 'receipt' ? 'Payments' : 'Invoices';
    var doc = mustFind(table, d.id, d.kind === 'receipt' ? 'Receipt' : 'Invoice');
    var s = find('Subscribers', doc.subscriberId);
    return { kind: d.kind || 'invoice', doc: decorate([doc])[0], subscriber: s ? decorate([s])[0] : null, settings: getSettings() };
  });

  /* Runs daily from an Apps Script trigger, or by a manager on demand. */
  function runMaintenance(ctx) {
    var grace = settingNum('autoSuspendGraceDays'), cutoff = addDays(today(), -grace), suspended = [];
    all('Subscribers').filter(function (s) { return s.status === 'Active' && s.expiryDate && s.expiryDate < cutoff; }).forEach(function (s) {
      update('Subscribers', s.id, { status: 'Suspended' });
      audit(ctx, 'status', 'Subscribers', s.id, { from: 'Active', to: 'Suspended', reason: 'Plan expired on ' + s.expiryDate + ' (auto)' });
      suspended.push(s.accountNo);
    });
    var now = nowIso();
    all('Sessions').filter(function (x) { return x.expiresAt < now; }).map(function (x) { return x.token; }).forEach(function (t) { remove('Sessions', t); });
    return { suspended: suspended.length, accounts: suspended };
  }
  action('billing.runMaintenance', { write: true }, function (d, ctx) { need(ctx, 'billing.invoice'); return runMaintenance(ctx); });

  /* ---------- dashboard ---------- */
  function monthKey(iso) { return String(iso || '').slice(0, 7); }
  function lastMonths(n) {
    var out = [], d = new Date(); d.setDate(1);
    for (var i = n - 1; i >= 0; i--) { var x = new Date(d.getFullYear(), d.getMonth() - i, 1); out.push(ymd(x).slice(0, 7)); }
    return out;
  }
  function countBy(rows, key) { var m = {}; rows.forEach(function (r) { var k = r[key] || 'Unspecified'; m[k] = (m[k] || 0) + 1; }); return m; }

  action('dashboard.stats', {}, function (d, ctx) {
    need(ctx, 'dashboard.view');
    var subs = all('Subscribers'), t0 = today(), thisMonth = t0.slice(0, 7), now = nowIso(), wk = addDays(t0, 7);
    var out = { generatedAt: now, me: { } };
    if (can(ctx, 'subscribers.view')) {
      out.subscribers = {
        byStatus: countBy(subs, 'status'),
        active: subs.filter(function (s) { return s.status === 'Active'; }).length,
        newThisMonth: subs.filter(function (s) { return monthKey(s.activationDate) === thisMonth; }).length,
        inOnboarding: subs.filter(function (s) { return s.status === 'Pending'; }).length,
        expiringSoon: decorate(sortRows(subs.filter(function (s) { return s.status === 'Active' && s.expiryDate && s.expiryDate <= wk; }), 'expiryDate', 'asc')).slice(0, 8),
        expiringCount: subs.filter(function (s) { return s.status === 'Active' && s.expiryDate && s.expiryDate <= wk; }).length,
        byArea: (function () {
          var m = {}; var areas = {}; all('Areas').forEach(function (a) { areas[a.id] = a.name; });
          subs.filter(function (s) { return s.status === 'Active'; }).forEach(function (s) { var k = areas[s.areaId] || 'No area'; m[k] = (m[k] || 0) + 1; });
          return m;
        })(),
        onboarding: (function () { var m = {}; ONBOARDING_STAGES.slice(0, 5).forEach(function (st) { m[st] = 0; });
          subs.forEach(function (s) { if (s.status === 'Pending' && m[s.onboardingStage] !== undefined) m[s.onboardingStage]++; }); return m; })()
      };
    }
    if (can(ctx, 'tickets.view')) {
      var tk = scoped(ENTITIES.tickets, ctx, all('Tickets')), open = tk.filter(function (t) { return TICKET_OPEN.indexOf(t.status) >= 0; });
      var resolved = tk.filter(function (t) { return t.resolvedAt && monthKey(t.resolvedAt) === thisMonth; });
      out.tickets = {
        open: open.length,
        breached: open.filter(function (t) { return t.slaDueAt && t.slaDueAt < now; }).length,
        mine: open.filter(function (t) { return t.assignedTo === ctx.user.id; }).length,
        unassigned: open.filter(function (t) { return !t.assignedTo; }).length,
        resolvedThisMonth: resolved.length,
        withinSla: resolved.length ? Math.round(resolved.filter(function (t) { return t.resolvedAt <= t.slaDueAt; }).length * 100 / resolved.length) : null,
        byCategory: countBy(open, 'category'), byPriority: countBy(open, 'priority'),
        recent: decorate(sortRows(open, 'slaDueAt', 'asc')).slice(0, 8)
      };
    }
    if (can(ctx, 'workorders.view')) {
      var wo = scoped(ENTITIES.workorders, ctx, all('WorkOrders'));
      out.workorders = {
        pending: wo.filter(function (w) { return ['Pending', 'Scheduled', 'In Progress'].indexOf(w.status) >= 0; }).length,
        today: decorate(wo.filter(function (w) { return w.scheduledDate === t0 && w.status !== 'Completed' && w.status !== 'Cancelled'; })),
        completedThisMonth: wo.filter(function (w) { return monthKey(w.completedAt) === thisMonth; }).length
      };
    }
    if (can(ctx, 'billing.view')) {
      var pays = all('Payments'), invs = all('Invoices'), months = lastMonths(6), rev = {};
      months.forEach(function (m) { rev[m] = 0; });
      pays.forEach(function (p) { var m = monthKey(p.paidAt); if (rev[m] !== undefined) rev[m] = round2(rev[m] + p.amount); });
      var openInv = invs.filter(function (i) { return i.status === 'Unpaid' || i.status === 'Partial'; });
      out.billing = {
        collectedThisMonth: rev[thisMonth] || 0,
        collectedToday: round2(pays.filter(function (p) { return String(p.paidAt).slice(0, 10) === t0; }).reduce(function (a, p) { return a + p.amount; }, 0)),
        outstanding: round2(openInv.reduce(function (a, i) { return a + i.balance; }, 0)),
        overdue: round2(openInv.filter(function (i) { return i.dueDate < t0; }).reduce(function (a, i) { return a + i.balance; }, 0)),
        revenueByMonth: months.map(function (m) { return { month: m, amount: rev[m] }; })
      };
    }
    if (can(ctx, 'leads.view')) {
      var leads = scoped(ENTITIES.leads, ctx, all('Leads'));
      out.leads = {
        open: leads.filter(function (l) { return ['Won', 'Lost'].indexOf(l.stage) < 0; }).length,
        followUpsDue: decorate(leads.filter(function (l) { return ['Won', 'Lost'].indexOf(l.stage) < 0 && l.followUpDate && l.followUpDate <= t0; })).slice(0, 8),
        byStage: countBy(leads, 'stage')
      };
    }
    return out;
  });

  /* ---------- global search ---------- */
  action('search', {}, function (d, ctx) {
    var q = lc(d.q);
    if (q.length < 2) return [];
    var out = [];
    function add(entity, type, title, sub) {
      var e = ENTITIES[entity];
      if (!can(ctx, e.view)) return;
      applyFilters(entity, scoped(e, ctx, all(e.table)), { q: q }, ctx).slice(0, 6).forEach(function (r) {
        out.push({ type: type, entity: entity, id: r.id, title: title(r), sub: sub(r) });
      });
    }
    add('subscribers', 'Subscriber', function (r) { return r.name; }, function (r) { return r.accountNo + ' · ' + r.phone + ' · ' + r.status; });
    add('tickets', 'Complaint', function (r) { return r.ticketNo + ' ' + r.subject; }, function (r) { return r.status + ' · ' + r.priority; });
    add('leads', 'Lead', function (r) { return r.name; }, function (r) { return r.leadNo + ' · ' + r.phone + ' · ' + r.stage; });
    add('invoices', 'Invoice', function (r) { return r.invoiceNo; }, function (r) { return r.status + ' · ' + r.total; });
    add('workorders', 'Work order', function (r) { return r.woNo + ' ' + r.type; }, function (r) { return r.status + ' · ' + (r.scheduledDate || 'unscheduled'); });
    return out;
  });

  /* ---------- reports ---------- */
  function table(title, columns, rows) { return { title: title, columns: columns, rows: rows }; }
  function mapRows(m) { return Object.keys(m).sort(function (a, b) { return m[b] - m[a]; }).map(function (k) { return [k, m[k]]; }); }
  function inRange(iso, from, to) { var x = String(iso || '').slice(0, 10); return x && (!from || x >= from) && (!to || x <= to); }

  action('reports.run', {}, function (d, ctx) {
    need(ctx, 'reports.view');
    var from = d.from || '', to = d.to || '', type = d.type || 'subscribers', sections = [];
    if (type === 'subscribers') {
      var subs = all('Subscribers'), plans = {}, areas = {};
      all('Plans').forEach(function (p) { plans[p.id] = p.name; });
      all('Areas').forEach(function (a) { areas[a.id] = a.name; });
      sections.push(table('Subscribers by status', ['Status', 'Subscribers'], mapRows(countBy(subs, 'status'))));
      var active = subs.filter(function (s) { return s.status === 'Active'; });
      var byPlan = {}, byArea = {};
      active.forEach(function (s) { var p = plans[s.planId] || 'No plan', a = areas[s.areaId] || 'No area'; byPlan[p] = (byPlan[p] || 0) + 1; byArea[a] = (byArea[a] || 0) + 1; });
      sections.push(table('Active subscribers by plan', ['Plan', 'Subscribers'], mapRows(byPlan)));
      sections.push(table('Active subscribers by area', ['Area', 'Subscribers'], mapRows(byArea)));
      sections.push(table('Active subscribers by connection type', ['Connection', 'Subscribers'], mapRows(countBy(active, 'connectionType'))));
      var act = subs.filter(function (s) { return inRange(s.activationDate, from, to); });
      var growth = {}; act.forEach(function (s) { var m = monthKey(s.activationDate); growth[m] = (growth[m] || 0) + 1; });
      sections.push(table('New activations by month', ['Month', 'Activations'], Object.keys(growth).sort().map(function (k) { return [k, growth[k]]; })));
    } else if (type === 'tickets') {
      var tk = all('Tickets').filter(function (t) { return inRange(t.createdAt, from, to); });
      sections.push(table('Complaints by category', ['Category', 'Complaints'], mapRows(countBy(tk, 'category'))));
      sections.push(table('Complaints by status', ['Status', 'Complaints'], mapRows(countBy(tk, 'status'))));
      var res = tk.filter(function (t) { return t.resolvedAt; });
      var hrs = function (t) { return (new Date(t.resolvedAt) - new Date(t.createdAt)) / 3600000; };
      sections.push(table('Service levels', ['Measure', 'Value'], [
        ['Complaints logged', tk.length], ['Resolved', res.length],
        ['Average hours to resolve', res.length ? round2(res.reduce(function (a, t) { return a + hrs(t); }, 0) / res.length) : '—'],
        ['Resolved within SLA', res.length ? Math.round(res.filter(function (t) { return t.resolvedAt <= t.slaDueAt; }).length * 100 / res.length) + '%' : '—'],
        ['Average rating (1–5)', (function () { var r = tk.filter(function (t) { return t.rating > 0; }); return r.length ? round2(r.reduce(function (a, t) { return a + t.rating; }, 0) / r.length) : '—'; })()]
      ]));
      var staff = {};
      tk.forEach(function (t) {
        var k = t.assignedTo ? userName(t.assignedTo) : 'Unassigned';
        staff[k] = staff[k] || { n: 0, r: 0, h: 0, sla: 0 };
        staff[k].n++;
        if (t.resolvedAt) { staff[k].r++; staff[k].h += hrs(t); if (t.resolvedAt <= t.slaDueAt) staff[k].sla++; }
      });
      sections.push(table('Performance by assignee', ['Assignee', 'Assigned', 'Resolved', 'Avg hours', 'Within SLA'],
        Object.keys(staff).map(function (k) { var x = staff[k]; return [k, x.n, x.r, x.r ? round2(x.h / x.r) : '—', x.r ? Math.round(x.sla * 100 / x.r) + '%' : '—']; })));
    } else if (type === 'collections') {
      var pays = all('Payments').filter(function (p) { return inRange(p.paidAt, from, to); });
      var sum = function (rows) { return round2(rows.reduce(function (a, p) { return a + p.amount; }, 0)); };
      var byM = {}, byMethod = {}, byUser = {};
      pays.forEach(function (p) {
        var m = monthKey(p.paidAt); byM[m] = round2((byM[m] || 0) + p.amount);
        byMethod[p.method] = round2((byMethod[p.method] || 0) + p.amount);
        var u = userName(p.receivedBy); byUser[u] = round2((byUser[u] || 0) + p.amount);
      });
      sections.push(table('Collections by month', ['Month', 'Collected'], Object.keys(byM).sort().map(function (k) { return [k, byM[k]]; })));
      sections.push(table('Collections by method', ['Method', 'Collected'], mapRows(byMethod)));
      sections.push(table('Collections by staff', ['Collected by', 'Collected'], mapRows(byUser)));
      var buckets = { 'Not yet due': 0, '1–30 days': 0, '31–60 days': 0, '61–90 days': 0, 'Over 90 days': 0 }, t0 = today();
      all('Invoices').filter(function (i) { return i.status === 'Unpaid' || i.status === 'Partial'; }).forEach(function (i) {
        var late = daysBetween(i.dueDate, t0);
        var k = late <= 0 ? 'Not yet due' : late <= 30 ? '1–30 days' : late <= 60 ? '31–60 days' : late <= 90 ? '61–90 days' : 'Over 90 days';
        buckets[k] = round2(buckets[k] + i.balance);
      });
      sections.push(table('Outstanding by age', ['Overdue by', 'Amount'], Object.keys(buckets).map(function (k) { return [k, buckets[k]]; })));
      sections.push(table('Summary', ['Measure', 'Value'], [['Payments', pays.length], ['Total collected', sum(pays)]]));
    } else if (type === 'leads') {
      var leads = all('Leads').filter(function (l) { return inRange(l.createdAt, from, to); });
      sections.push(table('Leads by stage', ['Stage', 'Leads'], ENUMS.leadStage.map(function (s) { return [s, leads.filter(function (l) { return l.stage === s; }).length]; })));
      var src = {};
      leads.forEach(function (l) { var k = l.source || 'Unspecified'; src[k] = src[k] || [0, 0]; src[k][0]++; if (l.stage === 'Won') src[k][1]++; });
      sections.push(table('Conversion by source', ['Source', 'Leads', 'Won', 'Conversion'], Object.keys(src).map(function (k) { return [k, src[k][0], src[k][1], Math.round(src[k][1] * 100 / src[k][0]) + '%']; })));
      var owner = {};
      leads.forEach(function (l) { var k = l.assignedTo ? userName(l.assignedTo) : 'Unassigned'; owner[k] = owner[k] || [0, 0]; owner[k][0]++; if (l.stage === 'Won') owner[k][1]++; });
      sections.push(table('Conversion by owner', ['Owner', 'Leads', 'Won', 'Conversion'], Object.keys(owner).map(function (k) { return [k, owner[k][0], owner[k][1], Math.round(owner[k][1] * 100 / owner[k][0]) + '%']; })));
    } else fail('Unknown report.');
    return { type: type, from: from, to: to, sections: sections };
  });

  /* ---------- users ---------- */
  action('users.list', {}, function (d, ctx) {
    need(ctx, 'users.manage');
    var q = lc(d.q), now = nowIso();
    var rows = all('Users').filter(function (u) { return !q || [u.username, u.fullName, u.email, u.phone].some(function (v) { return lc(v).indexOf(q) >= 0; }); });
    return decorate(sortRows(rows, 'fullName', 'asc')).map(function (u) { u.locked = !!(u.lockedUntil && u.lockedUntil > now); return u; });
  });
  function validateUser(o) {
    if (o.username !== undefined && !/^[a-z0-9._-]{3,30}$/.test(o.username)) fail('Usernames use 3–30 lowercase letters, numbers, dots, dashes or underscores.');
    if (o.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) fail('That email address does not look right.');
    if (o.roleId !== undefined) mustFind('Roles', o.roleId, 'Role');
    oneOf(o.status, ['Active', 'Disabled'], 'Status');
  }
  action('users.create', { write: true }, function (d, ctx) {
    need(ctx, 'users.manage');
    var o = pick(d, ['username', 'fullName', 'email', 'phone', 'roleId', 'status']);
    o.username = lc(o.username); o.status = o.status || 'Active';
    if (!o.fullName) fail('Enter the person\'s full name.');
    if (!o.roleId) fail('Choose a role.');
    validateUser(o);
    if (all('Users').some(function (u) { return lc(u.username) === o.username; })) fail('That username is taken.');
    if (o.status === 'Active') checkUserLimit();
    checkPasswordPolicy(d.password);
    var u = insert('Users', o);
    setPassword(u.id, d.password, true);
    audit(ctx, 'create', 'Users', u.id, o.username);
    return decorate([find('Users', u.id)])[0];
  });
  action('users.update', { write: true }, function (d, ctx) {
    need(ctx, 'users.manage');
    var old = clone(mustFind('Users', d.id, 'User'));
    var p = pick(d.data || {}, ['fullName', 'email', 'phone', 'roleId', 'status']);
    validateUser(p);
    if (d.id === ctx.user.id && (p.status === 'Disabled' || (p.roleId && p.roleId !== old.roleId))) fail('You cannot disable your own account or change your own role.');
    if (p.status === 'Active' && old.status !== 'Active') checkUserLimit();
    if (old.roleId === 'ROL-ADMIN' && ((p.roleId && p.roleId !== 'ROL-ADMIN') || p.status === 'Disabled')) {
      var admins = all('Users').filter(function (u) { return u.roleId === 'ROL-ADMIN' && u.status === 'Active'; });
      if (admins.length <= 1) fail('Keep at least one active Super Admin.');
    }
    var row = update('Users', d.id, p);
    if (p.status === 'Disabled') all('Sessions').filter(function (s) { return s.userId === d.id; }).map(function (s) { return s.token; }).forEach(function (t) { remove('Sessions', t); });
    audit(ctx, 'update', 'Users', d.id, diff(old, row, Object.keys(p)));
    return decorate([row])[0];
  });
  action('users.resetPassword', { write: true }, function (d, ctx) {
    need(ctx, 'users.manage');
    mustFind('Users', d.id, 'User');
    setPassword(d.id, String(d.password || ''), true);
    all('Sessions').filter(function (s) { return s.userId === d.id; }).map(function (s) { return s.token; }).forEach(function (t) { remove('Sessions', t); });
    audit(ctx, 'password.reset', 'Users', d.id, '');
    return true;
  });
  action('users.unlock', { write: true }, function (d, ctx) {
    need(ctx, 'users.manage');
    update('Users', mustFind('Users', d.id, 'User').id, { lockedUntil: '', failedAttempts: 0 });
    audit(ctx, 'unlock', 'Users', d.id, '');
    return true;
  });
  action('users.delete', { write: true }, function (d, ctx) {
    need(ctx, 'users.manage');
    var u = mustFind('Users', d.id, 'User');
    if (u.id === ctx.user.id) fail('You cannot delete your own account.');
    var used = ['Tickets', 'WorkOrders', 'Leads', 'Payments'].some(function (t) { return all(t).some(function (r) { return r.assignedTo === u.id || r.createdBy === u.id || r.receivedBy === u.id; }); });
    if (used) fail('This user has work on record. Disable the account instead so the history stays readable.');
    remove('Users', u.id);
    audit(ctx, 'delete', 'Users', u.id, u.username);
    return true;
  });

  /* ---------- roles ---------- */
  action('roles.list', {}, function (d, ctx) {
    need(ctx, 'roles.manage');
    var users = all('Users');
    return sortRows(all('Roles'), 'name', 'asc').map(function (r) {
      var o = strip(r); o.userCount = users.filter(function (u) { return u.roleId === r.id; }).length; return o;
    });
  });
  function cleanPerms(list) { return (list || []).filter(function (p) { return ALL_PERMS.indexOf(p) >= 0; }); }
  action('roles.save', { write: true }, function (d, ctx) {
    need(ctx, 'roles.manage');
    var name = str(d.name);
    if (!name) fail('Give the role a name.');
    if (all('Roles').some(function (r) { return lc(r.name) === lc(name) && r.id !== d.id; })) fail('A role with that name already exists.');
    var perms = cleanPerms(d.permissions);
    if (d.id) {
      var old = mustFind('Roles', d.id, 'Role');
      if (old.id === 'ROL-ADMIN') fail('The Super Admin role always has full access and cannot be edited.');
      var row = update('Roles', d.id, { name: name, description: str(d.description), permissions: perms });
      audit(ctx, 'update', 'Roles', d.id, { name: name, permissions: perms.length });
      return strip(row);
    }
    var created = insert('Roles', { name: name, description: str(d.description), permissions: perms, system: false });
    audit(ctx, 'create', 'Roles', created.id, name);
    return strip(created);
  });
  action('roles.delete', { write: true }, function (d, ctx) {
    need(ctx, 'roles.manage');
    var r = mustFind('Roles', d.id, 'Role');
    if (r.system) fail('Built-in roles cannot be deleted. You can edit their permissions instead.');
    if (all('Users').some(function (u) { return u.roleId === r.id; })) fail('Move the users in this role to another role first.');
    remove('Roles', r.id);
    audit(ctx, 'delete', 'Roles', r.id, r.name);
    return true;
  });

  /* ---------- settings & audit ---------- */
  action('settings.update', { write: true }, function (d, ctx) {
    need(ctx, 'settings.manage');
    var changed = {};
    Object.keys(d.values || {}).forEach(function (k) {
      if (!(k in DEFAULT_SETTINGS)) return;
      var v = str(d.values[k]);
      if ((k === 'primaryColor' || k === 'accentColor') && v && !/^#[0-9a-fA-F]{6}$/.test(v)) fail('Colours must be hex values such as #0B6E69.');
      if (/^(sla|sessionHours|passwordMinLength|maxLoginAttempts|lockMinutes|invoiceDueDays|defaultTaxPercent|autoSuspendGraceDays)/.test(k) && v !== '' && isNaN(Number(v))) fail(k + ' must be a number.');
      if (/Prefix$/.test(k) && !/^[A-Z0-9]{1,8}$/.test(v)) fail('Number prefixes use 1–8 capital letters or digits.');
      var row = find('Settings', k);
      if (row && row.value === v) return;
      if (row) update('Settings', k, { value: v }); else insert('Settings', { key: k, value: v });
      changed[k] = v;
    });
    settingsCache = null;
    if (Object.keys(changed).length) audit(ctx, 'settings', 'Settings', '', changed);
    return getSettings();
  });

  action('audit.list', {}, function (d, ctx) {
    need(ctx, 'audit.view');
    var q = lc(d.q), f = d.filters || {};
    var rows = all('AuditLog').filter(function (a) {
      if (q && [a.username, a.action, a.entity, a.entityId, a.details].join(' ').toLowerCase().indexOf(q) < 0) return false;
      if (f.entity && a.entity !== f.entity) return false;
      if (f.userId && a.userId !== f.userId) return false;
      if (f._from && a.at.slice(0, 10) < f._from) return false;
      if (f._to && a.at.slice(0, 10) > f._to) return false;
      return true;
    });
    var p = paginate(sortRows(rows, 'at', 'desc'), d);
    p.rows = p.rows.map(strip);
    return p;
  });

  /* =====================================================================
   * Setup and sample data
   * ===================================================================== */
  function ensureSchema() {
    Object.keys(SCHEMA).forEach(function (t) { platform.storage.ensureTable(t, SCHEMA[t].map(function (f) { return f.name; })); });
    cache = {};
  }

  /* Creates tables, default settings, built-in roles and the first admin. Safe to run again. */
  function bootstrap(adminPassword) {
    return platform.withLock(function () {
      ensureSchema();
      var existing = {};
      all('Settings').forEach(function (r) { existing[r.key] = true; });
      Object.keys(DEFAULT_SETTINGS).forEach(function (k) { if (!existing[k]) insert('Settings', { key: k, value: DEFAULT_SETTINGS[k] }); });
      DEFAULT_ROLES.forEach(function (r) { if (!find('Roles', r.id)) insert('Roles', r); });
      var created = false;
      if (!all('Users').some(function (u) { return u.roleId === 'ROL-ADMIN'; })) {
        var u = insert('Users', { id: 'USR-ADMIN', username: 'admin', fullName: 'System Administrator', roleId: 'ROL-ADMIN', status: 'Active' });
        setPassword(u.id, adminPassword || 'ChangeMe123', true);
        created = true;
      }
      settingsCache = null;
      return { adminCreated: created };
    });
  }

  /* Fills an empty CRM with realistic sample data. Used by the demo, and optionally after setup. */
  function seedSample() {
    return platform.withLock(function () {
      ensureSchema();
      if (all('Subscribers').length) return { skipped: true };
      var seed = 7;
      function rnd() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }
      function pickOne(a) { return a[Math.floor(rnd() * a.length)]; }
      function daysAgoIso(n, h) { var d = new Date(); d.setDate(d.getDate() - n); d.setHours(h == null ? 9 + Math.floor(rnd() * 9) : h, Math.floor(rnd() * 60), 0, 0); return d.toISOString(); }
      var sys = { user: find('Users', 'USR-ADMIN') || all('Users')[0] };

      var staff = [
        ['meera', 'Meera Pillai', 'ROL-MANAGER'], ['arjun', 'Arjun Nair', 'ROL-SUPPORT'], ['fatima', 'Fatima Sheikh', 'ROL-SUPPORT'],
        ['rohit', 'Rohit Verma', 'ROL-BILLING'], ['suresh', 'Suresh Kumar', 'ROL-TECH'], ['imran', 'Imran Ali', 'ROL-TECH'], ['kavya', 'Kavya Rao', 'ROL-SALES']
      ].map(function (s) {
        var u = insert('Users', { username: s[0], fullName: s[1], roleId: s[2], status: 'Active', email: s[0] + '@example.com', phone: '98' + pad(Math.floor(rnd() * 99999999), 8) });
        setPassword(u.id, 'Demo1234', false);
        return u;
      });
      var by = function (u) { return staff.filter(function (s) { return s.username === u; })[0].id; };
      var techs = [by('suresh'), by('imran')], agents = [by('arjun'), by('fatima')];

      var areas = [
        ['NTH', 'North Hills', 'Area'], ['RVS', 'Riverside', 'Area'], ['OLD', 'Old Town', 'Area'], ['IND', 'Industrial Estate', 'Area'], ['LKV', 'Lake View', 'Area']
      ].map(function (a) { return insert('Areas', { code: a[0], name: a[1], type: a[2], status: 'Active', capacity: 512, address: a[1] + ' main road' }); });
      insert('Areas', { code: 'POP-1', name: 'Central POP', type: 'POP', status: 'Active', capacity: 4096, address: 'Exchange building, Old Town', parentId: '' });
      insert('Areas', { code: 'OLT-NTH-1', name: 'North Hills OLT 1', type: 'OLT', status: 'Active', capacity: 1024, parentId: areas[0].id });

      var plans = [
        ['HOME-50', 'Home 50', 'FTTH', 50, 50, 0, 30, 499, 1000, 'Unlimited data for small homes'],
        ['HOME-100', 'Home 100', 'FTTH', 100, 100, 0, 30, 699, 1000, 'Unlimited data for families'],
        ['HOME-300', 'Home 300', 'FTTH', 300, 300, 0, 30, 999, 500, 'Gaming and streaming'],
        ['AIR-30', 'AirFiber 30', 'Wireless', 30, 10, 500, 30, 449, 1500, 'Wireless for areas without fibre'],
        ['BIZ-500', 'Business 500', 'FTTH', 500, 500, 0, 30, 2499, 0, 'Static IP and priority support']
      ].map(function (p) {
        return insert('Plans', { code: p[0], name: p[1], connectionType: p[2], speedDown: p[3], speedUp: p[4], dataLimitGb: p[5], validityDays: p[6], price: p[7], taxPercent: 18, installationFee: p[8], status: 'Active', description: p[9] });
      });

      var first = ['Aarav', 'Diya', 'Kabir', 'Ananya', 'Vihaan', 'Isha', 'Reyansh', 'Saanvi', 'Aditya', 'Myra', 'Arnav', 'Kiara', 'Dhruv', 'Anika', 'Ishaan', 'Navya', 'Rahul', 'Pooja', 'Sanjay', 'Lakshmi', 'Vikram', 'Neha', 'Joseph', 'Mary', 'Harpreet', 'Gurpreet', 'Ayesha', 'Zoya', 'Nikhil', 'Sneha'];
      var last = ['Sharma', 'Iyer', 'Menon', 'Gupta', 'Reddy', 'Das', 'Singh', 'Khan', 'Thomas', 'Patel', 'Joshi', 'Mehta', 'Bose', 'Kulkarni'];
      var streets = ['Temple Street', 'Station Road', 'MG Road', 'Lake Road', 'Market Lane', 'Church Road', 'Park Avenue', '2nd Cross'];

      var subs = [];
      for (var i = 0; i < 46; i++) {
        var name = first[i % first.length] + ' ' + pickOne(last);
        var area = pickOne(areas), plan = i % 9 === 0 ? plans[4] : pickOne(plans.slice(0, 4));
        var ageDays = Math.floor(rnd() * 170) + 5;
        var stageIdx = i < 38 ? 5 : (i - 38) % 5;
        var s = insert('Subscribers', {
          accountNo: nextNumber('accountNo', 'accountPrefix'), name: name, phone: '9' + pad(Math.floor(rnd() * 999999999), 9),
          email: name.toLowerCase().replace(/ /g, '.') + '@mail.example', address: (10 + i) + ', ' + pickOne(streets) + ', ' + area.name,
          areaId: area.id, planId: plan.id, connectionType: plan.connectionType, status: stageIdx === 5 ? 'Active' : 'Pending',
          onboardingStage: ONBOARDING_STAGES[stageIdx], onboardingLog: [], kycType: stageIdx >= 2 ? 'Aadhaar' : '', kycNumber: stageIdx >= 2 ? 'XXXX-XXXX-' + pad(Math.floor(rnd() * 9999), 4) : '',
          kycVerified: stageIdx >= 2, pppoeUsername: stageIdx >= 4 ? 'user' + (1000 + i) : '', onuSerial: stageIdx >= 4 ? 'ZTEG' + pad(Math.floor(rnd() * 99999999), 8) : '',
          creditBalance: 0, createdBy: by('kavya'), createdAt: daysAgoIso(stageIdx === 5 ? ageDays : Math.floor(rnd() * 9) + 1)
        });
        if (stageIdx === 5) {
          var actDate = String(s.createdAt).slice(0, 10);
          var cyclesDone = Math.floor(ageDays / 30);
          var start = actDate, expiry = addDays(actDate, plan.validityDays - 1);
          var inv = makeInvoice(s, plan, start, expiry, { installationFee: plan.installationFee, description: 'New connection: ' + plan.name }, sys);
          update('Invoices', inv.id, { createdAt: s.createdAt, dueDate: addDays(actDate, 7) });
          var allPaid = [inv];
          for (var c = 1; c <= cyclesDone; c++) {
            var ps = addDays(actDate, 30 * c);
            var r = makeInvoice(s, plan, ps, addDays(ps, 29), {}, sys);
            update('Invoices', r.id, { createdAt: new Date(parseYmd(addDays(ps, -3)).getTime() + 36e6).toISOString(), dueDate: addDays(ps, 4) });
            allPaid.push(r);
            expiry = addDays(ps, 29);
          }
          // Most subscribers pay; a few fall behind on the latest cycle.
          var late = i % 7 === 3 || i % 11 === 5;
          allPaid.forEach(function (iv, idx) {
            if (late && idx === allPaid.length - 1) return;
            var payDay = addDays(iv.periodStart, Math.floor(rnd() * 4));
            if (payDay > today()) payDay = today();
            var fresh = applyToInvoice(find('Invoices', iv.id), iv.total);
            insert('Payments', {
              receiptNo: nextNumber('receiptNo', 'receiptPrefix'), subscriberId: s.id, invoiceId: iv.id, amount: iv.total,
              method: pickOne(['UPI', 'UPI', 'Cash', 'Card', 'Online', 'Bank transfer']), reference: 'TXN' + Math.floor(rnd() * 1e9),
              paidAt: new Date(parseYmd(payDay).getTime() + (10 + Math.floor(rnd() * 8)) * 3600000).toISOString(), receivedBy: pickOne([by('rohit'), by('rohit'), by('arjun')]),
              notes: '', allocations: [{ invoiceId: iv.id, invoiceNo: iv.invoiceNo, amount: iv.total }]
            });
            return fresh;
          });
          var lastPaid = late ? allPaid[allPaid.length - 2] : allPaid[allPaid.length - 1];
          var status = 'Active', exp = lastPaid ? lastPaid.periodEnd : expiry;
          if (late && addDays(exp, 3) < today()) status = 'Suspended';
          if (i === 37) status = 'Disconnected';
          s = update('Subscribers', s.id, { status: status, activationDate: actDate, expiryDate: exp,
            ipAddress: plan.code === 'BIZ-500' ? '203.0.113.' + (10 + i) : '', macAddress: 'A4:2B:' + pad(i, 2) + ':7C:1E:' + pad(i * 3 % 99, 2),
            onboardingLog: [{ stage: 'Completed', at: s.createdAt, by: 'Kavya Rao', note: 'Activated' }] });
        } else if (stageIdx >= 3) {
          var w = insert('WorkOrders', { woNo: nextNumber('woNo', 'woPrefix'), type: 'Installation', subscriberId: s.id, assignedTo: pickOne(techs), priority: 'Medium',
            status: stageIdx === 4 ? 'Completed' : 'Scheduled', scheduledDate: stageIdx === 4 ? addDays(today(), -1) : today(), address: s.address,
            notes: 'New connection', completionNotes: stageIdx === 4 ? 'ONT installed, signal -19 dBm' : '', completedAt: stageIdx === 4 ? daysAgoIso(1) : '', createdBy: by('kavya') });
        }
        subs.push(s);
      }

      var cats = listSetting('ticketCategories');
      var subjects = { 'No internet': 'No internet since morning', 'Slow speed': 'Speed far below plan in the evening', 'Intermittent connection': 'Connection drops every few minutes',
        'Billing': 'Charged twice for this month', 'Router / ONT': 'Router lights blinking red', 'Relocation': 'Shifting to a new flat next week', 'Plan change': 'Wants to upgrade plan', 'Other': 'Needs a static IP quote' };
      var active = subs.filter(function (s) { return s.status !== 'Pending'; });
      for (var k = 0; k < 34; k++) {
        var sub = pickOne(active), cat = pickOne(cats), prio = pickOne(['Critical', 'High', 'Medium', 'Medium', 'Low']);
        // Open complaints are recent so SLA states vary; closed ones spread over six weeks.
        var created = k < 12 ? new Date(Date.now() - (1 + rnd() * slaHours(prio) * 1.3) * 3600000).toISOString() : daysAgoIso(Math.floor(rnd() * 40));
        var assigned = k % 6 === 0 ? '' : pickOne(agents.concat(techs));
        var st = k < 12 ? pickOne(['Open', 'Assigned', 'In Progress', 'On Hold']) : pickOne(['Resolved', 'Closed', 'Closed']);
        if (!assigned && st !== 'Open') assigned = pickOne(agents);
        var slaDue = new Date(new Date(created).getTime() + slaHours(prio) * 3600000).toISOString();
        var resolvedAt = (st === 'Resolved' || st === 'Closed') ? new Date(new Date(created).getTime() + (2 + rnd() * slaHours(prio) * 1.4) * 3600000).toISOString() : '';
        if (resolvedAt > nowIso()) resolvedAt = nowIso();
        var t = insert('Tickets', { ticketNo: nextNumber('ticketNo', 'ticketPrefix'), subscriberId: sub.id, category: cat, priority: prio, status: st,
          channel: pickOne(ENUMS.channel), subject: subjects[cat] || cat, description: 'Customer reports: ' + (subjects[cat] || cat).toLowerCase() + '.',
          assignedTo: assigned, slaDueAt: slaDue, firstResponseAt: assigned ? new Date(new Date(created).getTime() + 1800000).toISOString() : '',
          resolvedAt: resolvedAt, closedAt: st === 'Closed' ? resolvedAt : '', resolution: resolvedAt ? pickOne(['Restarted ONT and re-provisioned PPPoE session.', 'Replaced faulty patch cord at FDB.', 'Explained bill; duplicate charge reversed.', 'Channel changed on router; speed normal.']) : '',
          rating: st === 'Closed' ? 3 + Math.floor(rnd() * 3) : 0, createdBy: pickOne(agents), createdAt: created });
        insert('TicketComments', { ticketId: t.id, userId: t.createdBy, comment: 'Complaint logged.', internal: true, system: true, createdAt: created });
        if (resolvedAt) insert('TicketComments', { ticketId: t.id, userId: assigned, comment: t.resolution, internal: false, system: false, createdAt: resolvedAt });
        if (cat === 'No internet' || cat === 'Router / ONT') {
          insert('WorkOrders', { woNo: nextNumber('woNo', 'woPrefix'), type: 'Repair', subscriberId: sub.id, ticketId: t.id, assignedTo: pickOne(techs), priority: prio,
            status: resolvedAt ? 'Completed' : 'Scheduled', scheduledDate: String(created).slice(0, 10) < today() && !resolvedAt ? today() : String(created).slice(0, 10), address: sub.address, notes: t.subject,
            completionNotes: resolvedAt ? t.resolution : '', completedAt: resolvedAt, createdBy: t.createdBy, createdAt: created });
        }
      }

      var srcs = listSetting('leadSources');
      for (var l = 0; l < 22; l++) {
        var stg = pickOne(['New', 'New', 'Contacted', 'Site survey', 'Qualified', 'Lost', 'Won']);
        var ln = pickOne(first) + ' ' + pickOne(last);
        insert('Leads', { leadNo: nextNumber('leadNo', 'leadPrefix'), name: ln, phone: '8' + pad(Math.floor(rnd() * 999999999), 9), email: '', address: pickOne(streets) + ', ' + pickOne(areas).name,
          areaId: pickOne(areas).id, source: pickOne(srcs), interestedPlanId: pickOne(plans).id, stage: stg, assignedTo: by('kavya'),
          followUpDate: stg === 'Won' || stg === 'Lost' ? '' : addDays(today(), Math.floor(rnd() * 8) - 3), notes: '', lostReason: stg === 'Lost' ? pickOne(['Price too high', 'Area not feasible', 'Chose competitor']) : '',
          createdBy: by('kavya'), createdAt: daysAgoIso(Math.floor(rnd() * 60)) });
      }

      var gear = [['ONT', 'GPON ONT dual-band'], ['Router', 'Wi-Fi 6 router'], ['ONT', 'XPON ONT single-band'], ['Antenna', '5 GHz CPE antenna']];
      for (var g = 0; g < 28; g++) {
        var item = pickOne(gear), assignedSub = g < 14 ? pickOne(active) : null;
        insert('Inventory', { sku: item[0].toUpperCase() + '-' + pad(g + 1, 3), name: item[1], category: item[0], serialNo: 'SN' + pad(Math.floor(rnd() * 1e9), 9), quantity: 1, unit: 'pcs',
          status: assignedSub ? 'Assigned' : (g % 9 === 0 ? 'Faulty' : 'In stock'), subscriberId: assignedSub ? assignedSub.id : '', location: assignedSub ? 'Customer premises' : 'Main store', cost: item[0] === 'Router' ? 1850 : 1400 });
      }
      insert('Inventory', { sku: 'CBL-DROP', name: 'FTTH drop cable (2F)', category: 'Cable', quantity: 3200, unit: 'm', status: 'In stock', location: 'Main store', cost: 9 });
      insert('Inventory', { sku: 'SPL-1x8', name: 'PLC splitter 1x8', category: 'Splitter', quantity: 40, unit: 'pcs', status: 'In stock', location: 'Main store', cost: 320 });

      audit(sys, 'seed', 'System', '', 'Sample data loaded');
      return { ok: true };
    });
  }

  /* =====================================================================
   * Entry point
   * ===================================================================== */
  function handle(req) {
    cache = {}; settingsCache = null;
    req = req || {};
    try {
      var a = ACTIONS[req.action];
      if (!a) fail('Unknown action: ' + req.action);
      // Writes inside withLock are all-or-nothing on Sheets: an error discards them,
      // unless the error is marked commit (for example a failed login attempt counter).
      var run = function () {
        cache = {}; settingsCache = null; // the platform may re-run this after a stale read
        try {
          var ctx = a.pub ? null : authenticate(req.token);
          if (ctx && ctx.user.mustChangePassword && ['auth.changePassword', 'auth.logout', 'app.bootstrap'].indexOf(req.action) < 0) {
            fail('Change your password to continue.', 'PASSWORD_CHANGE');
          }
          return { value: a.fn(req.data || {}, ctx) };
        } catch (e) {
          if (e && e.commit) return { error: e };
          throw e;
        }
      };
      var res = a.write || req.action === 'auth.logout' ? platform.withLock(run) : run();
      if (res.error) throw res.error;
      return { ok: true, data: res.value };
    } catch (e) {
      if (e && e.userFacing) return { ok: false, error: e.message, code: e.code };
      return { ok: false, error: 'Something went wrong on the server: ' + (e && e.message ? e.message : e), code: 'SERVER' };
    } finally {
      cache = {}; settingsCache = null;
    }
  }

  return {
    handle: handle, bootstrap: bootstrap, seedSample: seedSample, ensureSchema: ensureSchema,
    usage: function () {
      cache = {}; settingsCache = null;
      var s = getSettings();
      return { users: activeUserCount(), subscribers: countedSubscribers(), companyName: s.companyName };
    },
    runMaintenance: function () {
      return platform.withLock(function () {
        cache = {}; settingsCache = null;
        var admin = find('Users', 'USR-ADMIN') || all('Users')[0];
        return runMaintenance({ user: admin, perms: ['*'] });
      });
    },
    schema: SCHEMA, version: CRM_VERSION
  };
}
