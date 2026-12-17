import { state, api } from '../api.js';
import { h, clear, money, num, date, badge, slaBadge, pageHeader, dataTable, emptyState, button } from '../ui.js';
import { navigate } from '../app.js';

function tile(label, value, sub, href, tone) {
  return h('a', { class: 'stat' + (tone ? ' stat-' + tone : ''), href },
    h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value), sub ? h('span', { class: 'stat-sub' }, sub) : null);
}

/* Horizontal bars, one hue, labelled directly. Doubles as its own table. */
function hbars(title, data, fmt = num, href) {
  const entries = Object.entries(data || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  return h('section', { class: 'panel chart' }, h('h2', null, title),
    entries.length ? h('ul', { class: 'hbars' }, entries.map(([k, v]) => h('li', { title: `${k}: ${fmt(v)}` },
      h('span', { class: 'hb-label' }, href ? h('a', { href: href(k) }, k) : k),
      h('span', { class: 'hb-track' }, h('span', { class: 'hb-fill', style: { width: (v / max * 100) + '%' } })),
      h('span', { class: 'hb-value' }, fmt(v))))) : emptyState('No data yet.'));
}

/* Vertical bars for money over months, with a hover/focus tooltip and a table toggle. */
function columns(title, series) {
  const max = Math.max(1, ...series.map((s) => s.amount));
  const tip = h('div', { class: 'tip', hidden: true, role: 'tooltip' });
  const monthLabel = (m) => new Date(m + '-01T00:00:00').toLocaleDateString(state.settings.locale || 'en-IN', { month: 'short' });
  const bars = h('div', { class: 'cols' }, series.map((s, i) => {
    const bar = h('div', { class: 'col', tabIndex: 0, 'aria-label': `${monthLabel(s.month)}: ${money(s.amount)}` },
      h('span', { class: 'col-fill', style: { height: Math.max(1, s.amount / max * 100) + '%' } }));
    const show = () => { tip.textContent = `${monthLabel(s.month)} ${s.month.slice(0, 4)}: ${money(s.amount)}`; tip.hidden = false; tip.style.left = ((i + 0.5) / series.length * 100) + '%'; };
    bar.addEventListener('mouseenter', show); bar.addEventListener('focus', show);
    bar.addEventListener('mouseleave', () => { tip.hidden = true; }); bar.addEventListener('blur', () => { tip.hidden = true; });
    return h('div', { class: 'col-wrap' }, bar, h('span', { class: 'col-label' }, monthLabel(s.month)));
  }));
  const last = series[series.length - 1];
  const tableEl = h('table', { class: 'data compact', hidden: true }, h('thead', null, h('tr', null, h('th', null, 'Month'), h('th', { class: 'num' }, 'Collected'))),
    h('tbody', null, series.map((s) => h('tr', null, h('td', null, s.month), h('td', { class: 'num' }, money(s.amount))))));
  const toggle = button('Show as table', (e, btn) => { tableEl.hidden = !tableEl.hidden; bars.parentElement.hidden = !tableEl.hidden; btn.textContent = tableEl.hidden ? 'Show as table' : 'Show as chart'; }, 'ghost small');
  return h('section', { class: 'panel chart' },
    h('div', { class: 'panel-head' }, h('h2', null, title), toggle),
    h('p', { class: 'chart-headline' }, money(last ? last.amount : 0), h('span', { class: 'muted' }, ' so far this month')),
    h('div', { class: 'cols-area' }, bars, tip), tableEl);
}

function pipeline(stages) {
  return h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, 'Onboarding pipeline'), h('a', { href: '#/onboarding' }, 'Open board')),
    h('ol', { class: 'pipeline' }, Object.entries(stages).map(([k, v]) => h('li', null, h('span', { class: 'pl-count' }, v), h('span', { class: 'pl-stage' }, k)))));
}

export async function dashboardView(main) {
  const d = await api('dashboard.stats');
  const greet = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 17 ? 'Good afternoon' : 'Good evening';
  const tiles = [];
  if (d.subscribers) {
    tiles.push(tile('Active subscribers', num(d.subscribers.active), `${num(d.subscribers.newThisMonth)} activated this month`, '#/subscribers'));
    tiles.push(tile('In onboarding', num(d.subscribers.inOnboarding), 'Applications not yet live', '#/onboarding'));
    tiles.push(tile('Expiring in 7 days', num(d.subscribers.expiringCount), 'Plans due for renewal', '#/subscribers?expiring=7', d.subscribers.expiringCount ? 'warn' : ''));
  }
  if (d.tickets) tiles.push(tile('Open complaints', num(d.tickets.open), d.tickets.breached ? `${d.tickets.breached} past SLA` : 'All within SLA', '#/tickets', d.tickets.breached ? 'critical' : ''));
  if (d.workorders) tiles.push(tile('Open work orders', num(d.workorders.pending), `${d.workorders.today.length} scheduled today`, '#/workorders'));
  if (d.billing) {
    tiles.push(tile('Collected this month', money(d.billing.collectedThisMonth), `${money(d.billing.collectedToday)} today`, '#/payments'));
    tiles.push(tile('Outstanding dues', money(d.billing.outstanding), `${money(d.billing.overdue)} overdue`, '#/invoices', d.billing.overdue ? 'warn' : ''));
  }
  if (d.leads) tiles.push(tile('Open leads', num(d.leads.open), `${d.leads.followUpsDue.length} follow-ups due`, '#/leads'));

  const sections = [];
  if (d.tickets) {
    sections.push(h('section', { class: 'panel span-2' },
      h('div', { class: 'panel-head' }, h('h2', null, 'Complaints that need attention'), h('a', { href: '#/tickets' }, 'All complaints')),
      dataTable({
        rows: d.tickets.recent,
        onRowClick: (r) => navigate('tickets/' + r.id),
        columns: [
          { key: 'ticketNo', label: 'Ticket' },
          { key: 'subject', label: 'Subject', render: (r) => h('span', null, r.subject, h('br'), h('span', { class: 'muted' }, r.subscriberName)) },
          { key: 'priority', label: 'Priority', render: (r) => badge(r.priority) },
          { key: 'assignedToName', label: 'Assigned to', render: (r) => r.assignedToName || h('span', { class: 'muted' }, 'Unassigned') },
          { key: 'slaDueAt', label: 'SLA', render: slaBadge },
        ],
        empty: emptyState('No open complaints. Well done.'),
      })));
  }
  if (d.billing) sections.push(columns('Collections, last 6 months', d.billing.revenueByMonth));
  if (d.subscribers) sections.push(pipeline(d.subscribers.onboarding));
  if (d.tickets) sections.push(hbars('Open complaints by category', d.tickets.byCategory));
  if (d.subscribers) sections.push(hbars('Active subscribers by area', d.subscribers.byArea));
  if (d.subscribers && d.subscribers.expiringSoon.length) {
    sections.push(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, 'Plans expiring soon'), h('a', { href: '#/subscribers?expiring=7' }, 'See all')),
      dataTable({ rows: d.subscribers.expiringSoon, onRowClick: (r) => navigate('subscribers/' + r.id), columns: [
        { key: 'name', label: 'Subscriber', render: (r) => h('span', null, r.name, h('br'), h('span', { class: 'muted' }, r.accountNo)) },
        { key: 'planName', label: 'Plan' },
        { key: 'expiryDate', label: 'Expires', render: (r) => date(r.expiryDate) },
      ] })));
  }
  if (d.workorders && d.workorders.today.length) {
    sections.push(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, "Today's jobs"), h('a', { href: '#/workorders' }, 'All work orders')),
      dataTable({ rows: d.workorders.today, onRowClick: (r) => navigate('workorders?open=' + r.id), columns: [
        { key: 'woNo', label: 'Job', render: (r) => h('span', null, r.woNo, h('br'), h('span', { class: 'muted' }, r.type)) },
        { key: 'subscriberName', label: 'Subscriber' },
        { key: 'assignedToName', label: 'Technician', render: (r) => r.assignedToName || '—' },
        { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      ] })));
  }
  if (d.leads && d.leads.followUpsDue.length) {
    sections.push(h('section', { class: 'panel' }, h('div', { class: 'panel-head' }, h('h2', null, 'Lead follow-ups due'), h('a', { href: '#/leads' }, 'All leads')),
      dataTable({ rows: d.leads.followUpsDue, onRowClick: (r) => navigate('leads?open=' + r.id), columns: [
        { key: 'name', label: 'Lead', render: (r) => h('span', null, r.name, h('br'), h('span', { class: 'muted' }, r.phone)) },
        { key: 'stage', label: 'Stage', render: (r) => badge(r.stage) },
        { key: 'followUpDate', label: 'Follow up', render: (r) => date(r.followUpDate) },
      ] })));
  }

  clear(main,
    pageHeader(`${greet}, ${state.me.fullName.split(' ')[0]}`, `Here is where ${state.settings.companyName} stands today, ${date(new Date().toISOString())}.`),
    h('div', { class: 'stats' }, tiles),
    h('div', { class: 'dash-grid' }, sections));
}
