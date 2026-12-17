import { state, api } from '../api.js';
import { h, clear, money, date, dateTime, badge, pageHeader, button, kv, form, openDrawer, closeDrawer, formDrawer, confirmDialog, toast, busy, opts, list, emptyState, today } from '../ui.js';
import { navigate } from '../app.js';
import { subscriberFields, editSubscriber } from './subscribers.js';

const NEXT = {
  Application: { to: 'KYC', label: 'Send to KYC', hint: 'Check the plan, phone number and address are right.' },
  KYC: { to: 'Feasibility', label: 'Mark KYC verified', hint: 'Record the ID document you checked.' },
  Feasibility: { to: 'Installation', label: 'Book installation', hint: 'Confirm the address can be served. An installation work order is created for the technician.' },
  Installation: { to: 'Activation', label: 'Installation done', hint: 'The installation work order must be completed. Record the network details.' },
  Activation: { to: 'Completed', label: 'Activate connection', hint: 'Starts the plan today and raises the first invoice, including any installation fee.' },
};

function stageFields(s) {
  const stage = s.onboardingStage;
  if (stage === 'KYC') return [
    { name: 'kycType', label: 'ID document', type: 'select', options: list('kycTypes'), required: true },
    { name: 'kycNumber', label: 'ID number', required: true },
    { name: 'kycVerified', label: 'I have checked the original ID document', type: 'checkbox', required: true, full: true },
  ];
  if (stage === 'Feasibility') return [
    { name: 'areaId', label: 'Serving area or POP', type: 'select', options: opts.areas, required: true },
    { name: 'gpsLocation', label: 'GPS location', placeholder: '12.9716, 77.5946' },
    { name: 'technicianId', label: 'Installation technician', type: 'select', options: () => opts.users((u) => u.roleId === 'ROL-TECH' || /tech/i.test(u.roleName)) },
    { name: 'scheduledDate', label: 'Installation date', type: 'date', min: today() },
    { name: 'feasible', label: 'Fibre or signal is available at this address', type: 'checkbox', required: true, full: true },
  ];
  if (stage === 'Installation') return [
    { name: 'pppoeUsername', label: 'PPPoE username', required: true },
    { name: 'onuSerial', label: 'ONT / ONU serial' },
    { name: 'macAddress', label: 'Router MAC address' },
    { name: 'ipAddress', label: 'Static IP (if any)' },
  ];
  if (stage === 'Activation') return [
    { name: 'generateInvoice', label: 'Raise the first invoice now', type: 'checkbox', default: true, full: true },
  ];
  return [];
}

function openCard(s, reload) {
  const step = NEXT[s.onboardingStage];
  const fields = [...stageFields(s), { name: 'note', label: 'Note for the history', type: 'textarea', rows: 2, full: true }];
  const f = form(fields, s);
  const canMove = state.can('onboarding.manage');
  const advance = button(step.label, async (e, btn) => {
    if (!f.validate()) return;
    const v = f.values();
    const { note, ...data } = v;
    const ok = await busy(btn, () => api('onboarding.advance', { id: s.id, data, note }));
    if (ok) {
      toast(step.to === 'Completed' ? `${s.name} is now live.` : `${s.name} moved to ${step.to}.`);
      closeDrawer(); reload();
    }
  }, 'primary');
  const cancel = button('Cancel application', async () => {
    const v = await confirmDialog({ title: 'Cancel this application?', message: 'Open work orders for it are cancelled too.', confirmLabel: 'Cancel application', danger: true,
      fields: [{ name: 'reason', label: 'Reason', type: 'textarea', required: true, full: true }] });
    if (!v) return;
    await busy(null, async () => { await api('onboarding.cancel', { id: s.id, reason: v.reason }); toast('Application cancelled.'); closeDrawer(); reload(); });
  }, 'ghost danger-text');

  const inst = s.installation;
  openDrawer({
    title: s.name, subtitle: `${s.accountNo} — ${s.onboardingStage}`, wide: true,
    body: [
      h('ol', { class: 'stepper' }, state.onboardingStages.slice(0, 5).map((st) => {
        const idx = state.onboardingStages.indexOf(st), cur = state.onboardingStages.indexOf(s.onboardingStage);
        return h('li', { class: idx < cur ? 'done' : idx === cur ? 'current' : '' }, st);
      })),
      kv([['Phone', s.phone], ['Address', s.address], ['Plan', s.planName], ['Area', s.areaName], ['Connection', s.connectionType],
        ['KYC', s.kycVerified ? `${s.kycType} ${s.kycNumber} (verified)` : 'Not verified'],
        inst ? ['Installation', h('span', null, `${inst.woNo} `, badge(inst.status), ` ${inst.assignedToName || 'unassigned'}${inst.scheduledDate ? ', ' + date(inst.scheduledDate) : ''} `, h('a', { href: '#/workorders?open=' + inst.id }, 'Open job'))] : null,
        ['In pipeline', `${s.daysInPipeline} days`]]),
      h('div', { class: 'row-actions' },
        state.can('subscribers.edit') ? button('Edit details', () => editSubscriber(s, reload), 'ghost small') : null,
        button('Open subscriber page', () => navigate('subscribers/' + s.id), 'ghost small')),
      canMove ? h('section', { class: 'next-step' }, h('h3', null, `Next: ${step.to === 'Completed' ? 'go live' : step.to}`), h('p', { class: 'muted' }, step.hint), f.el)
        : h('p', { class: 'muted' }, 'Your role can view onboarding but not move applications.'),
      (s.onboardingLog || []).length ? [h('h3', null, 'History'), h('ol', { class: 'timeline' }, s.onboardingLog.map((l) => h('li', null, h('strong', null, l.stage), h('span', { class: 'muted' }, ` ${dateTime(l.at)} by ${l.by}`), l.note ? h('p', null, l.note) : null)))] : null,
    ],
    footer: canMove ? [cancel, h('span', { class: 'spacer' }), advance] : [button('Close', closeDrawer, 'ghost')],
  });
}

export function newApplication(after) {
  formDrawer({
    title: 'New subscriber application', subtitle: 'Starts onboarding. The connection goes live at the Activation step.', wide: true,
    fields: [...subscriberFields(), { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 }], values: {},
    submitLabel: 'Create application',
    onSubmit: async (v) => {
      const s = await api('records.create', { entity: 'subscribers', data: v });
      toast(`Application ${s.accountNo} created for ${s.name}.`);
      after && after(s);
      return s;
    },
  });
}

export async function onboardingView(main) {
  const reload = () => onboardingView(main);
  const d = await api('onboarding.board');
  const cols = d.stages.map((st) => {
    const rows = d.rows.filter((r) => r.onboardingStage === st);
    return h('section', { class: 'kcol', 'aria-label': st },
      h('header', null, h('h2', null, st), h('span', { class: 'kcount' }, rows.length)),
      rows.length ? rows.map((r) => h('button', { type: 'button', class: 'kcard' + (r.daysInPipeline > 7 ? ' is-stale' : ''), onClick: () => openCard(r, reload) },
        h('strong', null, r.name),
        h('span', { class: 'muted' }, `${r.accountNo} — ${r.planName || 'no plan'}`),
        r.installation ? h('span', null, badge(r.installation.status), ' ', r.installation.assignedToName || 'unassigned') : null,
        h('span', { class: 'kmeta' }, r.areaName || 'Area not set', h('span', null, r.daysInPipeline === 0 ? 'today' : `${r.daysInPipeline} d`))))
        : h('p', { class: 'muted kempty' }, 'None'));
  });
  clear(main,
    pageHeader('Onboarding', 'New connections, from application to activation. Cards older than a week are flagged.',
      state.can('subscribers.create') ? button('New application', () => newApplication(reload), 'primary') : null),
    d.rows.length ? h('div', { class: 'kanban' }, cols) : emptyState('No applications in progress.', 'New subscribers appear here until their connection is activated.'));
}
