// Small UI toolkit: element builder, formatters, drawer, dialogs, forms, tables, list views.
import { state, api } from './api.js';

/* ---------- elements ---------- */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export function clear(el, ...children) { el.replaceChildren(); append(el, children); return el; }

/* ---------- formatting ---------- */
export function money(n) {
  const s = state.settings || {};
  const v = Number(n || 0);
  try {
    return new Intl.NumberFormat(s.locale || 'en-IN', { style: 'currency', currency: s.currencyCode || 'INR', maximumFractionDigits: 2 }).format(v);
  } catch {
    return (s.currencySymbol || '') + v.toFixed(2);
  }
}
export function num(n) { return new Intl.NumberFormat((state.settings || {}).locale || 'en-IN').format(Number(n || 0)); }
export function date(v) {
  if (!v) return '—';
  const d = v.length <= 10 ? new Date(v + 'T00:00:00') : new Date(v);
  if (isNaN(d)) return v;
  return d.toLocaleDateString((state.settings || {}).locale || 'en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}
export function dateTime(v) {
  if (!v) return '—';
  const d = new Date(v);
  if (isNaN(d)) return v;
  return d.toLocaleString((state.settings || {}).locale || 'en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
export function relative(v) {
  if (!v) return '';
  const diff = (new Date(v).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const unit = abs < 3600 ? [Math.round(abs / 60), 'min'] : abs < 86400 ? [Math.round(abs / 3600), 'h'] : [Math.round(abs / 86400), 'd'];
  return diff >= 0 ? `in ${unit[0]} ${unit[1]}` : `${unit[0]} ${unit[1]} ago`;
}
export function today() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
export function list(key) { return String((state.settings || {})[key] || '').split(',').map((s) => s.trim()).filter(Boolean); }

const TONES = {
  Active: 'good', Paid: 'good', Completed: 'good', Resolved: 'good', Closed: 'neutral', Won: 'good', 'In stock': 'good',
  Pending: 'info', Scheduled: 'info', Assigned: 'info', New: 'info', Contacted: 'info', 'Site survey': 'info', Qualified: 'info', Open: 'info',
  'In Progress': 'warn', 'On Hold': 'neutral', Partial: 'warn', Suspended: 'warn', Reopened: 'serious', Unpaid: 'serious', Faulty: 'serious',
  Disconnected: 'critical', Cancelled: 'neutral', Lost: 'neutral', Disabled: 'neutral', Retired: 'neutral', Returned: 'neutral',
  Critical: 'critical', High: 'serious', Medium: 'warn', Low: 'neutral', Inactive: 'neutral',
};
export function badge(text, tone) {
  if (!text) return '—';
  return h('span', { class: `badge tone-${tone || TONES[text] || 'neutral'}` }, text);
}
export function slaBadge(t) {
  const open = ['Open', 'Assigned', 'In Progress', 'On Hold', 'Reopened'].includes(t.status);
  if (!open || !t.slaDueAt) return t.resolvedAt ? (t.resolvedAt <= t.slaDueAt ? badge('Met SLA', 'good') : badge('Missed SLA', 'serious')) : '—';
  const left = new Date(t.slaDueAt) - Date.now();
  if (left < 0) return badge('Overdue ' + relative(t.slaDueAt).replace(' ago', ''), 'critical');
  if (left < 3 * 3600e3) return badge('Due ' + relative(t.slaDueAt), 'warn');
  return h('span', { class: 'muted' }, 'Due ' + relative(t.slaDueAt));
}

/* ---------- feedback ---------- */
export function toast(message, tone = 'good') {
  let host = document.getElementById('toasts');
  if (!host) host = document.body.appendChild(h('div', { id: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const el = h('div', { class: `toast tone-${tone}` }, message);
  host.append(el);
  setTimeout(() => el.classList.add('leaving'), 3800);
  setTimeout(() => el.remove(), 4200);
}
export function errorToast(e) { toast(e && e.message ? e.message : String(e), 'critical'); }

/* Runs an async action while showing a busy state on the button. */
export async function busy(button, fn) {
  if (button) { button.disabled = true; button.classList.add('is-busy'); }
  try { return await fn(); } catch (e) { errorToast(e); return undefined; } finally {
    if (button) { button.disabled = false; button.classList.remove('is-busy'); }
  }
}

export function button(label, onClick, kind = 'secondary', attrs = {}) {
  return h('button', { type: 'button', class: `btn btn-${kind}`, onClick: (e) => onClick(e, e.currentTarget), ...attrs }, label);
}

export function emptyState(title, hint, action) {
  return h('div', { class: 'empty' }, h('p', { class: 'empty-title' }, title), hint ? h('p', { class: 'muted' }, hint) : null, action || null);
}
export function loading() { return h('div', { class: 'loading', 'aria-busy': 'true' }, h('span', { class: 'spinner' }), 'Loading…'); }

/* ---------- drawer & dialogs ---------- */
let drawerEl = null;
export function closeDrawer() {
  if (!drawerEl) return;
  const el = drawerEl; drawerEl = null;
  el.classList.remove('open');
  setTimeout(() => el.remove(), 180);
  document.removeEventListener('keydown', escClose);
}
function escClose(e) { if (e.key === 'Escape') closeDrawer(); }
export function openDrawer({ title, subtitle, body, footer, wide }) {
  document.querySelectorAll('.drawer').forEach((d) => d.remove());
  const panel = h('aside', { class: 'drawer-panel' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', { class: 'drawer-head' },
      h('div', null, h('h2', null, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onClick: closeDrawer }, '✕')),
    h('div', { class: 'drawer-body' }, body),
    footer ? h('footer', { class: 'drawer-foot' }, footer) : null);
  drawerEl = h('div', { class: 'drawer' }, h('div', { class: 'scrim', onClick: closeDrawer }), panel);
  document.body.append(drawerEl);
  requestAnimationFrame(() => drawerEl && drawerEl.classList.add('open'));
  document.addEventListener('keydown', escClose);
  setTimeout(() => { const f = panel.querySelector('input:not([type=hidden]),select,textarea'); if (f) f.focus(); }, 60);
  return { close: closeDrawer, panel };
}

/* Opens a drawer with a form; resolves with values or null. onSubmit may throw to keep it open. */
export function formDrawer({ title, subtitle, fields, values, submitLabel = 'Save', onSubmit, wide, extra }) {
  const f = form(fields, values || {});
  const submit = button(submitLabel, async (e, btn) => {
    if (!f.validate()) return;
    const result = await busy(btn, () => onSubmit(f.values()));
    if (result !== undefined) closeDrawer();
  }, 'primary');
  openDrawer({ title, subtitle, wide, body: [extra || null, f.el], footer: [button('Cancel', closeDrawer, 'ghost'), submit] });
  f.el.addEventListener('submit', (e) => { e.preventDefault(); submit.click(); });
  return f;
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false, fields }) {
  return new Promise((resolve) => {
    const f = fields ? form(fields, {}) : null;
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    const dlg = h('dialog', { class: 'dialog' },
      h('h2', null, title), message ? h('p', null, message) : null, f ? f.el : null,
      h('div', { class: 'dialog-actions' },
        button('Cancel', () => done(null), 'ghost'),
        button(confirmLabel, () => { if (f && !f.validate()) return; done(f ? f.values() : true); }, danger ? 'danger' : 'primary')));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    document.body.append(dlg);
    dlg.showModal();
  });
}

/* ---------- forms ---------- */
// field: { name, label, type, options, required, placeholder, help, full, min, max, step, readonly, show(values) }
export function form(fields, values) {
  const controls = {};
  const el = h('form', { class: 'form-grid', novalidate: true });
  const rows = [];
  for (const f of fields) {
    if (f.type === 'section') { const s = h('h3', { class: 'form-section' }, f.label); el.append(s); rows.push({ f, row: s }); continue; }
    const id = 'f-' + f.name + '-' + Math.random().toString(36).slice(2, 7);
    const v = values[f.name] ?? f.default ?? '';
    let input, control;
    if (f.type === 'subscriber') {
      // Searchable subscriber picker; the hidden input holds the chosen id.
      input = h('input', { type: 'hidden', id: id + '-v', name: f.name, value: v });
      const shown = h('input', { type: 'search', id, placeholder: 'Search by name, phone or account number', value: f.display || '', readOnly: f.readonly, autocomplete: 'off' });
      const res = h('div', { class: 'picker-results', hidden: true });
      let t;
      shown.addEventListener('input', () => {
        input.value = '';
        clearTimeout(t);
        t = setTimeout(async () => {
          const q = shown.value.trim();
          if (q.length < 2) { res.hidden = true; return; }
          try {
            const r = await api('records.list', { entity: 'subscribers', q, pageSize: 8, filters: f.filters || {} });
            clear(res, r.rows.length ? r.rows.map((s) => h('button', { type: 'button', class: 'picker-hit', onClick: () => {
              input.value = s.id; shown.value = `${s.name} (${s.accountNo})`; res.hidden = true;
              input.dispatchEvent(new Event('change', { bubbles: true }));
              if (f.onPick) f.onPick(s);
            } }, h('strong', null, s.name), h('span', { class: 'muted' }, ` ${s.accountNo} — ${s.phone} — ${s.status}`))) : h('p', { class: 'muted pad' }, 'No subscriber matches.'));
            res.hidden = false;
          } catch (e) { errorToast(e); }
        }, 250);
      });
      control = h('div', { class: 'picker' }, shown, input, res);
    } else if (f.type === 'select') {
      const opts = typeof f.options === 'function' ? f.options() : f.options || [];
      input = h('select', { id, name: f.name, required: f.required, disabled: f.readonly },
        f.required && v !== '' ? null : h('option', { value: '' }, f.placeholder || 'Choose…'),
        opts.map((o) => { const ov = typeof o === 'object' ? o.value : o; return h('option', { value: ov, selected: String(ov) === String(v) }, typeof o === 'object' ? o.label : o); }));
      if (f.required && v === '') input.value = '';
    } else if (f.type === 'textarea') {
      input = h('textarea', { id, name: f.name, rows: f.rows || 3, required: f.required, placeholder: f.placeholder || '', readOnly: f.readonly }, String(v));
    } else if (f.type === 'checkbox') {
      input = h('input', { id, name: f.name, type: 'checkbox', checked: v === true || v === 'true' });
    } else if (f.type === 'checks') {
      const set = new Set(Array.isArray(v) ? v : []);
      input = h('div', { class: 'checks', id }, (f.options || []).map((o) => h('label', { class: 'check' },
        h('input', { type: 'checkbox', value: o.value, checked: set.has(o.value) }), o.label)));
    } else {
      input = h('input', { id, name: f.name, type: f.type || 'text', value: v, required: f.required, placeholder: f.placeholder || '',
        min: f.min, max: f.max, step: f.step || (f.type === 'number' ? 'any' : null), readOnly: f.readonly, autocomplete: f.autocomplete || 'off', pattern: f.pattern });
    }
    controls[f.name] = { f, input };
    const err = h('p', { class: 'field-error', id: id + '-err' });
    const row = f.type === 'checkbox'
      ? h('div', { class: 'field field-check' + (f.full ? ' full' : '') }, h('label', { for: id }, input, h('span', null, f.label)), f.help ? h('p', { class: 'help' }, f.help) : null, err)
      : h('div', { class: 'field' + (f.full || f.type === 'textarea' || f.type === 'checks' ? ' full' : '') },
        h('label', { for: id }, f.label, f.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null), control || input, f.help ? h('p', { class: 'help' }, f.help) : null, err);
    el.append(row);
    rows.push({ f, row });
  }
  el.append(h('button', { type: 'submit', hidden: true }));
  const self = {
    el,
    values() {
      const out = {};
      for (const [name, { f, input }] of Object.entries(controls)) {
        if (f.type === 'checkbox') out[name] = input.checked;
        else if (f.type === 'checks') out[name] = [...input.querySelectorAll('input:checked')].map((i) => i.value);
        else if (f.type === 'number') out[name] = input.value === '' ? '' : Number(input.value);
        else out[name] = input.value.trim();
      }
      return out;
    },
    validate() {
      let ok = true, first = null;
      for (const { f, input } of Object.values(controls)) {
        const errEl = input.closest('.field').querySelector('.field-error');
        let msg = '';
        const val = f.type === 'checkbox' || f.type === 'checks' ? true : input.value.trim();
        if (f.required && f.type === 'checkbox' && !input.checked) msg = 'Tick this box to continue.';
        else if (f.required && val === '') msg = f.type === 'subscriber' ? 'Search for the subscriber and pick one from the list.' : f.type === 'select' ? `Choose ${f.label.toLowerCase()}.` : `Enter ${f.label.toLowerCase()}.`;
        else if (val && f.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val)) msg = 'Use an address like name@example.com.';
        else if (val && f.type === 'number' && f.min != null && Number(val) < f.min) msg = `Must be ${f.min} or more.`;
        else if (val && f.validate) msg = f.validate(val, self.values()) || '';
        errEl.textContent = msg;
        input.setAttribute('aria-invalid', msg ? 'true' : 'false');
        if (msg) { input.setAttribute('aria-describedby', errEl.id); ok = false; first = first || (f.type === 'subscriber' ? input.previousElementSibling : input); }
      }
      if (first) first.focus();
      return ok;
    },
    set(name, value) { const c = controls[name]; if (c) c.input.value = value; },
    control(name) { return controls[name] && controls[name].input; },
  };
  // Conditional fields
  const refresh = () => { const vals = self.values(); rows.forEach(({ f, row }) => { if (f.show) row.hidden = !f.show(vals); }); };
  el.addEventListener('change', refresh);
  refresh();
  return self;
}

/* ---------- options from lookups ---------- */
export const opts = {
  plans: (activeOnly = true) => (state.lookups.plans || []).filter((p) => !activeOnly || p.status === 'Active').map((p) => ({ value: p.id, label: `${p.name} — ${money(p.price)} / ${p.validityDays} days` })),
  areas: () => (state.lookups.areas || []).filter((a) => a.status !== 'Inactive').map((a) => ({ value: a.id, label: `${a.name} (${a.type})` })),
  users: (roleFilter) => (state.lookups.users || []).filter((u) => !roleFilter || roleFilter(u)).map((u) => ({ value: u.id, label: `${u.name} — ${u.roleName}` })),
  enumOf: (key) => (state.enums[key] || []),
};

/* ---------- tables ---------- */
// columns: [{ key, label, render(row), sort: true|key, align }]
export function dataTable({ columns, rows, onRowClick, sort, dir, onSort, empty, rowClass }) {
  if (!rows.length) return empty || emptyState('Nothing to show yet.');
  const thead = h('thead', null, h('tr', null, columns.map((c) => {
    const sk = c.sort === true ? c.key : c.sort;
    const active = sk && sort === sk;
    const th = h('th', { class: (c.align === 'right' ? 'num ' : '') + (sk ? 'sortable' : ''), scope: 'col', 'aria-sort': active ? (dir === 'asc' ? 'ascending' : 'descending') : null },
      sk ? h('button', { type: 'button', onClick: () => onSort && onSort(sk, active && dir === 'desc' ? 'asc' : 'desc') }, c.label, h('span', { class: 'sort-ind', 'aria-hidden': 'true' }, active ? (dir === 'asc' ? '▲' : '▼') : '')) : c.label);
    return th;
  })));
  const tbody = h('tbody', null, rows.map((r) => {
    const tr = h('tr', { class: (onRowClick ? 'clickable ' : '') + (rowClass ? rowClass(r) || '' : '') },
      columns.map((c) => h('td', { class: c.align === 'right' ? 'num' : '' }, c.render ? c.render(r) : (r[c.key] ?? '—'))));
    if (onRowClick) {
      tr.tabIndex = 0;
      tr.addEventListener('click', (e) => { if (!e.target.closest('button,a,input,select')) onRowClick(r); });
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') onRowClick(r); });
    }
    return tr;
  }));
  return h('div', { class: 'table-wrap' }, h('table', { class: 'data' }, thead, tbody));
}

export function toCsv(columns, rows) {
  const esc = (v) => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  return [columns.map((c) => esc(c.label)).join(','), ...rows.map((r) => columns.map((c) => esc(c.csv ? c.csv(r) : r[c.key])).join(','))].join('\n');
}
export function download(filename, text, type = 'text/csv') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: filename });
  document.body.append(a); a.click(); a.remove();
}

/* ---------- server-backed list view ---------- */
// filters: [{ name, label, options }] rendered as selects; toggles: [{ name, label }] boolean filters.
export function listView({ entity, columns, filters = [], toggles = [], onOpen, sort = 'createdAt', dir = 'desc', pageSize = 25, presetFilters = {}, exportName, exportPerm, emptyText, emptyAction, searchPlaceholder }) {
  const st = { q: '', filters: { ...presetFilters }, sort, dir, page: 1 };
  const results = h('div', { class: 'list-results' });
  const pager = h('div', { class: 'pager' });
  const search = h('input', { type: 'search', class: 'search', placeholder: searchPlaceholder || 'Search', 'aria-label': 'Search' });
  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { st.q = search.value; st.page = 1; load(); }, 250); });
  const filterEls = filters.map((f) => {
    const sel = h('select', { 'aria-label': f.label, onChange: () => { st.filters[f.name] = sel.value; st.page = 1; load(); } },
      h('option', { value: '' }, f.label + ': all'),
      (typeof f.options === 'function' ? f.options() : f.options).map((o) => typeof o === 'object' ? h('option', { value: o.value, selected: st.filters[f.name] === o.value }, o.label) : h('option', { value: o, selected: st.filters[f.name] === o }, o)));
    return sel;
  });
  const toggleEls = toggles.map((t) => h('label', { class: 'toggle' },
    h('input', { type: 'checkbox', checked: !!st.filters[t.name], onChange: (e) => { st.filters[t.name] = e.target.checked ? (t.value ?? true) : ''; st.page = 1; load(); } }), t.label));
  const exportBtn = exportName && (!exportPerm || state.can(exportPerm)) ? button('Export CSV', async (e, btn) => {
    await busy(btn, async () => {
      const all = await api('records.list', { entity, q: st.q, filters: st.filters, sort: st.sort, dir: st.dir, pageSize: 0 });
      download(`${exportName}-${today()}.csv`, toCsv(columns.filter((c) => c.csv !== false), all.rows));
      toast(`Exported ${all.rows.length} rows.`);
    });
  }, 'ghost') : null;

  let seq = 0;
  async function load() {
    const mine = ++seq;
    results.classList.add('is-loading');
    try {
      // A cached page shows at once; if the server has newer rows, the table redraws in place.
      const res = await api('records.list', { entity, q: st.q, filters: st.filters, sort: st.sort, dir: st.dir, page: st.page, pageSize },
        { onFresh: (fresh) => { if (mine === seq) draw(fresh); } });
      if (mine === seq) draw(res);
    } catch (e) { if (mine === seq) clear(results, emptyState('This list could not load.', e.message)); }
    if (mine === seq) results.classList.remove('is-loading');
  }
  function draw(res) {
    clear(results, dataTable({
      columns, rows: res.rows, onRowClick: onOpen, sort: st.sort, dir: st.dir,
      onSort: (k, d) => { st.sort = k; st.dir = d; load(); },
      empty: emptyState(st.q || Object.values(st.filters).some(Boolean) ? 'No matches. Try a different search or clear the filters.' : (emptyText || 'Nothing here yet.'), null, st.q ? null : emptyAction),
    }));
    const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
    clear(pager,
      h('span', { class: 'muted' }, res.total ? `${(res.page - 1) * res.pageSize + 1}–${Math.min(res.total, res.page * res.pageSize)} of ${num(res.total)}` : ''),
      pages > 1 ? h('div', { class: 'pager-btns' },
        button('Previous', () => { st.page--; load(); }, 'ghost', { disabled: st.page <= 1 }),
        h('span', { class: 'muted' }, `Page ${res.page} of ${pages}`),
        button('Next', () => { st.page++; load(); }, 'ghost', { disabled: st.page >= pages })) : null);
  }
  const el = h('section', { class: 'panel list-view' },
    h('div', { class: 'toolbar' }, search, filterEls, toggleEls, h('span', { class: 'spacer' }), exportBtn),
    results, pager);
  results.append(loading());
  load();
  return { el, reload: load, state: st };
}

/* ---------- misc ---------- */
export function kv(pairs) {
  return h('dl', { class: 'kv' }, pairs.filter(Boolean).map(([k, v]) => [h('dt', null, k), h('dd', null, v === '' || v == null ? '—' : v)]));
}
export function tabs(items, onChange) {
  // items: [{ id, label, count }]
  let current = items[0] && items[0].id;
  const bar = h('div', { class: 'tabs', role: 'tablist' });
  const render = () => clear(bar, items.map((t) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(t.id === current), class: 'tab', onClick: () => { current = t.id; render(); onChange(t.id); } },
    t.label, t.count != null ? h('span', { class: 'tab-count' }, t.count) : null)));
  render();
  return bar;
}
export function pageHeader(title, sub, actions) {
  return h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), sub ? h('p', { class: 'muted' }, sub) : null), h('div', { class: 'page-actions' }, actions || null));
}
export function link(href, text) { return h('a', { href }, text); }
