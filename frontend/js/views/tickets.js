import { state, api } from '../api.js';
import { h, clear, date, dateTime, relative, badge, slaBadge, pageHeader, listView, dataTable, button, kv, form, formDrawer, confirmDialog, toast, busy, opts, list, emptyState } from '../ui.js';
import { navigate } from '../app.js';
import { workOrderForm } from './workorders.js';

export function newTicket(preset = {}, after) {
  const fields = [
    { name: 'subscriberId', label: 'Subscriber', type: 'subscriber', required: true, full: true, readonly: !!preset.subscriberId, display: preset.subscriberLabel },
    { name: 'category', label: 'Category', type: 'select', options: list('ticketCategories'), required: true },
    { name: 'priority', label: 'Priority', type: 'select', options: state.enums.priority, required: true, default: 'Medium',
      help: `Resolution targets: Critical ${state.settings.slaCritical} h, High ${state.settings.slaHigh} h, Medium ${state.settings.slaMedium} h, Low ${state.settings.slaLow} h.` },
    { name: 'channel', label: 'Received via', type: 'select', options: state.enums.channel, default: 'Phone' },
    state.can('tickets.assign') ? { name: 'assignedTo', label: 'Assign to', type: 'select', options: () => opts.users(), placeholder: 'Leave unassigned' } : null,
    { name: 'subject', label: 'Subject', required: true, full: true, placeholder: 'No internet since this morning' },
    { name: 'description', label: 'What the customer reported', type: 'textarea', rows: 4 },
  ].filter(Boolean);
  if (preset.subscriberId && !preset.subscriberLabel) fields[0].display = 'Selected subscriber';
  formDrawer({
    title: 'Log a complaint', fields, values: preset, submitLabel: 'Log complaint',
    onSubmit: async (v) => {
      const t = await api('records.create', { entity: 'tickets', data: v });
      toast(`Complaint ${t.ticketNo} logged.`);
      if (after) after(t); else navigate('tickets/' + t.id);
      return t;
    },
  });
}

export const ticketColumns = [
  { key: 'ticketNo', label: 'Ticket', sort: true },
  { key: 'subject', label: 'Complaint', render: (r) => h('span', null, r.subject, h('br'), h('span', { class: 'muted' }, `${r.subscriberName} — ${r.subscriberAccountNo}`)), csv: (r) => r.subject },
  { key: 'category', label: 'Category' },
  { key: 'priority', label: 'Priority', sort: true, render: (r) => badge(r.priority) },
  { key: 'status', label: 'Status', sort: true, render: (r) => badge(r.status) },
  { key: 'assignedToName', label: 'Assigned to', render: (r) => r.assignedToName || h('span', { class: 'muted' }, 'Unassigned') },
  { key: 'slaDueAt', label: 'SLA', sort: true, render: slaBadge, csv: (r) => r.slaDueAt },
  { key: 'createdAt', label: 'Logged', sort: true, render: (r) => h('span', { title: dateTime(r.createdAt) }, relative(r.createdAt)), csv: (r) => r.createdAt },
];

export async function ticketsView(main, params) {
  const preset = { _open: true };
  if (params.get('mine')) preset._mine = true;
  const lv = listView({
    entity: 'tickets', exportName: 'complaints', sort: 'createdAt', dir: 'desc', presetFilters: preset,
    searchPlaceholder: 'Ticket number or subject',
    filters: [
      { name: 'status', label: 'Status', options: state.enums.ticketStatus },
      { name: 'priority', label: 'Priority', options: state.enums.priority },
      { name: 'category', label: 'Category', options: list('ticketCategories') },
      { name: 'assignedTo', label: 'Assignee', options: () => opts.users() },
    ],
    toggles: [{ name: '_open', label: 'Open only' }, { name: '_mine', label: 'Assigned to me' }, { name: '_breached', label: 'Past SLA' }],
    onOpen: (r) => navigate('tickets/' + r.id),
    columns: ticketColumns,
    emptyText: 'No complaints match.',
  });
  clear(main,
    pageHeader('Complaints', 'Every complaint has a resolution target based on its priority.',
      state.can('tickets.create') ? button('Log complaint', () => newTicket({}), 'primary') : null),
    lv.el);
}

export async function ticketDetailView(main, id) {
  const d = await api('tickets.get', { id });
  const t = d.ticket, s = d.subscriber;
  const reload = () => ticketDetailView(main, id);
  const isOpen = ['Open', 'Assigned', 'In Progress', 'On Hold', 'Reopened'].includes(t.status);
  const canEdit = state.can('tickets.edit');

  const save = async (data, msg, btn) => {
    const ok = await busy(btn, () => api('records.update', { entity: 'tickets', id: t.id, data }));
    if (ok) { toast(msg); reload(); }
  };

  // Conversation
  const note = form([
    { name: 'comment', label: 'Add an update', type: 'textarea', rows: 3, required: true, full: true },
    { name: 'internal', label: 'Internal note (staff only)', type: 'checkbox', default: true },
  ], {});
  const postBtn = button('Add update', async (e, btn) => {
    if (!note.validate()) return;
    const ok = await busy(btn, () => api('tickets.comment', { ticketId: t.id, ...note.values() }));
    if (ok) { toast('Update added.'); reload(); }
  }, 'primary');
  const thread = h('ol', { class: 'thread' }, d.comments.map((c) => h('li', { class: c.system ? 'sys' : c.internal ? 'internal' : 'public' },
    h('div', { class: 'thread-meta' }, h('strong', null, c.system ? 'System' : c.userName || 'Staff'), h('span', { class: 'muted' }, dateTime(c.createdAt)),
      !c.system ? (c.internal ? badge('Internal', 'neutral') : badge('Shared with customer', 'info')) : null),
    h('p', null, c.comment))));

  // Side panel controls
  const controls = [];
  if (canEdit) {
    const statusSel = h('select', { 'aria-label': 'Status' }, state.enums.ticketStatus.map((x) => h('option', { value: x, selected: x === t.status }, x)));
    const prioSel = h('select', { 'aria-label': 'Priority' }, state.enums.priority.map((x) => h('option', { value: x, selected: x === t.priority }, x)));
    const resolution = h('textarea', { rows: 3, placeholder: 'What fixed it? Required to resolve.', 'aria-label': 'Resolution' }, t.resolution || '');
    controls.push(
      h('label', { class: 'stack' }, 'Status', statusSel),
      h('label', { class: 'stack' }, 'Priority', prioSel),
      h('label', { class: 'stack' }, 'Resolution', resolution),
      button('Save changes', (e, btn) => {
        const data = {};
        if (statusSel.value !== t.status) data.status = statusSel.value;
        if (prioSel.value !== t.priority) data.priority = prioSel.value;
        if (resolution.value.trim() !== (t.resolution || '')) data.resolution = resolution.value.trim();
        if (!Object.keys(data).length) return toast('Nothing changed.', 'neutral');
        save(data, 'Complaint updated.', btn);
      }, 'primary'));
    if (isOpen) controls.push(button('Resolve now', (e, btn) => {
      if (!resolution.value.trim()) { resolution.focus(); return toast('Write the resolution first.', 'warn'); }
      save({ status: 'Resolved', resolution: resolution.value.trim() }, 'Complaint resolved.', btn);
    }, 'secondary'));
    else controls.push(button('Reopen', (e, btn) => save({ status: 'Reopened' }, 'Complaint reopened.', btn), 'ghost'));
  }
  if (state.can('tickets.assign')) {
    const sel = h('select', { 'aria-label': 'Assign to' }, h('option', { value: '' }, 'Unassigned'), opts.users().map((o) => h('option', { value: o.value, selected: o.value === t.assignedTo }, o.label)));
    controls.push(h('label', { class: 'stack' }, 'Assigned to', sel), button('Reassign', (e, btn) => {
      if (sel.value === (t.assignedTo || '')) return toast('Pick a different person first.', 'neutral');
      save({ assignedTo: sel.value }, sel.value ? 'Complaint reassigned.' : 'Complaint unassigned.', btn);
    }, 'ghost'));
  }
  if (canEdit && !isOpen) {
    const rating = h('select', { 'aria-label': 'Customer rating' }, h('option', { value: '0' }, 'Not rated'), [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: n === t.rating }, `${n} of 5`)));
    controls.push(h('label', { class: 'stack' }, 'Customer rating', rating), button('Save rating', (e, btn) => save({ rating: Number(rating.value) }, 'Rating saved.', btn), 'ghost'));
  }

  clear(main,
    h('p', { class: 'crumbs' }, h('a', { href: '#/tickets' }, 'Complaints'), ' / ', t.ticketNo),
    pageHeader(t.subject, `${t.ticketNo} — ${t.category} — logged ${dateTime(t.createdAt)} via ${t.channel}`,
      [state.can('workorders.create') ? button('Send a technician', () => workOrderForm({ subscriberId: t.subscriberId, ticketId: t.id, type: 'Repair', notes: t.subject, priority: t.priority, subscriberLabel: s ? `${s.name} (${s.accountNo})` : '' }, reload)) : null,
        state.can('tickets.delete') ? button('Delete', async () => {
          if (!await confirmDialog({ title: 'Delete this complaint?', message: 'Its notes are deleted too. This cannot be undone.', confirmLabel: 'Delete complaint', danger: true })) return;
          await busy(null, async () => { await api('records.delete', { entity: 'tickets', id: t.id }); toast('Complaint deleted.'); navigate('tickets'); });
        }, 'ghost danger-text') : null]),
    h('div', { class: 'summary-strip' },
      h('div', null, h('span', { class: 'muted' }, 'Status'), badge(t.status)),
      h('div', null, h('span', { class: 'muted' }, 'Priority'), badge(t.priority)),
      h('div', null, h('span', { class: 'muted' }, 'Resolution target'), h('strong', null, dateTime(t.slaDueAt)), slaBadge(t)),
      h('div', null, h('span', { class: 'muted' }, 'Assigned to'), h('strong', null, t.assignedToName || 'Unassigned'))),
    h('div', { class: 'detail-grid' },
      h('div', null,
        h('section', { class: 'panel' }, h('h2', null, 'What the customer reported'), h('p', null, t.description || 'No description.'),
          t.resolution ? [h('h3', null, 'Resolution'), h('p', null, t.resolution)] : null),
        h('section', { class: 'panel' }, h('h2', null, 'Updates'), thread, h('div', { class: 'composer' }, note.el, postBtn)),
        d.workorders.length ? h('section', { class: 'panel' }, h('h2', null, 'Work orders'), dataTable({ rows: d.workorders, onRowClick: (r) => navigate('workorders?open=' + r.id), columns: [
          { key: 'woNo', label: 'Job' }, { key: 'assignedToName', label: 'Technician' }, { key: 'scheduledDate', label: 'Scheduled', render: (r) => date(r.scheduledDate) }, { key: 'status', label: 'Status', render: (r) => badge(r.status) },
        ] })) : null),
      h('aside', null,
        controls.length ? h('section', { class: 'panel controls' }, h('h2', null, 'Manage'), controls) : null,
        s ? h('section', { class: 'panel' }, h('h2', null, 'Subscriber'), kv([
          ['Name', h('a', { href: '#/subscribers/' + s.id }, s.name)], ['Account', s.accountNo], ['Phone', h('a', { href: 'tel:' + s.phone }, s.phone)],
          ['Status', badge(s.status)], ['Plan', s.planName], ['Expires', date(s.expiryDate)], ['Area', s.areaName], ['PPPoE', s.pppoeUsername],
        ])) : null,
        d.history.length ? h('section', { class: 'panel' }, h('h2', null, 'Earlier complaints'), h('ul', { class: 'plain' }, d.history.map((x) =>
          h('li', null, h('a', { href: '#/tickets/' + x.id }, `${x.ticketNo} ${x.subject}`), h('br'), h('span', { class: 'muted' }, `${x.status}, ${date(x.createdAt)}`))))) : null)));
}
