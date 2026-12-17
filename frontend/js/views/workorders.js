import { state, api } from '../api.js';
import { h, clear, date, dateTime, badge, pageHeader, listView, button, kv, form, openDrawer, closeDrawer, formDrawer, confirmDialog, toast, busy, opts, today } from '../ui.js';

const techs = () => opts.users((u) => u.roleId === 'ROL-TECH' || /tech/i.test(u.roleName));

export function workOrderForm(preset = {}, after) {
  formDrawer({
    title: 'New work order', subtitle: 'Sends a technician to the subscriber.',
    values: preset, submitLabel: 'Create work order',
    fields: [
      { name: 'subscriberId', label: 'Subscriber', type: 'subscriber', required: true, full: true, readonly: !!preset.subscriberId, display: preset.subscriberLabel || (preset.subscriberId ? 'Selected subscriber' : '') },
      { name: 'type', label: 'Job type', type: 'select', options: state.enums.woType, required: true },
      { name: 'priority', label: 'Priority', type: 'select', options: state.enums.priority, default: 'Medium' },
      { name: 'assignedTo', label: 'Technician', type: 'select', options: techs, placeholder: 'Assign later' },
      { name: 'scheduledDate', label: 'Visit date', type: 'date', min: today() },
      { name: 'address', label: 'Visit address', type: 'textarea', rows: 2, help: 'Leave blank to use the subscriber\'s address.' },
      { name: 'notes', label: 'Instructions for the technician', type: 'textarea', rows: 3 },
    ],
    onSubmit: async (v) => {
      const data = { ...v };
      if (preset.ticketId) data.ticketId = preset.ticketId;
      const w = await api('records.create', { entity: 'workorders', data });
      toast(`Work order ${w.woNo} created.`);
      after && after(w);
      return w;
    },
  });
}

function openJob(w, reload) {
  const canEdit = state.can('workorders.edit');
  const done = ['Completed', 'Cancelled'].includes(w.status);
  const f = form([
    { name: 'status', label: 'Status', type: 'select', options: state.enums.woStatus, required: true },
    state.can('workorders.create') ? { name: 'assignedTo', label: 'Technician', type: 'select', options: techs, placeholder: 'Unassigned' } : null,
    { name: 'scheduledDate', label: 'Visit date', type: 'date' },
    { name: 'completionNotes', label: 'Completion notes', type: 'textarea', rows: 3, help: 'Required to complete the job: what was done, readings, parts used.' },
  ].filter(Boolean), w);
  const save = async (data, msg, btn) => {
    const ok = await busy(btn, () => api('records.update', { entity: 'workorders', id: w.id, data }));
    if (ok) { toast(msg); closeDrawer(); reload(); }
  };
  const quick = [];
  if (canEdit && !done) {
    if (w.status !== 'In Progress') quick.push(button('Start job', (e, btn) => save({ status: 'In Progress' }, 'Job started.', btn), 'secondary'));
    quick.push(button('Complete job', (e, btn) => {
      const v = f.values();
      if (!v.completionNotes) { f.control('completionNotes').focus(); return toast('Write completion notes first.', 'warn'); }
      save({ status: 'Completed', completionNotes: v.completionNotes }, 'Job completed.', btn);
    }, 'primary'));
  }
  openDrawer({
    title: `${w.woNo} ${w.type}`, subtitle: w.subscriberName, wide: true,
    body: [
      kv([['Status', badge(w.status)], ['Priority', badge(w.priority)], ['Subscriber', h('a', { href: '#/subscribers/' + w.subscriberId }, `${w.subscriberName} (${w.subscriberAccountNo})`)],
        ['Address', w.address], ['Technician', w.assignedToName || 'Unassigned'], ['Visit date', date(w.scheduledDate)],
        w.ticketId ? ['Complaint', h('a', { href: '#/tickets/' + w.ticketId }, w.ticketName)] : null,
        ['Instructions', w.notes], ['Completed', w.completedAt ? dateTime(w.completedAt) : ''], ['Completion notes', w.completionNotes],
        ['Created', `${dateTime(w.createdAt)} by ${w.createdByName || 'system'}`]]),
      quick.length ? h('div', { class: 'row-actions' }, quick) : null,
      canEdit ? [h('h3', null, 'Update job'), f.el] : null,
    ],
    footer: [
      state.can('workorders.delete') ? button('Delete', async () => {
        if (!await confirmDialog({ title: 'Delete this work order?', confirmLabel: 'Delete work order', danger: true })) return;
        await busy(null, async () => { await api('records.delete', { entity: 'workorders', id: w.id }); toast('Work order deleted.'); closeDrawer(); reload(); });
      }, 'ghost danger-text') : null,
      h('span', { class: 'spacer' }),
      button('Close', closeDrawer, 'ghost'),
      canEdit ? button('Save changes', (e, btn) => { if (f.validate()) save(f.values(), 'Work order updated.', btn); }, 'secondary') : null,
    ],
  });
}

export async function workordersView(main, params) {
  const reload = () => lv.reload();
  const isTech = !state.can('workorders.viewAll');
  const lv = listView({
    entity: 'workorders', exportName: 'work-orders', sort: 'scheduledDate', dir: 'asc',
    presetFilters: { _notDone: true },
    searchPlaceholder: 'Job number, address or notes',
    filters: [
      { name: 'type', label: 'Type', options: state.enums.woType },
      { name: 'status', label: 'Status', options: state.enums.woStatus },
      isTech ? null : { name: 'assignedTo', label: 'Technician', options: techs },
    ].filter(Boolean),
    toggles: [{ name: '_notDone', label: 'Open jobs only' }, isTech ? null : { name: '_mine', label: 'Assigned to me' }].filter(Boolean),
    onOpen: (r) => openJob(r, reload),
    columns: [
      { key: 'woNo', label: 'Job', sort: true, render: (r) => h('span', null, r.woNo, h('br'), h('span', { class: 'muted' }, r.type)) },
      { key: 'subscriberName', label: 'Subscriber', render: (r) => h('span', null, r.subscriberName, h('br'), h('span', { class: 'muted' }, r.address)) },
      { key: 'assignedToName', label: 'Technician', render: (r) => r.assignedToName || h('span', { class: 'muted' }, 'Unassigned') },
      { key: 'scheduledDate', label: 'Visit date', sort: true, render: (r) => r.scheduledDate ? h('span', { class: r.scheduledDate < today() && !['Completed', 'Cancelled'].includes(r.status) ? 'text-critical' : '' }, date(r.scheduledDate)) : '—' },
      { key: 'priority', label: 'Priority', render: (r) => badge(r.priority) },
      { key: 'status', label: 'Status', sort: true, render: (r) => badge(r.status) },
    ],
    emptyText: isTech ? 'No jobs assigned to you.' : 'No work orders.',
  });
  clear(main,
    pageHeader(isTech ? 'My jobs' : 'Work orders', 'Installations, repairs and other field visits. Overdue visit dates are shown in red.',
      state.can('workorders.create') ? button('New work order', () => workOrderForm({}, reload), 'primary') : null),
    lv.el);
  const open = params.get('open');
  if (open) { try { openJob(await api('records.get', { entity: 'workorders', id: open }), reload); } catch (e) { toast(e.message, 'critical'); } }
}
