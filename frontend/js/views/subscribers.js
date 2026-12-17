import { state, api } from '../api.js';
import { h, clear, money, date, dateTime, badge, slaBadge, pageHeader, listView, dataTable, button, kv, tabs, formDrawer, confirmDialog, toast, busy, opts, list, emptyState } from '../ui.js';
import { navigate } from '../app.js';
import { newApplication } from './onboarding.js';
import { newTicket } from './tickets.js';
import { workOrderForm } from './workorders.js';
import { recordPayment, raiseInvoice, invoiceColumns, paymentColumns } from './billing.js';

export const subscriberFields = () => [
  { type: 'section', label: 'Contact' },
  { name: 'name', label: 'Full name', required: true },
  { name: 'phone', label: 'Mobile number', type: 'tel', required: true },
  { name: 'altPhone', label: 'Alternate number', type: 'tel' },
  { name: 'email', label: 'Email', type: 'email' },
  { name: 'address', label: 'Installation address', type: 'textarea', required: true },
  { type: 'section', label: 'Service' },
  { name: 'planId', label: 'Plan', type: 'select', options: () => opts.plans() },
  { name: 'areaId', label: 'Area or POP', type: 'select', options: opts.areas },
  { name: 'connectionType', label: 'Connection type', type: 'select', options: state.enums.connectionType, required: true, default: 'FTTH' },
  { name: 'gpsLocation', label: 'GPS location', placeholder: '12.9716, 77.5946' },
];
const technicalFields = () => [
  { type: 'section', label: 'Network details' },
  { name: 'pppoeUsername', label: 'PPPoE username' },
  { name: 'ipAddress', label: 'Static IP address' },
  { name: 'macAddress', label: 'Router MAC address' },
  { name: 'onuSerial', label: 'ONT / ONU serial' },
  { name: 'expiryDate', label: 'Plan expiry date', type: 'date', help: 'Normally set by billing. Change only to correct a mistake.' },
  { type: 'section', label: 'KYC' },
  { name: 'kycType', label: 'ID document', type: 'select', options: list('kycTypes') },
  { name: 'kycNumber', label: 'ID number' },
  { name: 'notes', label: 'Internal notes', type: 'textarea' },
];

export function editSubscriber(s, after) {
  formDrawer({
    title: 'Edit subscriber', subtitle: `${s.accountNo} — ${s.name}`, wide: true,
    fields: [...subscriberFields().filter((f) => f.name !== 'planId' || s.status === 'Pending'), ...technicalFields()],
    values: s, submitLabel: 'Save changes',
    onSubmit: async (v) => { const r = await api('records.update', { entity: 'subscribers', id: s.id, data: v }); toast('Subscriber updated.'); after && after(r); return r; },
  });
}

export async function subscribersView(main, params) {
  const preset = {};
  if (params.get('expiring')) preset._expiringDays = Number(params.get('expiring'));
  if (params.get('status')) preset.status = params.get('status');
  const lv = listView({
    entity: 'subscribers', exportName: 'subscribers', exportPerm: 'subscribers.export', presetFilters: preset,
    searchPlaceholder: 'Name, phone, account no., PPPoE user, ONT serial',
    filters: [
      { name: 'status', label: 'Status', options: state.enums.subscriberStatus },
      { name: 'planId', label: 'Plan', options: () => opts.plans(false) },
      { name: 'areaId', label: 'Area', options: opts.areas },
      { name: 'connectionType', label: 'Connection', options: state.enums.connectionType },
    ],
    toggles: [{ name: '_expiringDays', label: 'Expiring within 7 days', value: 7 }],
    onOpen: (r) => navigate('subscribers/' + r.id),
    columns: [
      { key: 'accountNo', label: 'Account', sort: true },
      { key: 'name', label: 'Subscriber', sort: true, render: (r) => h('span', null, r.name, h('br'), h('span', { class: 'muted' }, r.phone)) },
      { key: 'planName', label: 'Plan' },
      { key: 'areaName', label: 'Area' },
      { key: 'status', label: 'Status', sort: true, render: (r) => badge(r.status) },
      { key: 'expiryDate', label: 'Expires', sort: true, render: (r) => r.expiryDate ? h('span', { class: r.expiryDate < new Date().toISOString().slice(0, 10) ? 'text-critical' : '' }, date(r.expiryDate)) : '—' },
    ],
  });
  clear(main,
    pageHeader('Subscribers', 'Everyone with a connection or an application in progress.',
      state.can('subscribers.create') ? button('New subscriber', () => newApplication(() => lv.reload()), 'primary') : null),
    lv.el);
}

export async function subscriberDetailView(main, id) {
  const d = await api('subscribers.get360', { id });
  const s = d.subscriber;
  const reload = () => subscriberDetailView(main, id);
  const today = new Date().toISOString().slice(0, 10);

  const actions = [];
  if (state.can('tickets.create') && s.status !== 'Pending') actions.push(button('Log complaint', () => newTicket({ subscriberId: s.id }, reload), 'primary'));
  if (state.can('billing.collect')) actions.push(button('Record payment', () => recordPayment(s, d.invoices || [], reload)));
  if (state.can('billing.invoice') && s.status !== 'Pending' && s.status !== 'Cancelled') actions.push(button('Raise invoice', () => raiseInvoice(s, reload)));
  const more = [];
  if (state.can('subscribers.edit')) {
    more.push(button('Edit details', () => editSubscriber(s, reload), 'ghost'));
    if (['Active', 'Suspended', 'Disconnected'].includes(s.status)) {
      more.push(button('Change service status', () => changeStatus(s, reload), 'ghost'));
      more.push(button('Change plan', () => changePlan(s, reload), 'ghost'));
    }
  }
  if (state.can('workorders.create')) more.push(button('New work order', () => workOrderForm({ subscriberId: s.id }, reload), 'ghost'));
  if (s.status === 'Pending') more.push(button('Open in onboarding', () => navigate('onboarding'), 'ghost'));
  if (state.can('subscribers.delete')) more.push(button('Delete subscriber', async () => {
    if (!await confirmDialog({ title: 'Delete this subscriber?', message: 'This cannot be undone. Subscribers with billing or complaint history cannot be deleted; disconnect them instead.', confirmLabel: 'Delete subscriber', danger: true })) return;
    await busy(null, async () => { await api('records.delete', { entity: 'subscribers', id: s.id }); toast('Subscriber deleted.'); navigate('subscribers'); });
  }, 'ghost danger-text'));
  if (more.length) actions.push(h('details', { class: 'menu' }, h('summary', { class: 'btn btn-secondary' }, 'More actions'), h('div', { class: 'menu-pop' }, more)));

  const expired = s.expiryDate && s.expiryDate < today;
  const summary = h('div', { class: 'summary-strip' },
    h('div', null, h('span', { class: 'muted' }, 'Status'), badge(s.status)),
    h('div', null, h('span', { class: 'muted' }, 'Plan'), h('strong', null, s.planName || '—')),
    h('div', null, h('span', { class: 'muted' }, 'Expires'), h('strong', { class: expired ? 'text-critical' : '' }, s.expiryDate ? date(s.expiryDate) : '—')),
    d.outstanding !== undefined && state.can('billing.view') ? h('div', null, h('span', { class: 'muted' }, 'Outstanding'), h('strong', { class: d.outstanding > 0 ? 'text-critical' : '' }, money(d.outstanding))) : null,
    s.creditBalance > 0 ? h('div', null, h('span', { class: 'muted' }, 'Advance credit'), h('strong', null, money(s.creditBalance))) : null,
    h('div', null, h('span', { class: 'muted' }, 'Area'), h('strong', null, s.areaName || '—')));

  const body = h('div', { class: 'tab-body' });
  const T = [{ id: 'overview', label: 'Overview' }];
  if (d.tickets) T.push({ id: 'tickets', label: 'Complaints', count: d.tickets.length });
  if (d.workorders) T.push({ id: 'workorders', label: 'Work orders', count: d.workorders.length });
  if (d.invoices) T.push({ id: 'billing', label: 'Billing', count: d.invoices.length });
  if (d.equipment) T.push({ id: 'equipment', label: 'Equipment', count: d.equipment.length });
  T.push({ id: 'activity', label: 'Activity' });

  const render = (tab) => {
    if (tab === 'overview') {
      clear(body, h('div', { class: 'two-col' },
        h('section', { class: 'panel' }, h('h2', null, 'Contact'), kv([
          ['Mobile', h('a', { href: 'tel:' + s.phone }, s.phone)], ['Alternate', s.altPhone], ['Email', s.email ? h('a', { href: 'mailto:' + s.email }, s.email) : ''],
          ['Address', s.address], ['GPS', s.gpsLocation],
        ])),
        h('section', { class: 'panel' }, h('h2', null, 'Service'), kv([
          ['Plan', d.plan ? `${d.plan.name} — ${d.plan.speedDown}/${d.plan.speedUp} Mbps, ${money(d.plan.price)} for ${d.plan.validityDays} days` : '—'],
          ['Connection', s.connectionType], ['Activated', date(s.activationDate)], ['PPPoE user', s.pppoeUsername], ['Static IP', s.ipAddress],
          ['Router MAC', s.macAddress], ['ONT serial', s.onuSerial],
        ])),
        h('section', { class: 'panel' }, h('h2', null, 'KYC'), kv([['Document', s.kycType], ['Number', s.kycNumber], ['Verified', s.kycVerified ? 'Yes' : 'No']])),
        h('section', { class: 'panel' }, h('h2', null, 'Onboarding history'),
          (s.onboardingLog || []).length ? h('ol', { class: 'timeline' }, s.onboardingLog.map((l) => h('li', null, h('strong', null, l.stage), h('span', { class: 'muted' }, ` ${dateTime(l.at)} by ${l.by}`), l.note ? h('p', null, l.note) : null)))
            : h('p', { class: 'muted' }, 'No onboarding steps recorded.'),
          s.notes ? [h('h3', null, 'Notes'), h('p', null, s.notes)] : null)));
    } else if (tab === 'tickets') {
      clear(body, h('section', { class: 'panel' }, dataTable({ rows: d.tickets, onRowClick: (r) => navigate('tickets/' + r.id), columns: [
        { key: 'ticketNo', label: 'Ticket' }, { key: 'subject', label: 'Subject' }, { key: 'category', label: 'Category' },
        { key: 'status', label: 'Status', render: (r) => badge(r.status) }, { key: 'sla', label: 'SLA', render: slaBadge }, { key: 'createdAt', label: 'Logged', render: (r) => dateTime(r.createdAt) },
      ], empty: emptyState('No complaints from this subscriber.') })));
    } else if (tab === 'workorders') {
      clear(body, h('section', { class: 'panel' }, dataTable({ rows: d.workorders, onRowClick: (r) => navigate('workorders?open=' + r.id), columns: [
        { key: 'woNo', label: 'Job' }, { key: 'type', label: 'Type' }, { key: 'assignedToName', label: 'Technician' },
        { key: 'scheduledDate', label: 'Scheduled', render: (r) => date(r.scheduledDate) }, { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      ], empty: emptyState('No work orders.') })));
    } else if (tab === 'billing') {
      clear(body,
        h('section', { class: 'panel' }, h('h2', null, 'Invoices'), dataTable({ rows: d.invoices, onRowClick: (r) => navigate('print/invoice/' + r.id), columns: invoiceColumns(false), empty: emptyState('No invoices yet.') })),
        h('section', { class: 'panel' }, h('h2', null, 'Payments'), dataTable({ rows: d.payments, onRowClick: (r) => navigate('print/receipt/' + r.id), columns: paymentColumns(false), empty: emptyState('No payments yet.') })));
    } else if (tab === 'equipment') {
      clear(body, h('section', { class: 'panel' }, dataTable({ rows: d.equipment, columns: [
        { key: 'sku', label: 'SKU' }, { key: 'name', label: 'Item' }, { key: 'serialNo', label: 'Serial' }, { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      ], empty: emptyState('No equipment assigned.', state.can('inventory.manage') ? 'Assign devices from the Inventory screen.' : null) })));
    } else {
      clear(body, h('section', { class: 'panel' }, d.activity.length ? h('ol', { class: 'timeline' }, d.activity.map((a) => h('li', null,
        h('strong', null, a.action), h('span', { class: 'muted' }, ` ${dateTime(a.at)} by ${a.username}`), a.details ? h('p', { class: 'mono-ish' }, a.details) : null)))
        : emptyState('No activity recorded.')));
    }
  };

  clear(main,
    h('p', { class: 'crumbs' }, h('a', { href: '#/subscribers' }, 'Subscribers'), ' / ', s.accountNo),
    pageHeader(s.name, `${s.accountNo} — ${s.phone}`, actions),
    summary,
    tabs(T, render), body);
  render('overview');
}

async function changeStatus(s, after) {
  const choices = ['Active', 'Suspended', 'Disconnected'].filter((x) => x !== s.status);
  const v = await confirmDialog({ title: 'Change service status', message: `${s.name} is currently ${s.status}.`, confirmLabel: 'Change status', fields: [
    { name: 'status', label: 'New status', type: 'select', options: choices, required: true, full: true },
    { name: 'reason', label: 'Reason', type: 'textarea', required: true, full: true },
  ] });
  if (!v) return;
  await busy(null, async () => { await api('subscribers.setStatus', { id: s.id, ...v }); toast(`Status changed to ${v.status}.`); after(); });
}
async function changePlan(s, after) {
  const v = await confirmDialog({ title: 'Change plan', message: 'The new plan applies from the next invoice.', confirmLabel: 'Change plan', fields: [
    { name: 'planId', label: 'New plan', type: 'select', options: opts.plans().filter((p) => p.value !== s.planId), required: true, full: true },
    { name: 'note', label: 'Note', full: true },
  ] });
  if (!v) return;
  await busy(null, async () => { await api('subscribers.changePlan', { id: s.id, ...v }); toast('Plan changed.'); after(); });
}
