// Plans, network areas/POPs and inventory: straightforward records edited in a drawer.
import { state, api } from '../api.js';
import { h, clear, money, num, badge, pageHeader, listView, button, formDrawer, confirmDialog, toast, busy, opts } from '../ui.js';
import { refreshLookups } from '../app.js';

function crudPage(main, { title, sub, entity, noun, perm, fields, columns, filters, toggles, sort, dir, searchPlaceholder, refresh }) {
  const canManage = state.can(perm);
  const after = async () => { lv.reload(); if (refresh) await refreshLookups(); };
  const open = (row) => {
    if (!canManage) return;
    formDrawer({
      title: row ? `Edit ${noun}` : `New ${noun}`, subtitle: row ? row.name : null, fields: fields(row), values: row || {}, submitLabel: row ? 'Save changes' : `Add ${noun}`,
      extra: row ? h('div', { class: 'row-actions end' }, button(`Delete ${noun}`, async () => {
        if (!await confirmDialog({ title: `Delete ${row.name}?`, message: 'This cannot be undone.', confirmLabel: `Delete ${noun}`, danger: true })) return;
        await busy(null, async () => { await api('records.delete', { entity, id: row.id }); toast(`${row.name} deleted.`); (await import('../ui.js')).closeDrawer(); after(); });
      }, 'ghost danger-text small')) : null,
      onSubmit: async (v) => {
        const r = row ? await api('records.update', { entity, id: row.id, data: v }) : await api('records.create', { entity, data: v });
        toast(row ? `${r.name} updated.` : `${r.name} added.`);
        after();
        return r;
      },
    });
  };
  const lv = listView({ entity, columns, filters, toggles, sort, dir, onOpen: canManage ? open : null, exportName: entity, searchPlaceholder });
  clear(main, pageHeader(title, sub, canManage ? button(`Add ${noun}`, () => open(null), 'primary') : null), lv.el);
}

export function plansView(main) {
  crudPage(main, {
    title: 'Plans', sub: 'Internet packages you sell. Inactive plans stay on existing subscribers but cannot be chosen for new ones.',
    entity: 'plans', noun: 'plan', perm: 'plans.manage', sort: 'price', dir: 'asc', refresh: true, searchPlaceholder: 'Plan name or code',
    filters: [{ name: 'status', label: 'Status', options: ['Active', 'Inactive'] }, { name: 'connectionType', label: 'Connection', options: state.enums.connectionType }],
    columns: [
      { key: 'name', label: 'Plan', sort: true, render: (r) => h('span', null, r.name, h('br'), h('span', { class: 'muted' }, r.code)) },
      { key: 'connectionType', label: 'Connection' },
      { key: 'speedDown', label: 'Speed (Mbps)', sort: true, align: 'right', render: (r) => `${r.speedDown} / ${r.speedUp}` },
      { key: 'dataLimitGb', label: 'Data', align: 'right', render: (r) => r.dataLimitGb ? `${num(r.dataLimitGb)} GB` : 'Unlimited' },
      { key: 'validityDays', label: 'Validity', align: 'right', render: (r) => `${r.validityDays} days` },
      { key: 'price', label: 'Price', sort: true, align: 'right', render: (r) => money(r.price) },
      { key: 'installationFee', label: 'Installation', align: 'right', render: (r) => money(r.installationFee) },
      { key: 'status', label: 'Status', render: (r) => badge(r.status) },
    ],
    fields: () => [
      { name: 'name', label: 'Plan name', required: true }, { name: 'code', label: 'Code', placeholder: 'HOME-100' },
      { name: 'connectionType', label: 'Connection type', type: 'select', options: state.enums.connectionType, default: 'FTTH' },
      { name: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'], default: 'Active' },
      { name: 'speedDown', label: 'Download speed (Mbps)', type: 'number', min: 0 }, { name: 'speedUp', label: 'Upload speed (Mbps)', type: 'number', min: 0 },
      { name: 'dataLimitGb', label: 'Data limit (GB)', type: 'number', min: 0, help: '0 means unlimited.' },
      { name: 'validityDays', label: 'Validity (days)', type: 'number', min: 1, required: true, default: 30 },
      { name: 'price', label: 'Price before tax', type: 'number', min: 0, required: true },
      { name: 'taxPercent', label: 'Tax %', type: 'number', min: 0, default: state.settings.defaultTaxPercent },
      { name: 'installationFee', label: 'Installation fee', type: 'number', min: 0 },
      { name: 'description', label: 'Description', type: 'textarea', rows: 2 },
    ],
  });
}

export function networkView(main) {
  crudPage(main, {
    title: 'Areas and POPs', sub: 'Service areas and network nodes. Subscribers are linked to the area that serves them.',
    entity: 'areas', noun: 'area', perm: 'network.manage', sort: 'name', dir: 'asc', refresh: true, searchPlaceholder: 'Name, code or address',
    filters: [{ name: 'type', label: 'Type', options: state.enums.areaType }, { name: 'status', label: 'Status', options: ['Active', 'Inactive'] }],
    columns: [
      { key: 'name', label: 'Name', sort: true, render: (r) => h('span', null, r.name, h('br'), h('span', { class: 'muted' }, r.code)) },
      { key: 'type', label: 'Type', sort: true }, { key: 'parentName', label: 'Part of' },
      { key: 'capacity', label: 'Port capacity', align: 'right', render: (r) => r.capacity ? num(r.capacity) : '—' },
      { key: 'address', label: 'Address' }, { key: 'status', label: 'Status', render: (r) => badge(r.status) },
    ],
    fields: () => [
      { name: 'name', label: 'Name', required: true }, { name: 'code', label: 'Code' },
      { name: 'type', label: 'Type', type: 'select', options: state.enums.areaType, required: true, default: 'Area' },
      { name: 'parentId', label: 'Part of', type: 'select', options: opts.areas, placeholder: 'Top level' },
      { name: 'capacity', label: 'Port capacity', type: 'number', min: 0 },
      { name: 'status', label: 'Status', type: 'select', options: ['Active', 'Inactive'], default: 'Active' },
      { name: 'address', label: 'Address', type: 'textarea', rows: 2 }, { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
    ],
  });
}

export function inventoryView(main) {
  crudPage(main, {
    title: 'Inventory', sub: 'Devices and materials, and which subscriber has each device.',
    entity: 'inventory', noun: 'item', perm: 'inventory.manage', sort: 'sku', dir: 'asc', searchPlaceholder: 'SKU, name, serial number or location',
    filters: [{ name: 'category', label: 'Category', options: state.enums.inventoryCategory }, { name: 'status', label: 'Status', options: state.enums.inventoryStatus }],
    columns: [
      { key: 'sku', label: 'SKU', sort: true }, { key: 'name', label: 'Item', sort: true, render: (r) => h('span', null, r.name, h('br'), h('span', { class: 'muted' }, r.serialNo || r.category)) },
      { key: 'quantity', label: 'Quantity', align: 'right', render: (r) => `${num(r.quantity)} ${r.unit}` },
      { key: 'status', label: 'Status', sort: true, render: (r) => badge(r.status) },
      { key: 'subscriberName', label: 'With subscriber', render: (r) => r.subscriberId ? h('a', { href: '#/subscribers/' + r.subscriberId }, r.subscriberName) : '—' },
      { key: 'location', label: 'Location' }, { key: 'cost', label: 'Unit cost', align: 'right', render: (r) => money(r.cost) },
    ],
    fields: (row) => [
      { name: 'name', label: 'Item name', required: true }, { name: 'sku', label: 'SKU' },
      { name: 'category', label: 'Category', type: 'select', options: state.enums.inventoryCategory, required: true },
      { name: 'serialNo', label: 'Serial number' },
      { name: 'quantity', label: 'Quantity', type: 'number', min: 0, default: 1 }, { name: 'unit', label: 'Unit', default: 'pcs' },
      { name: 'status', label: 'Status', type: 'select', options: state.enums.inventoryStatus, default: 'In stock' },
      { name: 'location', label: 'Location', placeholder: 'Main store' },
      { name: 'subscriberId', label: 'Assigned to subscriber', type: 'subscriber', full: true, display: row && row.subscriberId ? `${row.subscriberName} (${row.subscriberAccountNo})` : '', help: 'Pick a subscriber to issue this device. Status changes to Assigned.' },
      { name: 'cost', label: 'Unit cost', type: 'number', min: 0 }, { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
    ],
  });
}
