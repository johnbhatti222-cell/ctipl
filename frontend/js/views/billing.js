import { state, api } from '../api.js';
import { h, clear, money, date, dateTime, badge, pageHeader, listView, button, formDrawer, confirmDialog, toast, busy, opts, list, today, emptyState } from '../ui.js';
import { navigate, brandMark } from '../app.js';

export const invoiceColumns = (withSubscriber = true) => [
  { key: 'invoiceNo', label: 'Invoice', sort: true },
  withSubscriber ? { key: 'subscriberName', label: 'Subscriber', render: (r) => h('span', null, r.subscriberName, h('br'), h('span', { class: 'muted' }, r.subscriberAccountNo)) } : null,
  { key: 'periodStart', label: 'Period', render: (r) => r.periodStart ? `${date(r.periodStart)} to ${date(r.periodEnd)}` : '—', csv: (r) => `${r.periodStart} to ${r.periodEnd}` },
  { key: 'total', label: 'Total', sort: true, align: 'right', render: (r) => money(r.total) },
  { key: 'balance', label: 'Balance', sort: true, align: 'right', render: (r) => r.balance > 0 ? h('strong', null, money(r.balance)) : money(0) },
  { key: 'dueDate', label: 'Due', sort: true, render: (r) => h('span', { class: r.balance > 0 && r.dueDate < today() ? 'text-critical' : '' }, date(r.dueDate)) },
  { key: 'status', label: 'Status', sort: true, render: (r) => badge(r.status) },
].filter(Boolean);

export const paymentColumns = (withSubscriber = true) => [
  { key: 'receiptNo', label: 'Receipt', sort: true },
  withSubscriber ? { key: 'subscriberName', label: 'Subscriber', render: (r) => h('span', null, r.subscriberName, h('br'), h('span', { class: 'muted' }, r.subscriberAccountNo)) } : null,
  { key: 'paidAt', label: 'Paid on', sort: true, render: (r) => dateTime(r.paidAt) },
  { key: 'method', label: 'Method' },
  { key: 'reference', label: 'Reference' },
  { key: 'amount', label: 'Amount', sort: true, align: 'right', render: (r) => money(r.amount) },
  { key: 'receivedByName', label: 'Received by' },
].filter(Boolean);

export function recordPayment(sub, invoices = [], after) {
  const open = invoices.filter((i) => i.status === 'Unpaid' || i.status === 'Partial');
  const due = open.reduce((a, i) => a + i.balance, 0);
  formDrawer({
    title: 'Record payment', subtitle: sub ? `${sub.name} (${sub.accountNo})${due ? ' owes ' + money(due) : ''}` : 'Money received from a subscriber',
    values: { subscriberId: sub ? sub.id : '', amount: due || '', method: list('paymentMethods')[0], paidAt: today() },
    submitLabel: 'Record payment',
    fields: [
      { name: 'subscriberId', label: 'Subscriber', type: 'subscriber', required: true, full: true, readonly: !!sub, display: sub ? `${sub.name} (${sub.accountNo})` : '' },
      { name: 'amount', label: 'Amount received', type: 'number', min: 0.01, step: 0.01, required: true },
      { name: 'method', label: 'Method', type: 'select', options: list('paymentMethods'), required: true },
      { name: 'reference', label: 'Reference', placeholder: 'UPI or cheque number' },
      { name: 'paidAt', label: 'Date received', type: 'date', max: today() },
      open.length ? { name: 'invoiceId', label: 'Apply to invoice first', type: 'select', placeholder: 'Oldest unpaid first',
        options: open.map((i) => ({ value: i.id, label: `${i.invoiceNo} — balance ${money(i.balance)}` })) } : null,
      { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
    ].filter(Boolean),
    extra: h('p', { class: 'muted' }, 'The payment settles the oldest unpaid invoices first. Anything extra is kept as advance credit and used on the next invoice. A fully paid renewal extends the plan and reactivates a suspended connection.'),
    onSubmit: async (v) => {
      const data = { ...v, paidAt: v.paidAt ? new Date(v.paidAt + 'T' + new Date().toTimeString().slice(0, 8)).toISOString() : '' };
      const p = await api('billing.recordPayment', data);
      toast(`Payment recorded. Receipt ${p.receiptNo}.`);
      after && after(p);
      return p;
    },
  });
}

export function raiseInvoice(sub, after) {
  formDrawer({
    title: 'Raise invoice', subtitle: sub ? `${sub.name} (${sub.accountNo})` : 'Bill a subscriber',
    values: sub ? { subscriberId: sub.id, planId: sub.planId } : {},
    submitLabel: 'Raise invoice',
    extra: h('p', { class: 'muted' }, 'Leave the dates and amount blank to bill the next renewal period at the plan price. Tax is added at the plan\'s rate.'),
    fields: [
      { name: 'subscriberId', label: 'Subscriber', type: 'subscriber', required: true, full: true, readonly: !!sub, display: sub ? `${sub.name} (${sub.accountNo})` : '', filters: { status: ['Active', 'Suspended', 'Disconnected'] } },
      { name: 'planId', label: 'Plan', type: 'select', options: () => opts.plans(false), placeholder: 'Subscriber\'s current plan' },
      { name: 'periodStart', label: 'Period start', type: 'date' },
      { name: 'periodEnd', label: 'Period end', type: 'date' },
      { name: 'amount', label: 'Amount before tax', type: 'number', min: 0, placeholder: 'Plan price' },
      { name: 'discount', label: 'Discount', type: 'number', min: 0 },
      { name: 'installationFee', label: 'One-time charges', type: 'number', min: 0 },
      { name: 'dueDate', label: 'Due date', type: 'date' },
      { name: 'description', label: 'Description', full: true, placeholder: 'Defaults to the plan name and period' },
      { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
    ],
    onSubmit: async (v) => {
      const inv = await api('billing.createInvoice', v);
      toast(`Invoice ${inv.invoiceNo} raised for ${money(inv.total)}.`);
      after ? after(inv) : navigate('print/invoice/' + inv.id);
      return inv;
    },
  });
}

export async function invoicesView(main) {
  const reload = () => lv.reload();
  const lv = listView({
    entity: 'invoices', exportName: 'invoices', searchPlaceholder: 'Invoice number or description',
    filters: [{ name: 'status', label: 'Status', options: state.enums.invoiceStatus }],
    onOpen: (r) => navigate('print/invoice/' + r.id),
    columns: invoiceColumns(true),
    emptyText: 'No invoices yet.',
  });
  const actions = [];
  if (state.can('billing.invoice')) {
    actions.push(button('Bill upcoming renewals', async (e, btn) => {
      const v = await confirmDialog({ title: 'Bill upcoming renewals', message: 'Raises a renewal invoice for every active or suspended subscriber whose plan expires within the number of days below and who has not been billed yet.', confirmLabel: 'Raise invoices',
        fields: [{ name: 'days', label: 'Plans expiring within (days)', type: 'number', min: 0, required: true, full: true }] });
      if (!v) return;
      const r = await busy(btn, () => api('billing.generateRenewals', { days: v.days }));
      if (r) { toast(r.created ? `${r.created} renewal invoices raised.` : 'Everyone due is already billed.'); reload(); }
    }));
    actions.push(button('Suspend expired plans', async (e, btn) => {
      if (!await confirmDialog({ title: 'Suspend expired plans now?', message: `Suspends active subscribers whose plan expired more than ${state.settings.autoSuspendGraceDays} days ago. This also runs automatically every night once scheduled in Apps Script.`, confirmLabel: 'Suspend expired plans' })) return;
      const r = await busy(btn, () => api('billing.runMaintenance'));
      if (r) toast(r.suspended ? `${r.suspended} subscribers suspended.` : 'No plans are past the grace period.');
    }, 'ghost'));
    actions.push(button('Raise invoice', () => raiseInvoice(null, () => reload()), 'primary'));
  }
  clear(main, pageHeader('Invoices', 'Click an invoice to view, print or cancel it.', actions), lv.el);
}

export async function paymentsView(main) {
  const lv = listView({
    entity: 'payments', exportName: 'payments', sort: 'paidAt', searchPlaceholder: 'Receipt, reference or method',
    filters: [{ name: 'method', label: 'Method', options: list('paymentMethods') }, { name: 'receivedBy', label: 'Received by', options: () => opts.users() }],
    onOpen: (r) => navigate('print/receipt/' + r.id),
    columns: paymentColumns(true),
    emptyText: 'No payments recorded yet.',
  });
  clear(main, pageHeader('Payments', 'Money received. Click a payment to print its receipt.',
    state.can('billing.collect') ? button('Record payment', () => recordPayment(null, [], () => lv.reload()), 'primary') : null), lv.el);
}

/* Printable, branded invoice or receipt. */
export async function printView(main, kind, id) {
  const d = await api('billing.document', { kind, id });
  const s = d.settings, doc = d.doc, sub = d.subscriber || {};
  const isInv = kind !== 'receipt';
  const company = h('div', { class: 'doc-company' }, brandMark(s, 'lg'),
    h('p', null, [s.address, s.phone, s.email, s.website].filter(Boolean).join('\n')),
    s.taxId ? h('p', null, `${s.taxLabel || 'Tax ID'}: ${s.taxId}`) : null);
  const meta = isInv
    ? [['Invoice number', doc.invoiceNo], ['Invoice date', date(doc.createdAt)], ['Due date', date(doc.dueDate)], ['Status', doc.status]]
    : [['Receipt number', doc.receiptNo], ['Date', dateTime(doc.paidAt)], ['Method', doc.method], ['Reference', doc.reference || '—']];
  const lines = isInv ? h('table', { class: 'doc-lines' },
    h('thead', null, h('tr', null, h('th', null, 'Description'), h('th', { class: 'num' }, 'Amount'))),
    h('tbody', null,
      h('tr', null, h('td', null, doc.description, doc.periodStart ? h('div', { class: 'muted' }, `Service period ${date(doc.periodStart)} to ${date(doc.periodEnd)}`) : null), h('td', { class: 'num' }, money(doc.amount))),
      doc.installationFee ? h('tr', null, h('td', null, 'Installation and one-time charges'), h('td', { class: 'num' }, money(doc.installationFee))) : null,
      doc.discount ? h('tr', null, h('td', null, 'Discount'), h('td', { class: 'num' }, '−' + money(doc.discount))) : null),
    h('tfoot', null,
      h('tr', null, h('td', null, `Tax (${doc.taxPercent}%)`), h('td', { class: 'num' }, money(doc.tax))),
      h('tr', { class: 'doc-total' }, h('td', null, 'Total'), h('td', { class: 'num' }, money(doc.total))),
      h('tr', null, h('td', null, 'Paid'), h('td', { class: 'num' }, money(doc.paid))),
      h('tr', { class: 'doc-total' }, h('td', null, 'Balance due'), h('td', { class: 'num' }, money(doc.balance)))))
    : h('table', { class: 'doc-lines' },
      h('thead', null, h('tr', null, h('th', null, 'Applied to'), h('th', { class: 'num' }, 'Amount'))),
      h('tbody', null, (doc.allocations || []).map((a) => h('tr', null, h('td', null, `Invoice ${a.invoiceNo}`), h('td', { class: 'num' }, money(a.amount)))),
        (doc.allocations || []).reduce((x, a) => x - a.amount, doc.amount) > 0.001 ? h('tr', null, h('td', null, 'Advance credit'), h('td', { class: 'num' }, money((doc.allocations || []).reduce((x, a) => x - a.amount, doc.amount)))) : null),
      h('tfoot', null, h('tr', { class: 'doc-total' }, h('td', null, 'Total received'), h('td', { class: 'num' }, money(doc.amount)))));

  const actions = [button('Print or save as PDF', () => window.print(), 'primary'), button('Back', () => history.back(), 'ghost')];
  if (isInv && state.can('billing.collect') && doc.balance > 0 && doc.status !== 'Cancelled') {
    actions.splice(1, 0, button('Record payment', async () => {
      const r = await api('subscribers.get360', { id: doc.subscriberId });
      recordPayment(r.subscriber, r.invoices, () => printView(main, kind, id));
    }));
  }
  if (isInv && state.can('billing.void') && doc.paid === 0 && doc.status !== 'Cancelled') {
    actions.push(button('Cancel invoice', async () => {
      const v = await confirmDialog({ title: `Cancel ${doc.invoiceNo}?`, message: 'The invoice stays on record marked Cancelled.', confirmLabel: 'Cancel invoice', danger: true,
        fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, full: true }] });
      if (!v) return;
      await busy(null, async () => { await api('billing.voidInvoice', { id: doc.id, reason: v.reason }); toast('Invoice cancelled.'); printView(main, kind, id); });
    }, 'ghost danger-text'));
  }

  clear(main,
    h('div', { class: 'no-print page-actions doc-actions' }, actions),
    h('article', { class: 'doc' + (doc.status === 'Cancelled' ? ' is-void' : '') },
      h('header', { class: 'doc-head' }, company, h('div', { class: 'doc-title' }, h('h1', null, isInv ? 'Tax invoice' : 'Payment receipt'), h('dl', { class: 'kv' }, meta.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])))),
      h('section', { class: 'doc-to' }, h('h2', null, isInv ? 'Billed to' : 'Received from'),
        h('p', null, h('strong', null, sub.name || doc.subscriberName), h('br'), `Account ${sub.accountNo || doc.subscriberAccountNo}`, h('br'), sub.address || '', h('br'), sub.phone || '')),
      lines,
      doc.notes ? h('p', { class: 'doc-notes' }, doc.notes) : null,
      h('footer', { class: 'doc-foot' }, s.invoiceFooter || '')));
}
