/* global document, window, fetch, sessionStorage */

const TOKEN_STORAGE_KEY = 'nyx_admin_token';

/** @type {{ token: string, activeView: string, renderVersion: number }} */
const state = {
  token: readStoredToken(),
  activeView: 'health',
  renderVersion: 0,
};

/**
 * @returns {string}
 */
function readStoredToken() {
  try {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * @param {string} value
 */
function storeToken(value) {
  try {
    if (value) sessionStorage.setItem(TOKEN_STORAGE_KEY, value);
    else sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // sessionStorage may be unavailable in hardened browser profiles.
  }
}

/**
 * Create a DOM element using safe DOM APIs.
 *
 * @param {string} tag
 * @param {Record<string, any>} [options]
 * @param {Array<Node | string>} [children]
 * @returns {HTMLElement}
 */
function el(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null) continue;
    if (key === 'text') {
      node.textContent = String(value);
    } else if (key === 'className') {
      node.className = String(value);
    } else if (key === 'value') {
      node.value = String(value);
    } else if (key === 'checked') {
      node.checked = Boolean(value);
    } else if (key === 'disabled') {
      node.disabled = Boolean(value);
    } else if (key === 'hidden') {
      node.hidden = Boolean(value);
    } else if (key === 'type') {
      node.setAttribute('type', String(value));
    } else if (key === 'placeholder') {
      node.setAttribute('placeholder', String(value));
    } else if (key === 'title') {
      node.setAttribute('title', String(value));
    } else if (key === 'ariaLabel') {
      node.setAttribute('aria-label', String(value));
    } else if (key === 'htmlFor') {
      node.setAttribute('for', String(value));
    } else if (key === 'min' || key === 'max' || key === 'step' || key === 'rows' || key === 'id') {
      node.setAttribute(key, String(value));
    } else if (key === 'on' && value && typeof value === 'object') {
      for (const [eventName, handler] of Object.entries(value)) {
        node.addEventListener(eventName, handler);
      }
    }
  }
  for (const child of children) {
    if (child === undefined || child === null) continue;
    node.append(child);
  }
  return node;
}

/**
 * @param {HTMLElement} container
 * @param {'info' | 'success' | 'error' | 'warning'} type
 * @param {string} text
 */
function setMessage(container, type, text) {
  container.className = `message ${type}`;
  container.hidden = false;
  container.replaceChildren(document.createTextNode(text));
}

/**
 * @param {HTMLElement} container
 */
function clearMessage(container) {
  container.hidden = true;
  container.className = 'message hidden';
  container.replaceChildren();
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatValue(value) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Ya' : 'Tidak';
  if (Array.isArray(value)) return value.join(', ') || '—';
  if (typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  return text.length > 0 ? text : '—';
}

/**
 * Call the admin API with X-Admin-Token and surface server errors clearly.
 *
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [options]
 * @returns {Promise<any>}
 */
async function apiRequest(path, options = {}) {
  const method = options.method ?? 'GET';
  const headers = { 'X-Admin-Token': state.token };
  /** @type {RequestInit} */
  const init = { method, headers };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }

  let response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new Error('Tidak dapat terhubung ke server Nyx.');
  }

  let payload = null;
  const raw = await response.text();
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const message = payload?.error?.message || `Permintaan gagal (HTTP ${response.status}).`;
    const error = new Error(message);
    error.status = response.status;
    error.code = payload?.error?.code ?? 'request_failed';
    throw error;
  }

  return payload ?? {};
}

const authMessage = document.getElementById('auth-message');
const tokenForm = document.getElementById('token-form');
const tokenInput = document.getElementById('admin-token');
const logoutButton = document.getElementById('logout-button');
const mainApp = document.getElementById('main-app');
const nav = document.getElementById('nav');
const content = document.getElementById('content');

/**
 * @param {string} text
 * @param {'error' | 'info' | 'success'} type
 */
function showAuthMessage(text, type = 'error') {
  if (!authMessage) return;
  setMessage(authMessage, type, text);
}

function hideAuthMessage() {
  if (!authMessage) return;
  clearMessage(authMessage);
}

function handleAuthExpired(error) {
  if (error && error.status === 401) {
    state.token = '';
    storeToken('');
    if (tokenInput) tokenInput.value = '';
    mainApp.hidden = true;
    logoutButton.hidden = true;
    showAuthMessage('Token admin kosong atau salah. Periksa ADMIN_TOKEN lalu coba lagi.', 'error');
    return true;
  }
  return false;
}

const VIEWS = [
  { id: 'health', label: 'Health' },
  { id: 'character', label: 'Character' },
  { id: 'lore', label: 'Lore' },
  { id: 'viewerOverrides', label: 'Viewer Overrides' },
  { id: 'endpointRules', label: 'Endpoint Rules' },
  { id: 'templates', label: 'Templates' },
  { id: 'requiredMentions', label: 'Required Mentions' },
  { id: 'autochatTopics', label: 'Autochat Topics' },
  { id: 'globalLinks', label: 'Global Links' },
  { id: 'endpointConfigs', label: 'Endpoint Configs' },
  { id: 'settings', label: 'Settings' },
  { id: 'logs', label: 'Logs' },
];

function renderNav() {
  nav.replaceChildren();
  for (const view of VIEWS) {
    const button = el('button', {
      type: 'button',
      className: `nav-button${view.id === state.activeView ? ' active' : ''}`,
      text: view.label,
      on: {
        click: () => {
          state.activeView = view.id;
          renderNav();
          void renderActiveView();
        },
      },
    });
    nav.append(button);
  }
}

async function renderActiveView() {
  const version = ++state.renderVersion;
  content.replaceChildren();
  const loading = el('div', { className: 'message info', text: 'Memuat data...' });
  content.append(loading);

  try {
    let section;
    switch (state.activeView) {
      case 'health':
        section = await renderHealthView();
        break;
      case 'character':
        section = await renderCharacterView();
        break;
      case 'lore':
        section = await renderResourceView(RESOURCES.lore);
        break;
      case 'viewerOverrides':
        section = await renderResourceView(RESOURCES.viewerOverrides);
        break;
      case 'endpointRules':
        section = await renderResourceView(RESOURCES.endpointRules);
        break;
      case 'templates':
        section = await renderResourceView(RESOURCES.templates);
        break;
      case 'requiredMentions':
        section = await renderResourceView(RESOURCES.requiredMentions);
        break;
      case 'autochatTopics':
        section = await renderResourceView(RESOURCES.autochatTopics);
        break;
      case 'globalLinks':
        section = await renderResourceView(RESOURCES.globalLinks);
        break;
      case 'endpointConfigs':
        section = await renderResourceView(RESOURCES.endpointConfigs);
        break;
      case 'settings':
        section = await renderSettingsView();
        break;
      case 'logs':
        section = await renderLogsView();
        break;
      default:
        section = el('div', { className: 'message info', text: 'Menu tidak dikenal.' });
    }
    if (version !== state.renderVersion) return;
    content.replaceChildren(section);
  } catch (error) {
    if (version !== state.renderVersion) return;
    if (handleAuthExpired(error)) return;
    content.replaceChildren(
      el('div', { className: 'message error', text: `Gagal memuat halaman: ${error.message}` }),
    );
  }
}

/**
 * @param {string} text
 * @param {string} [className]
 */
function sectionHeader(title, description) {
  return el('div', { className: 'resource-header' }, [
    el('div', {}, [
      el('h2', { text: title }),
      description ? el('p', { className: 'muted', text: description }) : '',
    ]),
  ]);
}

async function renderHealthView() {
  const data = await apiRequest('/api/admin/health');
  const checks = data.checks ?? {};
  const section = el('section', { className: 'section' }, [
    sectionHeader('Status health', 'Status kesiapan server dan konfigurasi deployment (tanpa secret).'),
    el('div', { className: 'card' }, [
      el('dl', { className: 'kv' }, [
        el('dt', { text: 'Status' }),
        el('dd', {}, [
          el('span', {
            className: `badge ${data.ready ? 'ok' : 'warn'}`,
            text: data.ready ? `ready` : `degraded (${data.status ?? 'unknown'})`,
          }),
        ]),
        el('dt', { text: 'Ready' }),
        el('dd', { text: data.ready ? 'Ya' : 'Tidak' }),
        ...Object.entries(checks).flatMap(([key, value]) => [
          el('dt', { text: key }),
          el('dd', {}, [
            el('span', {
              className: `badge ${value === 'ok' || value === true ? 'ok' : 'warn'}`,
              text: formatValue(value),
            }),
          ]),
        ]),
      ]),
    ]),
  ]);
  const refresh = el('button', {
    type: 'button',
    className: 'secondary',
    text: 'Muat ulang',
    on: { click: () => void renderActiveView() },
  });
  section.querySelector('.card').append(el('div', { className: 'form-actions' }, [refresh]));
  return section;
}

/**
 * @param {Record<string, any>} field
 * @param {any} value
 * @returns {HTMLElement}
 */
function buildFieldControl(field, value) {
  const fieldWrapper = el('label', { className: `field${field.type === 'checkbox' ? ' checkbox-field' : ''}` });
  const id = `field-${field.name}`;
  let input;

  if (field.type === 'textarea' || field.type === 'lines') {
    input = el('textarea', {
      id,
      rows: field.rows ?? (field.type === 'lines' ? 3 : 5),
      placeholder: field.placeholder,
    });
    if (field.type === 'lines') {
      input.value = Array.isArray(value) ? value.join('\n') : (typeof value === 'string' ? value : '');
    } else {
      input.value = value === null || value === undefined ? '' : String(value);
    }
  } else if (field.type === 'select') {
    input = el('select', { id });
    for (const optionValue of field.options ?? []) {
      const option = el('option', {
        value: optionValue,
        text: field.optionLabels?.[optionValue] ?? optionValue,
      });
      input.append(option);
    }
    input.value = value === null || value === undefined ? (field.default ?? field.options?.[0] ?? '') : String(value);
  } else if (field.type === 'checkbox') {
    input = el('input', {
      id,
      type: 'checkbox',
      checked: value === undefined ? Boolean(field.default) : Boolean(value),
    });
  } else {
    input = el('input', {
      id,
      type: field.type === 'number' ? 'number' : 'text',
      value: value === null || value === undefined ? (field.default ?? '') : String(value),
      placeholder: field.placeholder,
      min: field.min,
      max: field.max,
      step: field.step ?? (field.type === 'number' ? 1 : undefined),
    });
  }
  if (field.disabled) input.disabled = true;

  if (field.type === 'checkbox') {
    fieldWrapper.append(input, el('span', { text: field.label }));
  } else {
    fieldWrapper.append(el('span', { text: field.required ? `${field.label} *` : field.label }), input);
  }
  if (field.hint) fieldWrapper.append(el('small', { text: field.hint }));
  return fieldWrapper;
}

/**
 * @param {Record<string, any>} field
 * @param {HTMLElement} input
 * @returns {any}
 */
function readFieldValue(field, input) {
  if (field.type === 'checkbox') return Boolean(input.checked);
  const raw = input.value;
  if (field.type === 'number') {
    if (String(raw).trim() === '') return undefined;
    return Number(raw);
  }
  if (field.type === 'lines') {
    return String(raw).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  }
  if (field.nullable) {
    const trimmed = String(raw).trim();
    return trimmed ? trimmed : null;
  }
  return String(raw).trim();
}

/**
 * @param {Record<string, any>} field
 * @param {any} value
 * @returns {string | null}
 */
function validateFieldValue(field, value) {
  if (field.type === 'checkbox') return null;
  if (field.type === 'lines') {
    if (Array.isArray(value) && value.some((item) => !String(item).trim())) {
      return `${field.label} tidak boleh berisi baris kosong.`;
    }
    return null;
  }
  if (field.type === 'number') {
    const isValidNumber = field.integer === false
      ? typeof value === 'number' && Number.isFinite(value)
      : Number.isSafeInteger(value);
    if (field.required && (value === undefined || !isValidNumber)) {
      return `${field.label} harus berupa ${field.integer === false ? 'angka' : 'bilangan bulat'}.`;
    }
    if (value !== undefined) {
      if (!isValidNumber) return `${field.label} harus berupa ${field.integer === false ? 'angka' : 'bilangan bulat'}.`;
      if (field.min !== undefined && value < field.min) return `${field.label} minimal ${field.min}.`;
      if (field.max !== undefined && value > field.max) return `${field.label} maksimal ${field.max}.`;
    }
    return null;
  }
  if (field.required) {
    if (value === undefined || value === null || String(value).trim() === '') {
      return `${field.label} wajib diisi.`;
    }
  }
  if (field.format === 'httpUrl' && typeof value === 'string' && value.trim()) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return `${field.label} harus memakai http atau https.`;
      }
    } catch {
      return `${field.label} harus berupa URL http/https yang valid.`;
    }
  }
  return null;
}

const RESOURCES = {
  lore: {
    title: 'Lore',
    description: 'Lore core/always-include selalu masuk sesuai budget; knowledge hanya masuk bila keyword cocok.',
    basePath: '/api/admin/lore',
    listKey: 'lore',
    itemKey: 'lore',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'kind', label: 'Kind' },
      { key: 'keyword', label: 'Keyword' },
      { key: 'content', label: 'Content' },
      { key: 'priority', label: 'Priority' },
      { key: 'alwaysInclude', label: 'Always' },
      { key: 'enabled', label: 'Enabled' },
    ],
    fields: [
      {
        name: 'kind',
        label: 'Kind',
        type: 'select',
        options: ['knowledge', 'core'],
        required: true,
        default: 'knowledge',
      },
      { name: 'keyword', label: 'Keyword', type: 'text', placeholder: 'pisahkan dengan koma' },
      { name: 'content', label: 'Content', type: 'textarea', required: true, rows: 4 },
      { name: 'priority', label: 'Priority', type: 'number', default: 0, min: -1000000, max: 1000000 },
      { name: 'alwaysInclude', label: 'Always include', type: 'checkbox', default: false },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
  viewerOverrides: {
    title: 'Viewer Overrides',
    description: 'Overlay nada bicara per viewer. user_id diprioritaskan; username dicocokkan case-insensitive.',
    basePath: '/api/admin/viewer-overrides',
    listKey: 'viewerOverrides',
    itemKey: 'viewerOverride',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'username', label: 'Username' },
      { key: 'userId', label: 'User ID' },
      { key: 'tonePrompt', label: 'Tone prompt' },
      { key: 'notes', label: 'Notes' },
      { key: 'enabled', label: 'Enabled' },
    ],
    fields: [
      { name: 'username', label: 'Username', type: 'text', required: true },
      { name: 'userId', label: 'User ID', type: 'text', nullable: true, placeholder: 'opsional' },
      { name: 'tonePrompt', label: 'Tone prompt', type: 'textarea', required: true, rows: 3 },
      { name: 'notes', label: 'Notes', type: 'textarea', rows: 2 },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
  endpointRules: {
    title: 'Endpoint Rules',
    description: 'Aturan per endpoint. Gunakan endpoint "global" untuk aturan lintas endpoint.',
    basePath: '/api/admin/endpoint-rules',
    listKey: 'endpointRules',
    itemKey: 'endpointRule',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'endpoint', label: 'Endpoint' },
      { key: 'title', label: 'Title' },
      { key: 'instruction', label: 'Instruction' },
      { key: 'priority', label: 'Priority' },
      { key: 'enabled', label: 'Enabled' },
    ],
    fields: [
      {
        name: 'endpoint',
        label: 'Endpoint',
        type: 'text',
        required: true,
        placeholder: 'chat, stream, greetings, autochat, atau global',
      },
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'instruction', label: 'Instruction', type: 'textarea', required: true, rows: 3 },
      { name: 'priority', label: 'Priority', type: 'number', default: 0, min: -1000000, max: 1000000 },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
  templates: {
    title: 'Templates / Fallback',
    description: 'Template fallback tervalidasi terhadap max_chars dan required mention aktif. Placeholder {username} hanya untuk greetings.',
    basePath: '/api/admin/templates',
    listKey: 'templates',
    itemKey: 'template',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'endpoint', label: 'Endpoint' },
      { key: 'purpose', label: 'Purpose' },
      { key: 'content', label: 'Content' },
      { key: 'priority', label: 'Priority' },
      { key: 'enabled', label: 'Enabled' },
    ],
    fields: [
      {
        name: 'endpoint',
        label: 'Endpoint',
        type: 'text',
        required: true,
        placeholder: 'chat, stream, greetings, autochat',
      },
      { name: 'content', label: 'Content', type: 'textarea', required: true, rows: 4 },
      { name: 'priority', label: 'Priority', type: 'number', default: 0, min: -1000000, max: 1000000 },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
  requiredMentions: {
    title: 'Required Mentions',
    description: 'Teks yang wajib muncul verbatim di respons endpoint dan harus muat di max_chars serta ada di template fallback aktif.',
    basePath: '/api/admin/required-mentions',
    listKey: 'requiredMentions',
    itemKey: 'requiredMention',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'endpoint', label: 'Endpoint' },
      { key: 'label', label: 'Label' },
      { key: 'needle', label: 'Needle' },
      { key: 'enabled', label: 'Enabled' },
    ],
    fields: [
      { name: 'endpoint', label: 'Endpoint', type: 'text', required: true, placeholder: 'stream' },
      { name: 'label', label: 'Label', type: 'text', required: true },
      { name: 'needle', label: 'Needle', type: 'text', required: true },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
  autochatTopics: {
    title: 'Autochat Topics',
    description: 'Topik pengingat otomatis. Fallback dan must_include harus memakai command/URL yang valid dari topik atau global links.',
    basePath: '/api/admin/autochat-topics',
    listKey: 'autochatTopics',
    itemKey: 'autochatTopic',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'title', label: 'Title' },
      { key: 'facts', label: 'Facts' },
      { key: 'mustInclude', label: 'Must include' },
      { key: 'fallbackText', label: 'Fallback' },
      { key: 'weight', label: 'Weight' },
      { key: 'cooldownMinutes', label: 'Cooldown' },
      { key: 'enabled', label: 'Enabled' },
      { key: 'lastUsedAt', label: 'Last used' },
    ],
    fields: [
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'facts', label: 'Facts', type: 'textarea', required: true, rows: 4 },
      {
        name: 'mustInclude',
        label: 'Must include (satu per baris)',
        type: 'lines',
        rows: 3,
        hint: 'Opsional. Setiap baris harus muncul verbatim di output.',
      },
      { name: 'fallbackText', label: 'Fallback text', type: 'textarea', required: true, rows: 3 },
      { name: 'weight', label: 'Weight', type: 'number', default: 1, min: 0, max: 1000000, step: 0.1, integer: false },
      { name: 'cooldownMinutes', label: 'Cooldown (menit)', type: 'number', default: 0, min: 0, max: 1000000 },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
  globalLinks: {
    title: 'Global Links',
    description: 'Registry link yang boleh dipakai topik autochat. URL wajib http atau https.',
    basePath: '/api/admin/global-links',
    listKey: 'globalLinks',
    itemKey: 'globalLink',
    columns: [
      { key: 'id', label: 'ID' },
      { key: 'label', label: 'Label' },
      { key: 'url', label: 'URL' },
      { key: 'enabled', label: 'Enabled' },
    ],
    fields: [
      { name: 'label', label: 'Label', type: 'text', required: true },
      { name: 'url', label: 'URL', type: 'text', required: true, format: 'httpUrl', placeholder: 'URL http atau https' },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
  endpointConfigs: {
    title: 'Endpoint Configs',
    description: 'Batas panjang dan status per endpoint. Penurunan max_chars ditolak bila membuat konfigurasi lain tidak valid.',
    basePath: '/api/admin/endpoint-configs',
    listKey: 'endpointConfigs',
    itemKey: 'endpointConfig',
    idField: 'endpoint',
    idFromField: 'endpoint',
    columns: [
      { key: 'endpoint', label: 'Endpoint' },
      { key: 'maxChars', label: 'Max chars' },
      { key: 'enabled', label: 'Enabled' },
      { key: 'updatedAt', label: 'Updated at' },
    ],
    fields: [
      { name: 'endpoint', label: 'Endpoint', type: 'text', required: true, disabledOnEdit: true },
      { name: 'maxChars', label: 'Max chars', type: 'number', required: true, min: 1, max: 1000000, default: 200 },
      { name: 'enabled', label: 'Enabled', type: 'checkbox', default: true },
    ],
  },
};

/**
 * @param {Record<string, any>} resource
 */
function createEmptyValues(resource) {
  /** @type {Record<string, any>} */
  const values = {};
  for (const field of resource.fields) {
    if (field.type === 'checkbox') values[field.name] = Boolean(field.default);
    else if (field.type === 'lines') values[field.name] = [];
    else values[field.name] = field.default ?? '';
  }
  return values;
}

/**
 * @param {Record<string, any>} resource
 */
async function renderResourceView(resource) {
  const section = el('section', { className: 'section' }, [
    sectionHeader(resource.title, resource.description),
  ]);

  const pageMessage = el('div', { className: 'message hidden' });
  const formMessage = el('div', { className: 'message hidden' });
  const listMessage = el('div', { className: 'message hidden' });
  const formCard = el('div', { className: 'card' });
  const tableCard = el('div', { className: 'card' });
  const formTitle = el('h3', { text: `Tambah ${resource.title}` });
  const form = el('form', { className: 'form-grid' });
  const controls = new Map();
  const actions = el('div', { className: 'form-actions' });
  const submitButton = el('button', { type: 'submit', text: 'Simpan' });
  const cancelButton = el('button', { type: 'button', className: 'secondary', text: 'Batal edit', hidden: true });
  actions.append(submitButton, cancelButton);

  let editingKey = null;
  let rows = [];

  function setFormValues(values) {
    for (const field of resource.fields) {
      const input = controls.get(field.name);
      if (!input) continue;
      if (field.type === 'checkbox') {
        input.checked = Boolean(values[field.name]);
      } else if (field.type === 'lines') {
        const value = values[field.name];
        input.value = Array.isArray(value) ? value.join('\n') : String(value ?? '');
      } else if (field.type === 'select') {
        const value = values[field.name];
        input.value = value === null || value === undefined
          ? String(field.default ?? field.options?.[0] ?? '')
          : String(value);
      } else {
        const value = values[field.name];
        input.value = value === null || value === undefined ? '' : String(value);
      }
    }
  }

  function resetForm() {
    editingKey = null;
    formTitle.textContent = `Tambah ${resource.title}`;
    submitButton.textContent = 'Simpan';
    cancelButton.hidden = true;
    setFormValues(createEmptyValues(resource));
    for (const field of resource.fields) {
      const input = controls.get(field.name);
      if (input && field.disabledOnEdit) input.disabled = false;
    }
    clearMessage(formMessage);
  }

  for (const field of resource.fields) {
    const control = buildFieldControl(field, createEmptyValues(resource)[field.name]);
    const input = control.querySelector('input, textarea, select');
    if (input) controls.set(field.name, input);
    form.append(control);
  }
  form.append(actions);
  formCard.append(formTitle, formMessage, form);

  const tableWrap = el('div', { className: 'table-wrap' });
  const tableContainer = el('div', {}, [tableWrap]);
  tableCard.append(el('h3', { text: `Daftar ${resource.title}` }), listMessage, tableContainer);

  function renderTable() {
    tableWrap.replaceChildren();
    if (rows.length === 0) {
      tableWrap.append(el('p', { className: 'muted', text: 'Belum ada data.' }));
      return;
    }
    const table = el('table', { className: 'data-table' });
    const thead = el('thead');
    const headRow = el('tr');
    for (const column of resource.columns) {
      headRow.append(el('th', { text: column.label }));
    }
    headRow.append(el('th', { text: 'Aksi' }));
    thead.append(headRow);
    const tbody = el('tbody');
    for (const row of rows) {
      const tr = el('tr');
      for (const column of resource.columns) {
        tr.append(el('td', { text: formatValue(row[column.key]) }));
      }
      const editButton = el('button', {
        type: 'button',
        className: 'small secondary',
        text: 'Edit',
        on: {
          click: () => {
            editingKey = row[resource.idField ?? 'id'];
            formTitle.textContent = `Edit ${resource.title}`;
            submitButton.textContent = 'Perbarui';
            cancelButton.hidden = false;
            setFormValues(row);
            for (const field of resource.fields) {
              const input = controls.get(field.name);
              if (input) input.disabled = Boolean(field.disabledOnEdit);
            }
            clearMessage(formMessage);
            formCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
          },
        },
      });
      const deleteButton = el('button', {
        type: 'button',
        className: 'small danger',
        text: 'Hapus',
        on: {
          click: () => void deleteRow(row),
        },
      });
      tr.append(el('td', { className: 'actions' }, [editButton, deleteButton]));
      tbody.append(tr);
    }
    table.append(thead, tbody);
    tableWrap.append(table);
  }

  async function loadRows() {
    try {
      const data = await apiRequest(resource.basePath);
      rows = Array.isArray(data[resource.listKey]) ? data[resource.listKey] : [];
      clearMessage(listMessage);
      renderTable();
    } catch (error) {
      if (handleAuthExpired(error)) return;
      setMessage(listMessage, 'error', `Gagal memuat daftar: ${error.message}`);
    }
  }

  async function deleteRow(row) {
    const key = row[resource.idField ?? 'id'];
    if (!window.confirm(`Hapus ${resource.title} "${formatValue(key)}"?`)) return;
    try {
      const encoded = encodeURIComponent(String(key));
      await apiRequest(`${resource.basePath}/${encoded}`, { method: 'DELETE' });
      setMessage(pageMessage, 'success', `${resource.title} berhasil dihapus.`);
      await loadRows();
    } catch (error) {
      if (handleAuthExpired(error)) return;
      setMessage(pageMessage, 'error', `Gagal menghapus: ${error.message}`);
    }
  }

  cancelButton.addEventListener('click', () => resetForm());

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearMessage(formMessage);
    /** @type {Record<string, any>} */
    const body = {};
    for (const field of resource.fields) {
      const input = controls.get(field.name);
      if (!input) continue;
      if (editingKey !== null && field.disabledOnEdit) continue;
      const value = readFieldValue(field, input);
      const validation = validateFieldValue(field, value);
      if (validation) {
        setMessage(formMessage, 'error', validation);
        input.focus();
        return;
      }
      if (value !== undefined) body[field.name] = value;
    }

    submitButton.disabled = true;
    try {
      if (editingKey === null) {
        await apiRequest(resource.basePath, { method: 'POST', body });
        setMessage(pageMessage, 'success', `${resource.title} berhasil ditambahkan.`);
      } else {
        const key = resource.idFromField ? body[resource.idFromField] ?? editingKey : editingKey;
        const encoded = encodeURIComponent(String(key));
        await apiRequest(`${resource.basePath}/${encoded}`, { method: 'PUT', body });
        setMessage(pageMessage, 'success', `${resource.title} berhasil diperbarui.`);
      }
      resetForm();
      await loadRows();
    } catch (error) {
      if (handleAuthExpired(error)) return;
      setMessage(formMessage, 'error', `Gagal menyimpan: ${error.message}`);
    } finally {
      submitButton.disabled = false;
    }
  });

  section.append(pageMessage, formCard, tableCard);
  await loadRows();
  return section;
}

async function renderCharacterView() {
  const data = await apiRequest('/api/admin/character');
  const character = data.character;
  const message = el('div', { className: 'message hidden' });
  const form = el('form', { className: 'form-grid' });

  const fields = [
    { name: 'name', label: 'Name', type: 'text', required: true },
    { name: 'language', label: 'Language', type: 'text', required: true },
    { name: 'corePrompt', label: 'Core prompt', type: 'textarea', required: true, rows: 8 },
    { name: 'styleRules', label: 'Style rules', type: 'textarea', rows: 4 },
  ];
  const controls = new Map();
  for (const field of fields) {
    const existing = character ? character[field.name] : '';
    const wrapper = buildFieldControl(field, existing ?? '');
    const input = wrapper.querySelector('input, textarea, select');
    if (input) controls.set(field.name, input);
    form.append(wrapper);
  }

  const saveButton = el('button', { type: 'submit', text: character ? 'Perbarui character' : 'Simpan character' });
  const deleteButton = el('button', {
    type: 'button',
    className: 'secondary',
    text: 'Hapus character',
    hidden: !character,
  });
  form.append(el('div', { className: 'form-actions' }, [saveButton, deleteButton]));

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearMessage(message);
    /** @type {Record<string, any>} */
    const body = {};
    for (const field of fields) {
      const input = controls.get(field.name);
      if (!input) continue;
      const value = readFieldValue(field, input);
      const validation = validateFieldValue(field, value);
      if (validation) {
        setMessage(message, 'error', validation);
        input.focus();
        return;
      }
      body[field.name] = value;
    }
    saveButton.disabled = true;
    try {
      await apiRequest('/api/admin/character', { method: 'PUT', body });
      setMessage(message, 'success', 'Character berhasil disimpan.');
      void renderActiveView();
    } catch (error) {
      if (handleAuthExpired(error)) return;
      setMessage(message, 'error', `Gagal menyimpan: ${error.message}`);
    } finally {
      saveButton.disabled = false;
    }
  });

  deleteButton.addEventListener('click', async () => {
    if (!window.confirm('Hapus konfigurasi character? Endpoint generasi akan gagal sampai character diisi lagi.')) return;
    try {
      await apiRequest('/api/admin/character', { method: 'DELETE' });
      setMessage(message, 'success', 'Character berhasil dihapus.');
      void renderActiveView();
    } catch (error) {
      if (handleAuthExpired(error)) return;
      setMessage(message, 'error', `Gagal menghapus: ${error.message}`);
    }
  });

  return el('section', { className: 'section' }, [
    sectionHeader('Character', 'Identitas, core prompt, bahasa, dan gaya bicara karakter. Core prompt tidak bisa ditimpa overlay viewer.'),
    message,
    el('div', { className: 'card' }, [form]),
  ]);
}

async function renderSettingsView() {
  const data = await apiRequest('/api/admin/settings');
  const message = el('div', { className: 'message hidden' });
  const grid = el('div', { className: 'settings-grid' });
  const whitelist = Array.isArray(data.whitelist) ? data.whitelist : Object.keys(data.settings ?? {});

  for (const key of whitelist) {
    const limits = data.limits?.[key] ?? {};
    const rowMessage = el('div', { className: 'message hidden' });
    const input = el('input', {
      type: 'number',
      value: String(data.settings?.[key] ?? ''),
      min: limits.min,
      max: limits.max,
      step: 1,
    });
    const saveButton = el('button', { type: 'submit', text: 'Simpan' });
    const resetButton = el('button', { type: 'button', className: 'secondary', text: 'Reset default' });
    const form = el('form', { className: 'setting-row' }, [
      el('label', { className: 'field' }, [
        el('span', { text: key }),
        input,
        el('small', {
          text: `Default: ${formatValue(data.defaults?.[key])} • Rentang: ${formatValue(limits.min)}–${formatValue(limits.max)}`,
        }),
      ]),
      el('div', { className: 'form-actions' }, [saveButton, resetButton]),
    ]);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearMessage(rowMessage);
      const raw = input.value.trim();
      const value = Number(raw);
      if (!raw || !Number.isSafeInteger(value)) {
        setMessage(rowMessage, 'error', `${key} harus berupa bilangan bulat.`);
        return;
      }
      if (limits.min !== undefined && value < limits.min) {
        setMessage(rowMessage, 'error', `${key} minimal ${limits.min}.`);
        return;
      }
      if (limits.max !== undefined && value > limits.max) {
        setMessage(rowMessage, 'error', `${key} maksimal ${limits.max}.`);
        return;
      }
      saveButton.disabled = true;
      try {
        const result = await apiRequest(`/api/admin/settings/${encodeURIComponent(key)}`, {
          method: 'PUT',
          body: { value },
        });
        input.value = String(result.setting?.value ?? value);
        setMessage(rowMessage, 'success', `${key} berhasil disimpan.`);
        setMessage(message, 'success', `Setting ${key} diperbarui.`);
      } catch (error) {
        if (handleAuthExpired(error)) return;
        setMessage(rowMessage, 'error', `Gagal menyimpan: ${error.message}`);
      } finally {
        saveButton.disabled = false;
      }
    });

    resetButton.addEventListener('click', async () => {
      clearMessage(rowMessage);
      resetButton.disabled = true;
      try {
        await apiRequest(`/api/admin/settings/${encodeURIComponent(key)}`, { method: 'DELETE' });
        input.value = String(data.defaults?.[key] ?? '');
        setMessage(rowMessage, 'success', `${key} direset ke default.`);
        setMessage(message, 'success', `Setting ${key} direset ke default.`);
      } catch (error) {
        if (handleAuthExpired(error)) return;
        setMessage(rowMessage, 'error', `Gagal reset: ${error.message}`);
      } finally {
        resetButton.disabled = false;
      }
    });

    grid.append(el('div', { className: 'card' }, [form, rowMessage]));
  }

  return el('section', { className: 'section' }, [
    sectionHeader('Settings', 'Hanya setting yang ada di whitelist yang dapat diubah dari panel admin.'),
    message,
    grid,
  ]);
}

/** @type {{ endpoint: string, limit: number, offset: number }} */
const logState = { endpoint: '', limit: 50, offset: 0 };

async function renderLogsView() {
  const section = el('section', { className: 'section' }, [
    sectionHeader('Generation Logs', 'Log generasi tanpa prompt lengkap dan tanpa secret.'),
  ]);
  const message = el('div', { className: 'message hidden' });
  const filters = el('form', { className: 'card filters' });
  const endpointInput = el('input', {
    type: 'text',
    value: logState.endpoint,
    placeholder: 'chat, stream, greetings, autochat',
  });
  const limitSelect = el('select');
  for (const limit of [25, 50, 100, 200]) {
    limitSelect.append(el('option', { value: String(limit), text: String(limit) }));
  }
  limitSelect.value = String(logState.limit);
  const applyButton = el('button', { type: 'submit', text: 'Terapkan filter' });
  filters.append(
    el('label', { className: 'field' }, [el('span', { text: 'Endpoint' }), endpointInput]),
    el('label', { className: 'field' }, [el('span', { text: 'Limit' }), limitSelect]),
    el('div', { className: 'form-actions' }, [applyButton]),
  );

  const tableContainer = el('div', { className: 'card' });
  const tableWrap = el('div', { className: 'table-wrap' });
  const pager = el('div', { className: 'pager' });
  tableContainer.append(tableWrap, pager);

  const prevButton = el('button', { type: 'button', className: 'secondary small', text: 'Sebelumnya' });
  const nextButton = el('button', { type: 'button', className: 'secondary small', text: 'Berikutnya' });
  const pageLabel = el('span', { className: 'muted' });

  async function loadLogs() {
    clearMessage(message);
    tableWrap.replaceChildren(el('p', { className: 'muted', text: 'Memuat log...' }));
    const params = new URLSearchParams();
    if (logState.endpoint.trim()) params.set('endpoint', logState.endpoint.trim());
    params.set('limit', String(logState.limit));
    params.set('offset', String(logState.offset));
    try {
      const data = await apiRequest(`/api/admin/logs?${params.toString()}`);
      const logs = Array.isArray(data.logs) ? data.logs : [];
      const pagination = data.pagination ?? { limit: logState.limit, offset: logState.offset, hasMore: false };
      renderLogs(logs);
      prevButton.disabled = logState.offset <= 0;
      nextButton.disabled = !pagination.hasMore;
      const from = logs.length === 0 ? 0 : logState.offset + 1;
      const to = logState.offset + logs.length;
      pageLabel.textContent = `Menampilkan ${from}–${to} (offset ${logState.offset}, limit ${logState.limit})`;
    } catch (error) {
      if (handleAuthExpired(error)) return;
      tableWrap.replaceChildren();
      setMessage(message, 'error', `Gagal memuat log: ${error.message}`);
    }
  }

  function renderLogs(logs) {
    tableWrap.replaceChildren();
    if (logs.length === 0) {
      tableWrap.append(el('p', { className: 'muted', text: 'Tidak ada log yang cocok.' }));
      return;
    }
    const columns = [
      { key: 'id', label: 'ID' },
      { key: 'createdAt', label: 'Waktu' },
      { key: 'endpoint', label: 'Endpoint' },
      { key: 'viewer', label: 'Viewer' },
      { key: 'replyKind', label: 'Reply kind' },
      { key: 'provider', label: 'Provider' },
      { key: 'model', label: 'Model' },
      { key: 'latencyMs', label: 'Latency (ms)' },
      { key: 'errorCode', label: 'Error' },
      { key: 'replyText', label: 'Reply' },
    ];
    const table = el('table', { className: 'data-table' });
    const thead = el('thead');
    const headRow = el('tr');
    for (const column of columns) headRow.append(el('th', { text: column.label }));
    thead.append(headRow);
    const tbody = el('tbody');
    for (const log of logs) {
      const tr = el('tr');
      for (const column of columns) tr.append(el('td', { text: formatValue(log[column.key]) }));
      tbody.append(tr);
    }
    table.append(thead, tbody);
    tableWrap.append(table);
  }

  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    logState.endpoint = endpointInput.value.trim();
    logState.limit = Number(limitSelect.value) || 50;
    logState.offset = 0;
    void loadLogs();
  });

  prevButton.addEventListener('click', () => {
    logState.offset = Math.max(0, logState.offset - logState.limit);
    void loadLogs();
  });
  nextButton.addEventListener('click', () => {
    logState.offset += logState.limit;
    void loadLogs();
  });
  pager.append(prevButton, nextButton, pageLabel);

  section.append(message, filters, tableContainer);
  await loadLogs();
  return section;
}

async function connectWithToken() {
  try {
    await apiRequest('/api/admin/health');
    return true;
  } catch (error) {
    return error;
  }
}

async function onSubmitToken(event) {
  event.preventDefault();
  hideAuthMessage();
  const token = tokenInput.value.trim();
  if (!token) {
    showAuthMessage('Token admin wajib diisi.', 'error');
    return;
  }
  state.token = token;
  const result = await connectWithToken();
  if (result !== true) {
    if (result && result.status === 401) {
      state.token = '';
      storeToken('');
      showAuthMessage('Token admin salah. Periksa nilai ADMIN_TOKEN di server.', 'error');
    } else {
      showAuthMessage(`Gagal terhubung: ${result?.message ?? 'kesalahan tidak diketahui.'}`, 'error');
    }
    return;
  }
  storeToken(token);
  logoutButton.hidden = false;
  mainApp.hidden = false;
  hideAuthMessage();
  renderNav();
  await renderActiveView();
}

function onLogout() {
  state.token = '';
  storeToken('');
  tokenInput.value = '';
  logoutButton.hidden = true;
  mainApp.hidden = true;
  content.replaceChildren();
  showAuthMessage('Sudah keluar. Masukkan token admin untuk membuka panel kembali.', 'info');
}

async function bootstrap() {
  renderNav();
  tokenForm.addEventListener('submit', (event) => void onSubmitToken(event));
  logoutButton.addEventListener('click', onLogout);

  if (state.token) {
    tokenInput.value = state.token;
    const result = await connectWithToken();
    if (result === true) {
      logoutButton.hidden = false;
      mainApp.hidden = false;
      hideAuthMessage();
      await renderActiveView();
    } else if (result && result.status === 401) {
      state.token = '';
      storeToken('');
      showAuthMessage('Sesi token admin tidak valid. Masukkan kembali token yang benar.', 'error');
    } else {
      showAuthMessage(`Gagal terhubung: ${result?.message ?? 'kesalahan tidak diketahui.'}`, 'error');
    }
  } else {
    showAuthMessage('Masukkan ADMIN_TOKEN untuk membuka panel admin.', 'info');
  }
}

void bootstrap();
