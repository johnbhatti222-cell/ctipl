/**
 * ISP CRM — multi-company host.
 *
 * One backend serves many companies. Each company has its own store (a Google Sheet),
 * its own staff, roles, data and branding. A registry (tables _Companies, _Owners and
 * _OwnerSessions, kept in the main spreadsheet) lists the companies and the platform
 * owners who manage them.
 *
 * Like Core.gs, this file runs unchanged in two places: Apps Script (Tenancy.gs) and the
 * browser demo (frontend/js/crm-tenancy.js). Everything platform-specific comes from `host`:
 *   host.registry            a platform ({ storage, sha256Hex, uuid, withLock }) for the registry tables
 *   host.openStore(storeId)  a platform for one company's store ('' is the main spreadsheet)
 *   host.createStore(title)  creates an empty store for a new company and returns its storeId
 *   host.clearStoreCache(storeId)   optional: drops a store's cached tables
 *   createCRM                from Core.gs
 *
 * Requests carry { company: '<code>' }. Without a code they go to the default company,
 * which is the one that existed before multi-company support was added.
 * Actions starting with "owner." are the platform owner's console.
 */
function createHost(host) {
  'use strict';

  var REG = {
    _Companies: ['id', 'code', 'name', 'storeId', 'status', 'maxUsers', 'maxSubscribers', 'expiresOn',
      'contactName', 'contactPhone', 'contactEmail', 'notes', 'isDefault', 'createdAt', 'updatedAt'],
    _Owners: ['id', 'username', 'fullName', 'salt', 'passwordHash', 'mustChangePassword', 'failedAttempts',
      'lockedUntil', 'status', 'lastLogin', 'createdAt'],
    _OwnerSessions: ['token', 'ownerId', 'createdAt', 'expiresAt']
  };
  var OWNER_TOKEN_PREFIX = 'own.';
  var OWNER_SESSION_HOURS = 12;
  var MAX_ATTEMPTS = 5, LOCK_MINUTES = 15;
  var RESERVED_CODES = ['owner', 'admin', 'api', 'www', 'demo-reset'];
  var reg = host.registry;

  /* ---------- helpers ---------- */
  function UserError(message, code) { var e = new Error(message); e.userFacing = true; e.code = code || 'BAD_REQUEST'; return e; }
  function fail(message, code) { throw UserError(message, code); }
  function nowIso() { return new Date().toISOString(); }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function str(v) { return v == null ? '' : String(v).trim(); }
  function lc(v) { return str(v).toLowerCase(); }
  function num(v) { var n = Math.floor(Number(v)); return isFinite(n) && n > 0 ? n : 0; }
  function newId(prefix) { return prefix + '-' + reg.uuid().replace(/-/g, '').slice(0, 12).toUpperCase(); }

  /* ---------- registry tables (plain text rows, like the CRM's own tables) ---------- */
  var cache = {};
  function load(t) {
    if (!cache[t]) {
      var res = reg.storage.readTable(t);
      var headers = res.headers && res.headers.length ? res.headers : REG[t].slice();
      cache[t] = { headers: headers, rows: res.rows.map(function (r, i) {
        var o = { _row: i };
        headers.forEach(function (h, j) { o[h] = r[j] == null ? '' : String(r[j]); });
        return o;
      }) };
    }
    return cache[t];
  }
  function all(t) { return load(t).rows; }
  function encode(t, o) { return load(t).headers.map(function (h) { return o[h] == null ? '' : String(o[h]); }); }
  function insert(t, o) {
    var tb = load(t);
    o._row = tb.rows.length;
    reg.storage.appendRow(t, encode(t, o));
    tb.rows.push(o);
    return o;
  }
  function update(t, row, patch) {
    Object.keys(patch).forEach(function (k) { row[k] = patch[k] == null ? '' : String(patch[k]); });
    if (REG[t].indexOf('updatedAt') >= 0) row.updatedAt = nowIso();
    reg.storage.writeRow(t, row._row, encode(t, row));
    return row;
  }
  function remove(t, row) { reg.storage.deleteRow(t, row._row); delete cache[t]; }
  function inLock(fn) { return reg.withLock(function () { cache = {}; return fn(); }); }

  function ensureRegistry() {
    return inLock(function () {
      Object.keys(REG).forEach(function (t) { reg.storage.ensureTable(t, REG[t]); });
      cache = {};
      if (!all('_Companies').length) {
        // The data that was here before multi-company support becomes the default company.
        insert('_Companies', { id: newId('CMP'), code: 'main', name: '', storeId: '', status: 'Active', maxUsers: '0',
          maxSubscribers: '0', expiresOn: '', isDefault: 'true', createdAt: nowIso(), updatedAt: nowIso() });
        return { created: true };
      }
      return { created: false };
    });
  }

  /* ---------- companies ---------- */
  function companies() { return all('_Companies'); }
  function byCode(code) {
    code = lc(code);
    var list = companies();
    if (!code) return list.filter(function (c) { return c.isDefault === 'true'; })[0] || list[0] || null;
    return list.filter(function (c) { return c.code === code; })[0] || null;
  }
  function byId(id) { return companies().filter(function (c) { return c.id === id; })[0] || null; }
  function resolveCompany(code) {
    var c = byCode(code);
    if (!c && !code && !companies().length) {
      ensureRegistry();             // first request after upgrading: create the registry
      cache = {};
      c = byCode('');
    }
    if (!c) fail('There is no company with the code "' + str(code) + '". Check the link you were given.', 'COMPANY');
    return c;
  }
  function inactiveReason(c) {
    if (c.status !== 'Active') return 'This company\'s CRM access is suspended. Contact your CRM provider.';
    if (c.expiresOn && c.expiresOn < today()) return 'This company\'s CRM subscription ended on ' + c.expiresOn + '. Contact your CRM provider to renew.';
    return '';
  }
  function info(c) {
    return { id: c.id, code: c.code, name: c.name, status: c.status, expiresOn: c.expiresOn, isDefault: c.isDefault === 'true',
      maxUsers: num(c.maxUsers), maxSubscribers: num(c.maxSubscribers), contactName: c.contactName,
      contactPhone: c.contactPhone, contactEmail: c.contactEmail, notes: c.notes, createdAt: c.createdAt };
  }

  /* One CRM instance per company and request, on that company's store. */
  function crmFor(c) {
    var base = host.openStore(c.storeId);
    return host.createCRM({
      storage: base.storage, sha256Hex: base.sha256Hex, uuid: base.uuid, withLock: base.withLock,
      authenticate: ownerAuthForCompany,
      limits: function () { return { maxUsers: num(c.maxUsers), maxSubscribers: num(c.maxSubscribers) }; },
      companyInfo: function () { return { code: c.code, name: c.name, expiresOn: c.expiresOn, maxUsers: num(c.maxUsers), maxSubscribers: num(c.maxSubscribers) }; }
    });
  }

  /* ---------- platform owners ---------- */
  function hashPassword(password, salt) {
    var h = salt + ':' + password;
    for (var i = 0; i < 300; i++) h = reg.sha256Hex(salt + ':' + h);
    return h;
  }
  function checkPassword(pw) {
    if (!pw || String(pw).length < 8) fail('Password must be at least 8 characters.');
    if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) fail('Password must contain at least one letter and one number.');
  }
  function passwordPatch(pw, mustChange) {
    var salt = reg.uuid().replace(/-/g, '');
    return { salt: salt, passwordHash: hashPassword(pw, salt), mustChangePassword: mustChange ? 'true' : 'false', failedAttempts: '0', lockedUntil: '' };
  }
  function ownerSession(token) {
    if (!token) return null;
    var s = all('_OwnerSessions').filter(function (x) { return x.token === token; })[0];
    if (!s || s.expiresAt < nowIso()) return null;
    var o = all('_Owners').filter(function (x) { return x.id === s.ownerId; })[0];
    if (!o || o.status !== 'Active') return null;
    return { owner: o, session: s };
  }
  function needOwner(token) {
    var ctx = ownerSession(token);
    if (!ctx) fail('Please sign in to the owner console.', 'AUTH');
    return ctx;
  }
  /* Lets the platform owner open any company's CRM with full rights, without a staff account there. */
  function ownerAuthForCompany(token) {
    token = String(token || '');
    if (token.indexOf(OWNER_TOKEN_PREFIX) !== 0) return null;
    var ctx = ownerSession(token.slice(OWNER_TOKEN_PREFIX.length));
    if (!ctx) fail('Your owner session has expired. Sign in to the owner console again.', 'AUTH');
    return { user: { id: 'OWNER', username: 'platform.owner', fullName: ctx.owner.fullName || 'Platform owner',
      email: '', phone: '', roleId: 'ROL-ADMIN', status: 'Active', mustChangePassword: false }, perms: ['*'] };
  }
  function ensureOwner(password) {
    return inLock(function () {
      Object.keys(REG).forEach(function (t) { reg.storage.ensureTable(t, REG[t]); });
      cache = {};
      if (all('_Owners').length) return { created: false };
      var o = { id: newId('OWN'), username: 'owner', fullName: 'Platform owner', status: 'Active', createdAt: nowIso() };
      var p = passwordPatch(password || 'ChangeMe123', true);
      Object.keys(p).forEach(function (k) { o[k] = p[k]; });
      insert('_Owners', o);
      return { created: true };
    });
  }
  function resetOwnerPassword(password) {
    return inLock(function () {
      var o = all('_Owners').filter(function (x) { return x.username === 'owner'; })[0] || all('_Owners')[0];
      if (!o) fail('There is no owner account. Run setup first.');
      var p = passwordPatch(password || 'ChangeMe123', true);
      p.status = 'Active';
      update('_Owners', o, p);
      all('_OwnerSessions').filter(function (s) { return s.ownerId === o.id; }).reverse().forEach(function (s) { remove('_OwnerSessions', s); });
      return { username: o.username };
    });
  }

  /* ---------- owner console actions ---------- */
  var OWNER = {};
  OWNER['owner.login'] = function (d) {
    var out = inLock(function () {
      var u = lc(d.username), pw = String(d.password || '');
      var o = all('_Owners').filter(function (x) { return lc(x.username) === u; })[0];
      var generic = 'That username and password do not match.';
      if (!o) return { error: generic };
      if (o.status !== 'Active') return { error: 'This owner account is disabled.' };
      if (o.lockedUntil && o.lockedUntil > nowIso()) return { error: 'Too many failed attempts. Try again in ' + LOCK_MINUTES + ' minutes.' };
      if (hashPassword(pw, o.salt) !== o.passwordHash) {
        var n = num(o.failedAttempts) + 1;
        update('_Owners', o, n >= MAX_ATTEMPTS ? { failedAttempts: '0', lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() } : { failedAttempts: String(n) });
        return { error: generic };      // returned, not thrown, so the attempt counter is saved
      }
      var now = nowIso();
      all('_OwnerSessions').filter(function (s) { return s.expiresAt < now; }).reverse().forEach(function (s) { remove('_OwnerSessions', s); });
      var token = reg.uuid() + reg.uuid().replace(/-/g, '');
      insert('_OwnerSessions', { token: token, ownerId: o.id, createdAt: now, expiresAt: new Date(Date.now() + OWNER_SESSION_HOURS * 3600000).toISOString() });
      update('_Owners', o, { failedAttempts: '0', lockedUntil: '', lastLogin: now });
      return { token: token, mustChangePassword: o.mustChangePassword === 'true' };
    });
    if (out.error) fail(out.error, 'AUTH');
    return out;
  };
  OWNER['owner.logout'] = function (d, token) {
    return inLock(function () {
      var s = all('_OwnerSessions').filter(function (x) { return x.token === token; })[0];
      if (s) remove('_OwnerSessions', s);
      return true;
    });
  };
  OWNER['owner.me'] = function (d, token) {
    var o = needOwner(token).owner;
    return { username: o.username, fullName: o.fullName, mustChangePassword: o.mustChangePassword === 'true' };
  };
  OWNER['owner.changePassword'] = function (d, token) {
    return inLock(function () {
      var o = needOwner(token).owner;
      if (hashPassword(String(d.currentPassword || ''), o.salt) !== o.passwordHash) fail('Your current password is not correct.');
      if (d.currentPassword === d.newPassword) fail('Choose a new password, not the current one.');
      checkPassword(String(d.newPassword || ''));
      update('_Owners', o, passwordPatch(String(d.newPassword), false));
      return true;
    });
  };
  function needActiveOwner(token) {
    var ctx = needOwner(token);
    if (ctx.owner.mustChangePassword === 'true') fail('Change your password to continue.', 'PASSWORD_CHANGE');
    return ctx;
  }
  OWNER['owner.companies.list'] = function (d, token) {
    needActiveOwner(token);
    return companies().map(function (c) {
      var o = info(c);
      try { var u = crmFor(c).usage(); o.users = u.users; o.subscribers = u.subscribers; if (!o.name) o.name = u.companyName; }
      catch (e) { o.users = null; o.subscribers = null; o.error = 'Could not open this company\'s sheet: ' + (e && e.message ? e.message : e); }
      o.inactiveReason = inactiveReason(c);
      return o;
    }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  };
  function companyFields(d, c) {
    var p = {};
    if (d.name !== undefined) { p.name = str(d.name); if (!p.name) fail('Enter the company name.'); }
    if (d.code !== undefined) {
      p.code = lc(d.code);
      if (!/^[a-z0-9][a-z0-9-]{1,29}$/.test(p.code)) fail('Company codes use 2–30 lowercase letters, numbers or dashes, for example "skyline-fiber".');
      if (RESERVED_CODES.indexOf(p.code) >= 0) fail('That company code is reserved. Choose another.');
      if (companies().some(function (x) { return x.code === p.code && (!c || x.id !== c.id); })) fail('Another company already uses the code "' + p.code + '".');
    }
    if (d.status !== undefined) { if (['Active', 'Suspended'].indexOf(d.status) < 0) fail('Status must be Active or Suspended.'); p.status = d.status; }
    if (d.maxUsers !== undefined) p.maxUsers = String(num(d.maxUsers));
    if (d.maxSubscribers !== undefined) p.maxSubscribers = String(num(d.maxSubscribers));
    if (d.expiresOn !== undefined) { p.expiresOn = str(d.expiresOn).slice(0, 10); if (p.expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(p.expiresOn)) fail('Enter the expiry date as YYYY-MM-DD.'); }
    ['contactName', 'contactPhone', 'contactEmail', 'notes'].forEach(function (k) { if (d[k] !== undefined) p[k] = str(d[k]); });
    if (p.contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.contactEmail)) fail('That contact email does not look right.');
    return p;
  }
  OWNER['owner.companies.create'] = function (d, token) {
    needActiveOwner(token);
    var p = companyFields({ name: d.name, code: d.code, status: 'Active', maxUsers: d.maxUsers, maxSubscribers: d.maxSubscribers,
      expiresOn: d.expiresOn, contactName: d.contactName, contactPhone: d.contactPhone, contactEmail: d.contactEmail, notes: d.notes });
    if (!p.name) fail('Enter the company name.');
    if (!p.code) fail('Enter a company code.');
    checkPassword(String(d.adminPassword || ''));
    var color = /^#[0-9a-fA-F]{6}$/;
    if (d.primaryColor && !color.test(d.primaryColor)) fail('Colours must be hex values such as #0B6E69.');
    if (d.accentColor && !color.test(d.accentColor)) fail('Colours must be hex values such as #E8A317.');
    // 1. A new, empty store with the CRM's tables, settings, roles and an admin.
    var storeId = host.createStore(p.name + ' — CRM');
    var c = { id: newId('CMP'), code: p.code, name: p.name, storeId: storeId, status: 'Active', isDefault: 'false', createdAt: nowIso() };
    Object.keys(p).forEach(function (k) { c[k] = p[k]; });
    var crm = crmFor(c);
    crm.bootstrap(String(d.adminPassword));
    var branding = { companyName: p.name };
    ['tagline', 'logoUrl', 'primaryColor', 'accentColor', 'supportPhone', 'supportEmail'].forEach(function (k) { if (str(d[k])) branding[k] = str(d[k]); });
    var res = crm.handle({ action: 'settings.update', token: OWNER_TOKEN_PREFIX + token, data: { values: branding } });
    if (!res.ok) fail(res.error);
    if (d.sampleData) crm.seedSample();
    // 2. Only then list it, so a failure above never leaves a half-made company behind.
    inLock(function () {
      if (companies().some(function (x) { return x.code === c.code; })) fail('Another company already uses the code "' + c.code + '".');
      insert('_Companies', c);
    });
    var o = info(c);
    o.adminUsername = 'admin';
    return o;
  };
  OWNER['owner.companies.update'] = function (d, token) {
    needActiveOwner(token);
    var c = inLock(function () {
      var row = byId(d.id);
      if (!row) fail('Company not found.', 'NOT_FOUND');
      var p = companyFields(d.data || {}, row);
      if (row.isDefault === 'true' && p.status === 'Suspended') fail('The main company cannot be suspended.');
      return update('_Companies', row, p);
    });
    if (d.data && str(d.data.name)) {
      // Keep the name on the company's own sign-in page in step (outside the registry lock).
      var res = crmFor(c).handle({ action: 'settings.update', token: OWNER_TOKEN_PREFIX + token, data: { values: { companyName: c.name } } });
      if (!res.ok) fail(res.error);
    }
    return info(c);
  };
  OWNER['owner.companies.resetAdmin'] = function (d, token) {
    needActiveOwner(token);
    var c = byId(d.id);
    if (!c) fail('Company not found.', 'NOT_FOUND');
    var crm = crmFor(c), t = OWNER_TOKEN_PREFIX + token;
    var users = crm.handle({ action: 'users.list', token: t, data: {} });
    if (!users.ok) fail(users.error);
    var admins = users.data.filter(function (u) { return u.roleId === 'ROL-ADMIN'; });
    var admin = admins.filter(function (u) { return u.username === 'admin'; })[0] || admins[0];
    if (!admin) fail('This company has no Super Admin user. Open its CRM and create one.');
    [{ action: 'users.resetPassword', data: { id: admin.id, password: String(d.password || '') } },
      { action: 'users.unlock', data: { id: admin.id } },
      admin.status !== 'Active' ? { action: 'users.update', data: { id: admin.id, data: { status: 'Active' } } } : null
    ].forEach(function (step) {
      if (!step) return;
      var r = crm.handle({ action: step.action, token: t, data: step.data });
      if (!r.ok) fail(r.error);
    });
    return { username: admin.username };
  };
  OWNER['owner.companies.refreshCache'] = function (d, token) {
    needActiveOwner(token);
    var c = byId(d.id);
    if (!c) fail('Company not found.', 'NOT_FOUND');
    if (host.clearStoreCache) host.clearStoreCache(c.storeId);
    return true;
  };

  /* ---------- entry point ---------- */
  function handle(req) {
    cache = {};
    req = req || {};
    try {
      var action = String(req.action || '');
      if (action.indexOf('owner.') === 0) {
        var fn = OWNER[action];
        if (!fn) fail('Unknown action: ' + action);
        if (!companies().length) ensureRegistry();
        cache = {};
        return { ok: true, data: fn(req.data || {}, String(req.token || '')) };
      }
      var c = resolveCompany(req.company);
      var tok = String(req.token || '');
      var isOwner = tok.indexOf(OWNER_TOKEN_PREFIX) === 0 && !!ownerSession(tok.slice(OWNER_TOKEN_PREFIX.length));
      var reason = inactiveReason(c);
      if (reason && !isOwner && action !== 'public.branding') fail(reason, 'AUTH');
      var res = crmFor(c).handle(req);
      if (action === 'public.branding' && res.ok) { res.data.companyCode = c.code; if (reason) res.data.notice = reason; }
      return res;
    } catch (e) {
      if (e && e.userFacing) return { ok: false, error: e.message, code: e.code };
      return { ok: false, error: 'Something went wrong on the server: ' + (e && e.message ? e.message : e), code: 'SERVER' };
    } finally {
      cache = {};
    }
  }

  return {
    handle: handle,
    ensureRegistry: ensureRegistry,
    ensureOwner: ensureOwner,
    resetOwnerPassword: resetOwnerPassword,
    /* For scheduled jobs: every company, with a CRM instance for it. */
    eachCompany: function (fn) {
      cache = {};
      if (!companies().length) ensureRegistry();
      cache = {};
      return companies().slice().map(function (c) {
        try { return { code: c.code, result: fn(crmFor(c), info(c), c.storeId) }; }
        catch (e) { return { code: c.code, error: String(e && e.message ? e.message : e) }; }
      });
    },
    isActive: function (code) { cache = {}; var c = byCode(code); return !!c && !inactiveReason(c); }
  };
}
