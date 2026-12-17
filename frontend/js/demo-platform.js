/* Demo mode: runs the CRM core (crm-core.js) and the multi-company host (crm-tenancy.js) in the
 * browser with localStorage as the database.
 * Used automatically when config.js has no apiUrl. Nothing leaves the browser. */
(function () {
  'use strict';
  var PREFIX = 'ispcrm.demo.';

  // Compact synchronous SHA-256 (the core hashes passwords synchronously).
  function sha256Hex(ascii) {
    function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
    var bytes = unescape(encodeURIComponent(ascii));
    var K = sha256Hex.k || (sha256Hex.k = (function () {
      var k = [], primes = [], n = 2;
      while (k.length < 64) {
        var isP = true;
        for (var i = 0; i < primes.length && primes[i] * primes[i] <= n; i++) if (n % primes[i] === 0) { isP = false; break; }
        if (isP) { primes.push(n); k.push((Math.pow(n, 1 / 3) * 4294967296) | 0); }
        n++;
      }
      return k;
    })());
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var words = [], bitLen = bytes.length * 8;
    for (var j = 0; j < bytes.length; j++) words[j >> 2] |= bytes.charCodeAt(j) << ((3 - j) % 4) * 8;
    words[bytes.length >> 2] |= 0x80 << ((3 - bytes.length) % 4) * 8;
    var total = (((bytes.length + 8) >> 6) + 1) * 16;
    while (words.length < total) words.push(0);
    words[total - 1] = bitLen;
    for (j = 0; j < total; j++) words[j] |= 0;
    for (var b = 0; b < total; b += 16) {
      var w = words.slice(b, b + 16), a = H.slice(0);
      for (var t = 0; t < 64; t++) {
        if (t >= 16) {
          var w15 = w[t - 15], w2 = w[t - 2];
          w[t] = (w[t - 16] + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3)) + w[t - 7] + (rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10))) | 0;
        }
        var t1 = a[7] + (rr(a[4], 6) ^ rr(a[4], 11) ^ rr(a[4], 25)) + ((a[4] & a[5]) ^ (~a[4] & a[6])) + K[t] + w[t];
        var t2 = (rr(a[0], 2) ^ rr(a[0], 13) ^ rr(a[0], 22)) + ((a[0] & a[1]) ^ (a[0] & a[2]) ^ (a[1] & a[2]));
        a = [(t1 + t2) | 0].concat(a);
        a[4] = (a[4] + t1) | 0;
        a.pop();
      }
      for (t = 0; t < 8; t++) H[t] = (H[t] + a[t]) | 0;
    }
    return H.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }

  /* One store per company, like one spreadsheet per company on the real backend.
   * The main store (prefix ispcrm.demo.) also holds the company registry. */
  var stores = {};
  function makeStore(storeId) {
    var prefix = PREFIX + (storeId ? 's.' + storeId + '.' : '');
    var tables = {}, dirty = {};
    function save(name) { try { localStorage.setItem(prefix + name, JSON.stringify(tables[name])); } catch (e) { console.warn('Demo storage is full', e); } }
    function get(name) {
      if (!tables[name]) {
        var raw = localStorage.getItem(prefix + name);
        tables[name] = raw ? JSON.parse(raw) : { headers: [], rows: [] };
      }
      return tables[name];
    }
    return {
      get: get, save: save,
      fresh: function () { tables = {}; dirty = {}; },   // re-read from localStorage (other tabs may have written)
      storage: {
        ensureTable: function (name, headers) {
          var t = get(name);
          headers.forEach(function (h) { if (t.headers.indexOf(h) < 0) t.headers.push(h); });
          save(name);
        },
        readTable: function (name) { var t = get(name); return { headers: t.headers.slice(), rows: t.rows.map(function (r) { return r.slice(); }) }; },
        appendRow: function (name, v) { get(name).rows.push(v.slice()); dirty[name] = 1; },
        writeRow: function (name, i, v) { get(name).rows[i] = v.slice(); dirty[name] = 1; },
        deleteRow: function (name, i) { get(name).rows.splice(i, 1); dirty[name] = 1; }
      },
      sha256Hex: sha256Hex,
      uuid: uuid,
      withLock: function (fn) {
        // Mirror the Sheets backend: a failed request leaves storage unchanged.
        var snapshot = JSON.stringify(tables);
        try {
          var out = fn();
          Object.keys(dirty).forEach(save);
          dirty = {};
          return out;
        } catch (e) {
          tables = JSON.parse(snapshot); dirty = {};
          throw e;
        }
      }
    };
  }
  function store(id) { id = id || ''; return stores[id] || (stores[id] = makeStore(id)); }
  function clearMustChange(st) {
    var u = st.get('Users'), col = u.headers.indexOf('mustChangePassword');
    u.rows.forEach(function (r) { r[col] = 'false'; });
    st.save('Users');
  }

  var host = null;
  function makeHost() {
    return createHost({
      registry: store(''),
      openStore: store,
      createStore: function () { return uuid().slice(0, 8); },
      createCRM: createCRM
    });
  }
  function start() {
    if (!localStorage.getItem(PREFIX + 'ready.v2')) {
      Object.keys(localStorage).filter(function (k) { return k.indexOf(PREFIX) === 0; }).forEach(function (k) { localStorage.removeItem(k); });
      stores = {};
      host = makeHost();
      var main = createCRM(store(''));
      main.bootstrap('Admin1234');
      clearMustChange(store(''));            // demo convenience: no forced first password change
      main.seedSample();
      host.ensureRegistry();
      host.ensureOwner('Owner1234');
      var o = store('').get('_Owners'), mc = o.headers.indexOf('mustChangePassword');
      o.rows.forEach(function (r) { r[mc] = 'false'; });
      store('').save('_Owners');
      // A second company with its own branding, to show multi-company use.
      var t = host.handle({ action: 'owner.login', data: { username: 'owner', password: 'Owner1234' } }).data.token;
      var c = host.handle({ action: 'owner.companies.create', token: t, data: {
        name: 'Skyline Fiber', code: 'skyline', adminPassword: 'Admin1234', tagline: 'Fibre to every home',
        primaryColor: '#1D4ED8', accentColor: '#F59E0B', maxUsers: 10, maxSubscribers: 500 } });
      if (c.ok) {
        var reg = store('').get('_Companies'), h = reg.headers;
        var row = reg.rows.filter(function (r) { return r[h.indexOf('code')] === 'skyline'; })[0];
        if (row) clearMustChange(store(row[h.indexOf('storeId')]));
      }
      host.handle({ action: 'owner.logout', token: t });
      localStorage.setItem(PREFIX + 'ready.v2', '1');
    }
    return host || (host = makeHost());
  }
  function reset() {
    Object.keys(localStorage).filter(function (k) { return k.indexOf(PREFIX) === 0; }).forEach(function (k) { localStorage.removeItem(k); });
    stores = {}; host = null;
    return start();
  }
  /* Each request starts from what is saved, so several open tabs stay in step. */
  function handle(req) {
    Object.keys(stores).forEach(function (k) { stores[k].fresh(); });
    return start().handle(req);
  }
  window.CRMDemo = { start: start, reset: reset, handle: handle, sha256Hex: sha256Hex };
})();
