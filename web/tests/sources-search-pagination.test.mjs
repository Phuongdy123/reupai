import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import { sourcesMarkup } from '../src/legacy/sources-markup.js';

const loaderHook = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === './supabase/client' || specifier.endsWith('/supabase/client')) {
    return {
      shortCircuit: true,
      url: 'data:text/javascript,export function createClient(){return {auth:{getSession:async()=>({data:{session:{access_token:"fixture",user:{id:"fixture"}}},error:null})}};}',
    };
  }
  if (specifier.startsWith('.') && !/\\.(?:js|mjs|cjs|json)$/.test(specifier)) {
    return nextResolve(specifier + '.js', context);
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(loaderHook)}`, import.meta.url);
const { startSourcesRuntime } = await import('../src/legacy/sources-runtime.js');

globalThis.CSS ??= {
  escape(value) {
    return String(value).replace(/([^a-zA-Z0-9_-])/g, '\\$1');
  },
};

const markupPath = new URL('../src/legacy/sources-markup.js', import.meta.url);
const runtimePath = new URL('../src/legacy/sources-runtime.js', import.meta.url);

// ---------------------------------------------------------------------------
// Minimal DOM + Browser Harness for exercising startSourcesRuntime in Node
// ---------------------------------------------------------------------------

function createClassList(el) {
  const tokens = () => new Set(String(el.className || '').split(/\s+/).filter(Boolean));
  return {
    add(...names) {
      const set = tokens();
      for (const n of names) if (n) set.add(n);
      el.className = [...set].join(' ');
    },
    remove(...names) {
      const set = tokens();
      for (const n of names) set.delete(n);
      el.className = [...set].join(' ');
    },
    toggle(name, force) {
      const set = tokens();
      const shouldAdd = force === undefined ? !set.has(name) : Boolean(force);
      if (shouldAdd) set.add(name);
      else set.delete(name);
      el.className = [...set].join(' ');
      return shouldAdd;
    },
    contains(name) {
      return tokens().has(name);
    },
  };
}

function parseAttributes(rawAttrs) {
  const attrs = {};
  const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/g;
  let m;
  while ((m = attrRe.exec(rawAttrs))) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = val;
  }
  return attrs;
}

const VOID_TAGS = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'source']);

function parseHtmlInto(parent, html, ownerDocument) {
  parent.children.length = 0;
  const text = String(html || '');
  const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
  const stack = [parent];
  let lastIndex = 0;
  let match;

  while ((match = tagRe.exec(text))) {
    const top = stack[stack.length - 1];
    if (match.index > lastIndex) {
      const chunk = text.slice(lastIndex, match.index);
      if (chunk) top._textChunks.push(chunk);
    }
    lastIndex = tagRe.lastIndex;

    const full = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = full.startsWith('</');
    const isSelfClosing = full.endsWith('/>') || VOID_TAGS.has(tagName);

    if (isClosing) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tagName === tagName.toUpperCase()) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const el = ownerDocument.createElement(tagName);
    const attrs = parseAttributes(match[2] || '');
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
    top.appendChild(el);
    if (!isSelfClosing) {
      stack.push(el);
    }
  }
  if (lastIndex < text.length) {
    stack[stack.length - 1]._textChunks.push(text.slice(lastIndex));
  }
}

function matchesSelector(el, selector) {
  const s = String(selector || '').trim();
  if (!s) return false;
  if (s.includes(',')) return s.split(',').some((part) => matchesSelector(el, part));

  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    const tail = parts[parts.length - 1];
    if (!matchesSimple(el, tail)) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchesSimple(cur, parts[i])) {
        cur = cur.parentElement;
      }
      if (!cur) return false;
      cur = cur.parentElement;
    }
    return true;
  }
  return matchesSimple(el, s);
}

function matchesSimple(el, sel) {
  if (sel === '*') return true;
  let rest = sel;
  const tagMatch = rest.match(/^[a-zA-Z0-9-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length) {
    if (rest.startsWith('#')) {
      const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('.')) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith('[')) {
      const m = rest.match(/^\[([a-zA-Z0-9_:-]+)(?:="([^"]*)")?\]/);
      if (!m) return false;
      const attrName = m[1];
      const attrVal = el.getAttribute(attrName);
      if (attrVal === null) return false;
      if (m[2] !== undefined && attrVal !== m[2].replace(/\\(.)/g, '$1')) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.ownerDocument = ownerDocument;
    this.id = '';
    this.className = '';
    this.classList = createClassList(this);
    this.dataset = {};
    this.style = {};
    this.attributes = [];
    this._attrMap = new Map();
    this.children = [];
    this.parentElement = null;
    this._listeners = new Map();
    this._textChunks = [];
    this._innerHTML = '';
    this._value = '';
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.checked = false;
    this.type = '';
    this.title = '';
    this.placeholder = '';
    this.isConnected = true;
    this.onclick = null;
    this.onchange = null;
    this.oninput = null;
    this.onkeydown = null;
  }

  get value() {
    if (this.tagName === 'SELECT' && !this._value && this.options.length > 0) {
      return this.options[0].value;
    }
    return this._value;
  }
  set value(v) {
    this._value = String(v ?? '');
  }
  get options() {
    if (this.tagName !== 'SELECT') return [];
    return this.querySelectorAll('option');
  }
  get selectedOptions() {
    const val = this.value;
    return this.options.filter((opt) => opt.value === val);
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get innerHTML() {
    return this._innerHTML;
  }
  set innerHTML(val) {
    this._innerHTML = String(val || '');
    this._textChunks = [];
    parseHtmlInto(this, this._innerHTML, this.ownerDocument);
    this.ownerDocument._adaptInline?.(this);
  }
  get textContent() {
    const own = this._textChunks.join('');
    const childText = this.children.map((c) => c.textContent).join('');
    return (own + childText).replace(/\s+/g, ' ').trim();
  }
  set textContent(val) {
    this._innerHTML = String(val ?? '');
    this.children.length = 0;
    this._textChunks = [String(val ?? '')];
  }

  setAttribute(name, value) {
    const key = String(name).toLowerCase();
    const val = String(value ?? '');
    this._attrMap.set(key, val);
    this.attributes = [...this._attrMap.entries()].map(([n, v]) => ({ name: n, value: v }));
    if (key === 'id') this.id = val;
    else if (key === 'class') this.className = val;
    else if (key === 'value') this._value = val;
    else if (key === 'placeholder') this.placeholder = val;
    else if (key === 'hidden') this.hidden = true;
    else if (key === 'disabled') this.disabled = true;
    else if (key.startsWith('data-')) {
      const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }
  getAttribute(name) {
    const key = String(name).toLowerCase();
    if (key === 'id' && this.id) return this.id;
    if (key === 'class' && this.className) return this.className;
    if (key === 'value' && this._value) return this._value;
    if (key.startsWith('data-')) {
      const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (this.dataset[camel] !== undefined) return String(this.dataset[camel]);
    }
    return this._attrMap.has(key) ? this._attrMap.get(key) : null;
  }
  hasAttribute(name) {
    return this.getAttribute(name) !== null;
  }
  removeAttribute(name) {
    const key = String(name).toLowerCase();
    this._attrMap.delete(key);
    this.attributes = [...this._attrMap.entries()].map(([n, v]) => ({ name: n, value: v }));
    if (key === 'hidden') this.hidden = false;
    if (key === 'disabled') this.disabled = false;
  }

  appendChild(child) {
    if (!child) return child;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  insertBefore(newNode, refNode) {
    if (!refNode) return this.appendChild(newNode);
    const idx = this.children.indexOf(refNode);
    newNode.parentElement = this;
    if (idx === -1) this.children.push(newNode);
    else this.children.splice(idx, 0, newNode);
    return newNode;
  }
  remove() {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx !== -1) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelector(child, selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }
  dispatchEvent(event) {
    const type = event?.type;
    if (!type) return true;
    const evt = Object.assign({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }, event);
    const propHandler = this[`on${type}`];
    if (typeof propHandler === 'function') propHandler.call(this, evt);
    for (const fn of [...(this._listeners.get(type) || [])]) {
      fn.call(this, evt);
    }
    return true;
  }
  click() {
    this.dispatchEvent({ type: 'click', target: this });
  }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100 };
  }
}

function createFakeEnvironment({ workspace = 'sources', engineHandler }) {
  const docListeners = new Map();
  const winListeners = new Map();
  const store = new Map();
  const controller = new AbortController();

  const doc = {
    visibilityState: 'visible',
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`) || doc.head.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(docListeners.get(event.type) || [])]) fn(event);
    },
  };
  const adaptedEls = new WeakSet();
  let runtime = null;
  const adaptInline = (root) => {
    if (!root) return;
    const walk = (el) => {
      if (!adaptedEls.has(el)) {
        adaptedEls.add(el);
        for (const attr of [...el.attributes]) {
          if (/^on(click|input|change|keydown)$/.test(attr.name)) {
            const evtType = attr.name.slice(2);
            const code = attr.value;
            el.removeAttribute(attr.name);
            el.addEventListener(evtType, (event) => runtime?.evaluate(code, event, el));
          }
        }
      }
      for (const child of el.children) walk(child);
    };
    walk(root);
  };
  doc._adaptInline = adaptInline;
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.body.dataset.productRuntime = workspace;
  doc.body.innerHTML = sourcesMarkup;

  const engineClient = {
    baseUrl: 'http://127.0.0.1:17888',
    health: { version: '0.2.78', capabilities: {} },
    async request(path, options = {}) {
      const result = await engineHandler(path, options);
      const status = result?.status ?? 200;
      const body = result?.body ?? {};
      return {
        ok: status >= 200 && status < 300,
        status,
        async json() {
          return body;
        },
      };
    },
    async json(path, options = {}) {
      const resp = await this.request(path, options);
      const data = await resp.json();
      if (!resp.ok) {
        const err = new Error(data.detail || `HTTP ${resp.status}`);
        err.status = resp.status;
        err.response = data;
        throw err;
      }
      return data;
    },
    async mediaUrl(path) {
      return path;
    },
  };

  const win = {
    location: { search: '', pathname: workspace === 'queue' ? '/queue' : '/sources', href: 'http://127.0.0.1:3001/sources' },
    reupEngineClient: engineClient,
    document: doc,
    sessionStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(winListeners.get(event.type) || [])]) fn(event);
    },
    confirm: () => true,
    alert: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    scrollTo: () => {},
    requestAnimationFrame: (cb) => globalThis.setTimeout(cb, 0),
    cancelAnimationFrame: (id) => globalThis.clearTimeout(id),
  };

  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const timers = new Set();
  const intervals = new Set();
  const environment = {
    document: doc,
    window: win,
    localStorage,
    setTimeout(fn, ms, ...args) {
      const id = globalThis.setTimeout(() => {
        timers.delete(id);
        fn(...args);
      }, ms);
      timers.add(id);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
      globalThis.clearTimeout(id);
    },
    setInterval(fn, ms) {
      const id = globalThis.setInterval(fn, ms);
      intervals.add(id);
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
      globalThis.clearInterval(id);
    },
    fetch: engineClient.request.bind(engineClient),
    history: { replaceState() {}, pushState() {} },
    signal: controller.signal,
  };

  runtime = startSourcesRuntime(environment);
  adaptInline(doc.body);

  const cleanup = () => {
    controller.abort();
    for (const id of timers) globalThis.clearTimeout(id);
    for (const id of intervals) globalThis.clearInterval(id);
  };

  return { doc, win, runtime, cleanup };
}

function makeVideos(count, prefix = 'Video so') {
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    const title = (n === 1 || n === 2 || n === 25)
      ? `Tap aa dac biet ${String(n).padStart(2, '0')}`
      : `${prefix} ${String(n).padStart(2, '0')}`;
    return {
      video_id: `BV1src${String(n).padStart(5, '0')}`,
      platform: 'bilibili',
      url: `https://www.bilibili.com/video/BV1src${String(n).padStart(5, '0')}/`,
      title,
      cover_url: '',
      published_at: `2026-12-${String(Math.max(1, 31 - n)).padStart(2, '0')}T10:00:00`,
      play_count: 2000 + n * 50,
      like_count: 10 + n,
      downloaded: false,
      channel_key: 'default',
    };
  });
}

// ---------------------------------------------------------------------------
// 1. Static Contract Checks on sources-markup.js & sources-runtime.js
// ---------------------------------------------------------------------------

test('sources-markup replaces page-only search placeholder and provides clear-filter button', () => {
  const markupCode = readFileSync(markupPath, 'utf8');
  assert.doesNotMatch(sourcesMarkup, /Tìm trong trang hiện tại\.\.\./);
  assert.match(sourcesMarkup, /id="searchInput"/);
  assert.match(sourcesMarkup, /trong kênh/i);
  assert.match(sourcesMarkup, /Xóa bộ lọc/i);
  assert.ok(markupCode.includes('sourcesMarkup'));
});

test('sources-runtime preserves error.response, synchronous isQueueWorkspace guard, and cross-page search routing', () => {
  const code = readFileSync(runtimePath, 'utf8');
  assert.match(code, /err\.response\s*=\s*data|error\.response\s*=\s*data/);
  assert.match(code, /isQueueWorkspace/);
  assert.match(code, /\/api\/videos\/search/);
  assert.match(code, /đã cache/);
});

// ---------------------------------------------------------------------------
// 2. Runtime Behavioral Checks (Queue synchronous guard, Cross-page Search, Clear Filter, Switch, -352)
// ---------------------------------------------------------------------------

test('isQueueWorkspace filters synchronously in memory without calling /api/videos/search or /api/library/sources', async () => {
  const calls = [];
  const { doc, runtime, cleanup } = createFakeEnvironment({
    workspace: 'queue',
    engineHandler: async (path) => {
      calls.push(path);
      if (path === '/api/desktop/queue') {
        return {
          body: {
            items: [
              { id: 1, video_id: 'BVq1', title: 'Alpha Queue Item', status: 'queued', mode: 'voiceover', channel: 'default' },
              { id: 2, video_id: 'BVq2', title: 'Beta Queue Item', status: 'queued', mode: 'subtitle', channel: 'default' },
            ],
            counts: { queued: 2, running: 0, scheduled: 0 },
          },
        };
      }
      if (path === '/api/library/downloads') return { body: { videos: [] } };
      if (path === '/api/library/collections') return { body: { collections: [] } };
      if (path === '/api/library/series') return { body: { series: [] } };
      return { body: {} };
    },
  });

  try {
    await runtime.ready;
    assert.equal(calls.some((p) => p.includes('/api/library/sources')), false);
    assert.equal(calls.some((p) => p.includes('/api/videos/search')), false);

    const searchInput = doc.getElementById('searchInput');
    searchInput.value = 'Alpha';
    searchInput.dispatchEvent({ type: 'input', target: searchInput });

    // Even after any potential microtasks, queue mode must stay strictly synchronous
    assert.equal(calls.some((p) => p.includes('/api/videos/search')), false);
    const cards = doc.getElementById('videos').querySelectorAll('[data-video-id]');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].getAttribute('data-video-id'), 'BVq1');
  } finally {
    cleanup();
  }
});

test('cross-page search, zero-match empty state, clear filter, dropdown count sync, channel switch, and -352 preservation', async () => {
  const ch1Videos = makeVideos(30);
  const ch2Videos = makeVideos(8, 'Ken B');
  const calls = [];
  let failRefreshWith352 = false;

  const { doc, runtime, cleanup } = createFakeEnvironment({
    workspace: 'sources',
    engineHandler: async (path, options) => {
      const payload = options?.body ? JSON.parse(options.body) : {};
      calls.push({ path, payload });

      if (path.startsWith('/api/library/ui-state/')) return { body: { value: null } };
      if (path === '/api/desktop/queue') return { body: { items: [], counts: {} } };
      if (path === '/api/library/collections') return { body: { collections: [] } };
      if (path === '/api/library/series') return { body: { series: [] } };
      if (path === '/api/library/sources') {
        return {
          body: {
            sources: [
              {
                id: 101,
                name: '果冻卡哇',
                platform: 'bilibili',
                profile_url: 'https://space.bilibili.com/252935647',
                channel_key: 'default',
                video_count: 30,
                cached_count: 30,
                remote_total: 104,
                total_is_exact: true,
                display_total: 104,
              },
              {
                id: 102,
                name: 'Kenh Thu Hai',
                platform: 'bilibili',
                profile_url: 'https://space.bilibili.com/11223344',
                channel_key: 'default',
                video_count: 8,
                cached_count: 8,
                remote_total: 8,
                total_is_exact: true,
                display_total: 8,
              },
            ],
          },
        };
      }
      if (path === '/api/videos') {
        if (payload.url.includes('11223344')) {
          return {
            body: {
              platform: 'bilibili',
              videos: ch2Videos,
              cached_count: 8,
              total: 8,
              total_is_exact: true,
              has_more: false,
              checked_remote: false,
            },
          };
        }
        if (failRefreshWith352 && payload.refresh) {
          return {
            status: 429,
            body: {
              detail: 'Bilibili yêu cầu xác thực chống bot (-352).',
              error_code: 'BILIBILI_RISK_CONTROL',
              upstream_code: -352,
              requires_auth: true,
              retry_after_seconds: 60,
              action_hint: 'Mở space.bilibili.com trong trình duyệt hoặc thử đồng bộ lại sau.',
              cached_available: false,
              cached_count: 0,
            },
          };
        }
        return {
          body: {
            platform: 'bilibili',
            videos: ch1Videos.slice(0, 10),
            cached_count: 30,
            remote_total: 104,
            total: 104,
            total_is_exact: true,
            has_more: true,
            checked_remote: false,
          },
        };
      }
      if (path === '/api/videos/page') {
        const page = Number(payload.page || 1);
        const start = (page - 1) * 10;
        return {
          body: {
            page,
            page_size: 10,
            videos: ch1Videos.slice(start, start + 10),
            from_cache: true,
            total: 104,
            total_is_exact: true,
            has_more: start + 10 < 104,
            cached_count: 30,
          },
        };
      }
      if (path === '/api/videos/search') {
        const q = String(payload.q || '').trim().toLowerCase();
        const matches = ch1Videos.filter((v) => !q || v.title.toLowerCase().includes(q) || v.video_id.toLowerCase().includes(q));
        const totalPages = Math.max(1, Math.ceil(matches.length / 10));
        const page = Math.max(1, Math.min(Number(payload.page || 1), totalPages));
        const start = (page - 1) * 10;
        return {
          body: {
            platform: 'bilibili',
            videos: matches.slice(start, start + 10),
            page,
            page_size: 10,
            matched_total: matches.length,
            total_pages: totalPages,
            cached_count: 30,
            total: 104,
            total_is_exact: true,
            has_more: true,
            search_scope: 'cached',
            unfetched_count: 74,
          },
        };
      }
      return { body: {} };
    },
  });

  try {
    await runtime.ready;

    // Dropdown formats 104 video (đã cache 30) for ch1 and 8 video for ch2
    const savedSelect = doc.getElementById('savedSourceSelect');
    assert.ok(savedSelect, 'savedSourceSelect should exist');
    const optTexts = savedSelect.options.map((o) => o.textContent);
    assert.ok(optTexts.some((t) => t.includes('104') && t.includes('30')), `Expected 104 + 30 in ${JSON.stringify(optTexts)}`);
    assert.ok(optTexts.some((t) => t.includes('8 video')), `Expected 8 video in ${JSON.stringify(optTexts)}`);

    // Load channel 1
    doc.getElementById('sourceUrl').value = 'https://space.bilibili.com/252935647';
    await doc.getElementById('syncSourceBtn').click();
    await new Promise((r) => globalThis.setTimeout(r, 20));
    assert.equal(savedSelect.value, '101');
    assert.match(doc.getElementById('pageInfo').textContent, /Trang 1 \/ 11/);

    // Navigate to Page 2
    const page2Btn = doc.getElementById('bottomPages').querySelector('[data-page="2"]');
    assert.ok(page2Btn, 'Page 2 button should render');
    page2Btn.click();
    await new Promise((r) => globalThis.setTimeout(r, 20));
    assert.match(doc.getElementById('pageInfo').textContent, /Trang 2 \/ 11/);

    // Search "aa" -> calls /api/videos/search with page reset to 1, renders 3 cross-page matches
    const searchInput = doc.getElementById('searchInput');
    searchInput.value = 'aa';
    searchInput.dispatchEvent({ type: 'input', target: searchInput });
    await new Promise((r) => globalThis.setTimeout(r, 260));

    const aaCall = [...calls].reverse().find((c) => c.path === '/api/videos/search');
    assert.ok(aaCall, 'Expected /api/videos/search call');
    assert.equal(aaCall.payload.q, 'aa');
    assert.equal(aaCall.payload.page, 1);
    const cards = doc.getElementById('videos').querySelectorAll('[data-video-id]');
    assert.equal(cards.length, 3);
    assert.doesNotMatch(doc.getElementById('videos').innerHTML, /Không có video phù hợp ở trang này/);

    // Zero-match search -> distinct empty state with Xóa bộ lọc
    searchInput.value = 'zzz_no_match';
    searchInput.dispatchEvent({ type: 'input', target: searchInput });
    await new Promise((r) => globalThis.setTimeout(r, 260));
    assert.match(doc.getElementById('videos').innerHTML, /Xóa bộ lọc/i);
    assert.doesNotMatch(doc.getElementById('videos').innerHTML, /Không có video phù hợp ở trang này/);

    // Clear filter -> restores full page 1 (10 cards, Trang 1 / 11)
    const clearBtn = doc.getElementById('videos').querySelectorAll('button')
      .find((btn) => /Xóa bộ lọc/i.test(btn.textContent))
      || doc.body.querySelectorAll('button')
        .find((btn) => /Xóa bộ lọc/i.test(btn.textContent));
    assert.ok(clearBtn, 'Clear filter button should exist');
    clearBtn.click();
    await new Promise((r) => globalThis.setTimeout(r, 40));
    assert.equal(searchInput.value, '');
    assert.match(doc.getElementById('pageInfo').textContent, /Trang 1 \/ 11/);
    assert.equal(doc.getElementById('videos').querySelectorAll('[data-video-id]').length, 10);

    // -352 failure during refresh preserves cached videos and shows actionable hint
    failRefreshWith352 = true;
    await doc.getElementById('syncSourceBtn').click();
    await new Promise((r) => globalThis.setTimeout(r, 40));
    assert.equal(doc.getElementById('videos').querySelectorAll('[data-video-id]').length, 10);
    assert.match(doc.getElementById('info').textContent + ' ' + doc.body.innerHTML, /352|xác thực|đồng bộ/i);

    // Switch channel via #savedSourceSelect -> resets to channel 2 cleanly
    savedSelect.value = '102';
    savedSelect.dispatchEvent({ type: 'change', target: savedSelect });
    await new Promise((r) => globalThis.setTimeout(r, 40));
    assert.equal(doc.getElementById('videos').querySelectorAll('[data-video-id]').length, 8);
    assert.match(doc.getElementById('pageInfo').textContent, /Trang 1 \/ 1/);
  } finally {
    cleanup();
  }
});
