import { state, api } from '../api.js';
import { h, clear, date, dateTime, badge, pageHeader, listView, button, kv, formDrawer, openDrawer, confirmDialog, toast, busy, opts, list, today } from '../ui.js';
import { navigate } from '../app.js';

const leadFields = () => [
  { name: 'name', label: 'Name', required: true },
  { name: 'phone', label: 'Mobile number', type: 'tel', required: true },
  { name: 'email', label: 'Email', type: 'email' },
  { name: 'source', label: 'Source', type: 'select', options: list('leadSources') },
  { name: 'address', label: 'Address', type: 'textarea', rows: 2 },
  { name: 'areaId', label: 'Area', type: 'select', options: opts.areas },
  { name: 'interestedPlanId', label: 'Interested in', type: 'select', options: () => opts.plans() },
  { name: 'stage', label: 'Stage', type: 'select', options: state.enums.leadStage.filter((s) => s !== 'Won'), default: 'New' },
  { name: 'followUpDate', label: 'Next follow-up', type: 'date' },
  state.can('leads.viewAll') ? { name: 'assignedTo', label: 'Owner', type: 'select', options: () => opts.users(), placeholder: 'Me' } : null,
  { name: 'lostReason', label: 'Why was it lost?', show: (v) => v.stage === 'Lost' },
  { name: 'notes', label: 'Notes', type: 'textarea', rows: 3 },
].filter(Boolean);

function openLead(l, reload) {
  const converted = !!l.subscriberId;
  const extra = h('div', null,
    kv([['Lead number', l.leadNo], ['Owner', l.assignedToName], ['Created', dateTime(l.createdAt)],
      converted ? ['Subscriber', h('a', { href: '#/subscribers/' + l.subscriberId }, l.subscriberName)] : null]),
    !converted && state.can('leads.edit') && state.can('subscribers.create') && l.stage !== 'Lost'
      ? h('div', { class: 'callout' }, h('p', null, 'Ready to connect? Converting creates a subscriber application in onboarding with these details.'),
        button('Convert to subscriber', async (e, btn) => {
          if (!await confirmDialog({ title: `Convert ${l.name}?`, message: 'A subscriber application is created and the lead moves to Qualified. It becomes Won when the connection is activated.', confirmLabel: 'Convert to subscriber' })) return;
          const s = await busy(btn, () => api('leads.convert', { id: l.id }));
          if (s) { toast(`Application ${s.accountNo} created.`); navigate('onboarding'); }
        }, 'primary'))
      : null);
  if (!state.can('leads.edit')) {
    return openDrawer({ title: l.name, subtitle: `${l.leadNo} — ${l.stage}`, body: [extra, kv([['Phone', l.phone], ['Email', l.email], ['Address', l.address], ['Interested in', l.interestedPlanName], ['Follow up', date(l.followUpDate)], ['Notes', l.notes]])] });
  }
  formDrawer({
    title: l.name, subtitle: `${l.leadNo} — ${l.stage}`, wide: true, extra,
    fields: state.can('leads.edit') ? leadFields() : [], values: l, submitLabel: 'Save changes',
    onSubmit: async (v) => { const r = await api('records.update', { entity: 'leads', id: l.id, data: v }); toast('Lead updated.'); reload(); return r; },
  });
}

export async function leadsView(main, params) {
  const reload = () => { lv.reload(); summary(); };
  const strip = h('div', { class: 'stage-strip' });
  async function summary() {
    const d = await api('dashboard.stats').catch(() => null);
    if (!d || !d.leads) return;
    clear(strip, state.enums.leadStage.map((s) => h('button', { type: 'button', class: 'stage-chip', onClick: () => { lv.state.filters.stage = s; lv.state.page = 1; lv.reload(); const sel = lv.el.querySelector('select'); if (sel) sel.value = s; } },
      h('span', { class: 'chip-count' }, d.leads.byStage[s] || 0), s)));
  }
  const lv = listView({
    entity: 'leads', exportName: 'leads', searchPlaceholder: 'Name, phone, email or address',
    filters: [
      { name: 'stage', label: 'Stage', options: state.enums.leadStage },
      { name: 'source', label: 'Source', options: list('leadSources') },
      { name: 'areaId', label: 'Area', options: opts.areas },
    ],
    toggles: state.can('leads.viewAll') ? [{ name: '_mine', label: 'Mine' }] : [],
    onOpen: (r) => openLead(r, reload),
    columns: [
      { key: 'leadNo', label: 'Lead', sort: true },
      { key: 'name', label: 'Name', sort: true, render: (r) => h('span', null, r.name, h('br'), h('span', { class: 'muted' }, r.phone)) },
      { key: 'interestedPlanName', label: 'Interested in' },
      { key: 'source', label: 'Source' },
      { key: 'stage', label: 'Stage', sort: true, render: (r) => badge(r.stage) },
      { key: 'followUpDate', label: 'Follow up', sort: true, render: (r) => r.followUpDate ? h('span', { class: r.followUpDate <= today() && !['Won', 'Lost'].includes(r.stage) ? 'text-critical' : '' }, date(r.followUpDate)) : '—' },
      { key: 'assignedToName', label: 'Owner' },
    ],
    emptyText: 'No leads yet.',
  });
  clear(main,
    pageHeader('Leads', 'Enquiries from people who are not yet subscribers. Overdue follow-ups are shown in red.',
      state.can('leads.create') ? button('New lead', () => formDrawer({
        title: 'New lead', fields: leadFields(), values: {}, submitLabel: 'Add lead',
        onSubmit: async (v) => { const l = await api('records.create', { entity: 'leads', data: v }); toast(`Lead ${l.leadNo} added.`); reload(); return l; },
      }), 'primary') : null),
    strip, lv.el);
  summary();
  const open = params.get('open');
  if (open) { try { openLead(await api('records.get', { entity: 'leads', id: open }), reload); } catch (e) { toast(e.message, 'critical'); } }
}
