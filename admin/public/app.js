'use strict';

const EDITABLE = [
  { key: 'lore-core', label: 'Lore core', fields: [
    { name: 'key', label: 'Key' }, { name: 'content', label: 'Content', area: true },
    { name: 'sort_order', label: 'Sort order', type: 'number' }
  ] },
  { key: 'lore-knowledge', label: 'Lore knowledge', fields: [
    { name: 'category', label: 'Category' }, { name: 'key', label: 'Key' },
    { name: 'content', label: 'Content', area: true },
    { name: 'keywords', label: 'Keywords (comma-separated)', keywords: true },
    { name: 'sort_order', label: 'Sort order', type: 'number' }
  ] },
  { key: 'responses', label: 'Unique responses', fields: [
    { name: 'user_id', label: 'User ID' }, { name: 'trigger', label: 'Trigger (optional)' },
    { name: 'response', label: 'Response', area: true }
  ] },
  { key: 'rules', label: 'Rules', fields: [
    { name: 'name', label: 'Name' }, { name: 'mode', label: 'Mode' },
    { name: 'config_json', label: 'Config JSON', area: true },
    { name: 'enabled', label: 'Enabled', type: 'checkbox' }
  ] },
  { key: 'expressions', label: 'Expressions', fields: [
    { name: 'name', label: 'Name' }, { name: 'trigger_condition', label: 'Trigger condition' },
    { name: 'visual_style', label: 'Visual style / hotkey' },
    { name: 'enabled', label: 'Enabled', type: 'checkbox' }
  ] }
];

const READ_ONLY = [
  { key: 'users', label: 'Users' },
  { key: 'chat', label: 'Chat history', filter: { name: 'user', label: 'User ID' } },
  { key: 'events', label: 'Activity events', filter: { name: 'type', label: 'Event type' } },
  { key: 'memory', label: 'Auto memory' }
];

const ALL = EDITABLE.concat(READ_ONLY);
let current = 'lore-core';
let editingId = null;

function token() { return sessionStorage.getItem('admin_token') || ''; }

async function api(path, options = {}) {
  const headers = Object.assign({ 'X-Admin-Token': token() }, options.headers || {});
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api/' + path, Object.assign({}, options, { headers }));
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error((data.error && data.error.message) || 'Request failed');
  return data;
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (cls) node.className = cls;
  return node;
}

function collection(key) { return ALL.find((c) => c.key === key); }

function isEditable(key) { return EDITABLE.some((c) => c.key === key); }

async function loadStatus() {
  const data = await api('status');
  const box = document.getElementById('status');
  box.textContent = '';
  box.appendChild(el('div', 'Phase: ' + data.phase, 'stat'));
  box.appendChild(el('div', 'Schema: v' + data.schemaVersion, 'stat'));
  box.appendChild(el('div', 'DB: ' + data.dbPath, 'stat'));
  for (const [table, count] of Object.entries(data.counts)) {
    box.appendChild(el('div', table + ': ' + count, 'stat'));
  }
}

function renderTabs() {
  const nav = document.getElementById('tabs');
  nav.textContent = '';
  for (const c of ALL) {
    const btn = el('button', c.label, c.key === current ? 'active' : '');
    btn.type = 'button';
    btn.addEventListener('click', () => { current = c.key; editingId = null; render(); });
    nav.appendChild(btn);
  }
}

function toDisplayValue(field, row) {
  if (field.keywords) {
    try { return JSON.parse(row.keywords_json || '[]').join(', '); } catch { return row.keywords_json || ''; }
  }
  if (field.name === 'enabled') return Number(row.enabled) === 1;
  const val = row[field.name];
  return val === null || val === undefined ? '' : val;
}

function buildPayload(form, fields) {
  const payload = {};
  for (const field of fields) {
    const input = form.elements[field.name];
    if (field.keywords) {
      payload.keywords_json = input.value.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (field.type === 'checkbox') {
      payload[field.name] = input.checked ? 1 : 0;
    } else if (field.type === 'number') {
      payload[field.name] = input.value === '' ? 0 : Number(input.value);
    } else {
      payload[field.name] = input.value.trim();
    }
  }
  return payload;
}

function showForm(row) {
  const meta = collection(current);
  if (!isEditable(current)) return;
  editingId = row ? row.id : null;
  const form = document.getElementById('edit-form');
  document.getElementById('form-title').textContent = (row ? 'Edit ' : 'New ') + meta.label;
  document.getElementById('form-message').textContent = '';
  const box = document.getElementById('form-fields');
  box.textContent = '';

  for (const field of meta.fields) {
    const wrap = el('div', null, 'form-field');
    const label = el('label', field.label);
    const input = document.createElement(field.area ? 'textarea' : 'input');
    input.name = field.name;
    if (field.type === 'checkbox') {
      input.type = 'checkbox';
      input.checked = row ? toDisplayValue(field, row) : true;
      label.appendChild(input);
      wrap.appendChild(label);
    } else {
      if (field.type === 'number') input.type = 'number';
      input.value = row ? toDisplayValue(field, row) : (field.type === 'number' ? '0' : '');
      label.htmlFor = 'field-' + field.name;
      input.id = 'field-' + field.name;
      wrap.appendChild(label);
      wrap.appendChild(input);
    }
    box.appendChild(wrap);
  }
  form.hidden = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    try {
      const payload = buildPayload(form, meta.fields);
      if (editingId === null) await api(current, { method: 'POST', body: JSON.stringify(payload) });
      else await api(current + '/' + editingId, { method: 'PUT', body: JSON.stringify(payload) });
      form.hidden = true;
      await render();
    } catch (err) {
      document.getElementById('form-message').textContent = err.message;
    }
  };
}

async function loadRows() {
  const meta = collection(current);
  const params = new URLSearchParams({ limit: '200' });
  const filter = document.getElementById('filter-input');
  if (meta.filter && filter && filter.value.trim()) params.set(meta.filter.name, filter.value.trim());
  const data = await api(current + '?' + params.toString());
  const wrap = document.getElementById('table-wrap');
  wrap.textContent = '';
  const table = el('table');
  const head = el('tr');
  const columns = data.rows.length ? Object.keys(data.rows[0]) : (meta.fields ? meta.fields.map((f) => f.name) : ['id']);
  for (const col of columns) head.appendChild(el('th', col));
  if (isEditable(current)) head.appendChild(el('th', 'Actions'));
  table.appendChild(head);
  const tbody = el('tbody');
  for (const row of data.rows) {
    const tr = el('tr');
    for (const col of columns) {
      const val = row[col];
      tr.appendChild(el('td', val === null || val === undefined ? '' : typeof val === 'object' ? JSON.stringify(val) : val, 'cell'));
    }
    if (isEditable(current)) {
      const actions = el('td');
      const edit = el('button', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => showForm(row));
      const del = el('button', 'Delete');
      del.type = 'button';
      del.addEventListener('click', async () => {
        if (!confirm('Delete row ' + row.id + '?')) return;
        try { await api(current + '/' + row.id, { method: 'DELETE' }); await render(); }
        catch (err) { alert(err.message); }
      });
      actions.appendChild(edit);
      actions.appendChild(del);
      tr.appendChild(actions);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  wrap.appendChild(el('p', 'Showing ' + data.rows.length + ' of ' + data.total + ' rows (max 200 per page)'));
}

async function render() {
  renderTabs();
  const meta = collection(current);
  document.getElementById('collection-title').textContent = meta.label;
  document.getElementById('new-btn').hidden = !isEditable(current);
  document.getElementById('edit-form').hidden = true;
  const toolbar = document.querySelector('.toolbar');
  let filter = document.getElementById('filter-input');
  if (meta.filter) {
    if (!filter) {
      filter = document.createElement('input');
      filter.id = 'filter-input';
      filter.placeholder = meta.filter.label;
      filter.addEventListener('change', loadRows);
      toolbar.appendChild(filter);
    }
    filter.placeholder = meta.filter.label;
    filter.value = '';
  } else if (filter) {
    filter.remove();
  }
  await loadStatus();
  await loadRows();
}

document.getElementById('connect').addEventListener('click', async () => {
  const value = document.getElementById('token').value.trim();
  sessionStorage.setItem('admin_token', value);
  try {
    await api('status');
    document.getElementById('auth-message').textContent = '';
    document.getElementById('status-panel').hidden = false;
    document.getElementById('main').hidden = false;
    document.getElementById('auth-panel').hidden = true;
    await render();
  } catch (err) {
    document.getElementById('auth-message').textContent = err.message;
  }
});

document.getElementById('new-btn').addEventListener('click', () => showForm(null));
document.getElementById('cancel-btn').addEventListener('click', () => {
  document.getElementById('edit-form').hidden = true;
});
