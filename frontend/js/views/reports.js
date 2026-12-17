import { state, api } from '../api.js';
import { h, clear, money, num, pageHeader, button, toCsv, download, loading, emptyState, today, errorToast } from '../ui.js';

const REPORTS = [
  { id: 'subscribers', label: 'Subscribers', hint: 'Base by status, plan, area and connection type, plus activations by month.' },
  { id: 'tickets', label: 'Complaints and SLA', hint: 'Volume by category, resolution times, SLA compliance and staff performance.' },
  { id: 'collections', label: 'Collections and dues', hint: 'Money received by month, method and staff, and how old unpaid dues are.' },
  { id: 'leads', label: 'Sales pipeline', hint: 'Leads by stage and conversion by source and owner.' },
];
const MONEY_COLS = ['Collected', 'Amount'];

export function reportsView(main) {
  let current = REPORTS[0].id;
  const from = h('input', { type: 'date', 'aria-label': 'From date' });
  const to = h('input', { type: 'date', 'aria-label': 'To date', max: today() });
  const out = h('div', { class: 'report-out' });
  let last = null;
  const picker = h('div', { class: 'report-picker', role: 'tablist' });
  const renderPicker = () => clear(picker, REPORTS.map((r) => h('button', { type: 'button', role: 'tab', class: 'report-tab', 'aria-selected': String(r.id === current), onClick: () => { current = r.id; renderPicker(); run(); } },
    h('strong', null, r.label), h('span', null, r.hint))));
  async function run() {
    clear(out, loading());
    try {
      last = await api('reports.run', { type: current, from: from.value, to: to.value });
      clear(out, last.sections.map((sec) => {
        const moneyIdx = sec.columns.map((c, i) => (MONEY_COLS.includes(c) ? i : -1)).filter((i) => i >= 0);
        const numeric = sec.columns.map((c, i) => sec.rows.length && sec.rows.every((r) => typeof r[i] === 'number'));
        const max = Math.max(1, ...sec.rows.map((r) => (typeof r[1] === 'number' ? r[1] : 0)));
        const showBar = sec.columns.length === 2 && numeric[1];
        return h('section', { class: 'panel' }, h('h2', null, sec.title),
          sec.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'data compact' },
            h('thead', null, h('tr', null, sec.columns.map((c, i) => h('th', { class: numeric[i] ? 'num' : '' }, c)), showBar ? h('th', { class: 'bar-col', 'aria-hidden': 'true' }) : null)),
            h('tbody', null, sec.rows.map((r) => h('tr', null, r.map((v, i) => h('td', { class: numeric[i] ? 'num' : '' }, moneyIdx.includes(i) ? money(v) : typeof v === 'number' ? num(v) : v)),
              showBar ? h('td', { class: 'bar-col', 'aria-hidden': 'true' }, h('span', { class: 'hb-track' }, h('span', { class: 'hb-fill', style: { width: (r[1] / max * 100) + '%' } }))) : null)))))
            : emptyState('No data for this period.'));
      }));
    } catch (e) { clear(out, emptyState('This report could not run.', e.message)); }
  }
  const exportBtn = button('Export CSV', () => {
    if (!last) return;
    const text = last.sections.map((s) => s.title + '\n' + toCsv(s.columns.map((c, i) => ({ label: c, key: i })), s.rows)).join('\n\n');
    download(`report-${current}-${today()}.csv`, text);
  }, 'ghost');
  renderPicker();
  clear(main,
    pageHeader('Reports', 'Pick a report and, optionally, a date range. Leave the dates blank for all time.', [exportBtn, button('Print', () => window.print(), 'ghost')]),
    picker,
    h('div', { class: 'toolbar panel' }, h('label', { class: 'inline' }, 'From', from), h('label', { class: 'inline' }, 'To', to), button('Run report', run, 'primary'),
      button('Clear dates', () => { from.value = ''; to.value = ''; run(); }, 'ghost')),
    out);
  run().catch(errorToast);
}
