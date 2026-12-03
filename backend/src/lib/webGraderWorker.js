'use strict';
/*
 * Runs the checks of one web-project answer. Started by webGrader.js as a separate, locked-down
 * process (no environment variables, no file writes, no child processes) because it executes
 * the student's code. Reads { files, checks } as JSON on stdin and writes { results, logs } to
 * stdout.
 *
 * Every check gets a fresh copy of the project: its own server (server.js) and pages, so one
 * check cannot affect another. A check is a short script written by the admin with helpers
 * such as fill(), click(), text(), exists(), api() and expect().
 */
const { JSDOM, VirtualConsole } = require('jsdom');

const runtime = require(process.argv[2]);
const CHECK_TIMEOUT_MS = 5000;
const SETTLE_LIMIT_MS = 3000;

class CheckFailure extends Error {}

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function createSession(files) {
  const logs = [];
  const calls = [];
  const storage = { local: {}, session: {} };
  const quiet = new VirtualConsole();
  let pending = 0;
  let navigation = null;
  let page = null;
  let pageName = 'index.html';

  const serverDom = new JSDOM('<!doctype html><html><body></body></html>', {
    runScripts: 'outside-only',
    url: 'http://localhost:3000/',
    virtualConsole: quiet,
  });
  serverDom.window.__devorbitHost = { log: (source, level, text) => logs.push({ source, level, text: String(text) }) };
  const server = serverDom.window.eval(runtime.serverSource(files));

  function serverRequest(request) {
    const clean = plain(request);
    const call = { method: clean.method, path: clean.path, query: clean.query || '', body: clean.body, status: null, response: null };
    calls.push(call);
    pending += 1;
    return Promise.resolve(server.handle(clean)).then((response) => {
      const out = plain(response) || { status: 500, headers: {}, body: '' };
      call.status = out.status;
      call.response = out.body;
      pending -= 1;
      return out;
    }, (error) => {
      pending -= 1;
      throw error;
    });
  }

  const bridge = {
    request: serverRequest,
    log: (level, text) => logs.push({ source: 'page', level, text: String(text) }),
    saveStorage: (area, data) => { storage[area] = { ...plain(data) }; },
    navigate: (target) => { navigation = plain(target); },
  };

  async function load(html, name, query = '', hash = '') {
    if (page) {
      try { page.window.close(); } catch { /* already closed */ }
    }
    pageName = name;
    page = new JSDOM(html, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      url: `http://localhost:3000/${name}${query || ''}${hash || ''}`,
      virtualConsole: quiet,
      beforeParse(window) {
        window.__devorbitBridge = bridge;
        window.alert = (message) => logs.push({ source: 'page', level: 'alert', text: String(message) });
        window.confirm = () => true;
        window.prompt = () => '';
        window.scrollTo = () => {};
      },
    });
    await new Promise((resolve) => {
      if (page.window.document.readyState === 'complete') resolve();
      else page.window.addEventListener('load', () => resolve(), { once: true });
    });
    await sleep(0);
  }

  async function open(name = 'index.html', query = '', hash = '') {
    const html = runtime.buildPage(files, name, { query, hash, storage, allowNetwork: false });
    const found = runtime.findFile(files, name);
    await load(html, found ? found.name : name, query, hash);
  }

  async function followNavigation(target) {
    const pages = runtime.pageNames(files).map((name) => name.toLowerCase());
    const path = String(target.page || pageName);
    if (target.method === 'GET' && pages.includes(path.toLowerCase())) {
      await open(path, target.query || '', target.hash || '');
      return;
    }
    const response = await serverRequest({
      method: target.method || 'GET',
      path: `/${path}`,
      query: target.query || '',
      headers: target.contentType ? { 'content-type': target.contentType } : {},
      body: target.body || '',
    });
    const location = response.headers && response.headers.location;
    if (location && response.status >= 300 && response.status < 400) {
      const [locPath, locQuery = ''] = String(location).replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, '').replace(/^\//, '').split('?');
      await followNavigation({ page: locPath || 'index.html', query: locQuery ? `?${locQuery}` : '', method: 'GET' });
      return;
    }
    const body = String(response.body || '');
    const html = /^\s*</.test(body) ? body : `<!doctype html><html><body><pre>${body.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</pre></body></html>`;
    const synthetic = files.concat([{ name: '__response__.html', code: html }]);
    await load(runtime.buildPage(synthetic, '__response__.html', { storage, allowNetwork: false }), path);
  }

  // Waits until the page has no requests in flight and no page change pending.
  async function settle() {
    const started = Date.now();
    await sleep(0);
    while (Date.now() - started < SETTLE_LIMIT_MS) {
      if (navigation) {
        const target = navigation;
        navigation = null;
        await followNavigation(target);
        continue;
      }
      if (pending > 0) { await sleep(5); continue; }
      await sleep(15);
      if (!navigation && pending === 0) return;
    }
  }

  function close() {
    try { if (page) page.window.close(); } catch { /* ignore */ }
    try { serverDom.window.close(); } catch { /* ignore */ }
  }

  return {
    logs, calls, storage, server, open, settle, close,
    get page() { return page; },
    get pageName() { return pageName; },
    serverRequest,
  };
}

function helpers(session, files) {
  const doc = () => session.page.window.document;
  const element = (selector) => {
    const found = doc().querySelector(selector);
    if (!found) throw new CheckFailure(`Nothing on the page matches "${selector}".`);
    return found;
  };
  const clean = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();

  const t = {
    get window() { return session.page.window; },
    get document() { return doc(); },
    $: (selector) => doc().querySelector(selector),
    $$: (selector) => Array.from(doc().querySelectorAll(selector)),
    exists: (selector) => Boolean(doc().querySelector(selector)),
    count: (selector) => doc().querySelectorAll(selector).length,
    text: (selector) => clean(selector ? (doc().querySelector(selector) || {}).textContent : (doc().body || {}).textContent),
    value: (selector) => (doc().querySelector(selector) || {}).value,
    attr: (selector, name) => { const found = doc().querySelector(selector); return found ? found.getAttribute(name) : null; },
    css: (selector, property) => session.page.window.getComputedStyle(element(selector)).getPropertyValue(property),
    visible: (selector) => {
      const found = doc().querySelector(selector);
      if (!found) return false;
      for (let node = found; node && node.nodeType === 1; node = node.parentElement) {
        const style = session.page.window.getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || node.hidden) return false;
      }
      return true;
    },
    async fill(selector, value) {
      const input = element(selector);
      input.focus && input.focus();
      if (input.type === 'checkbox' || input.type === 'radio') input.checked = Boolean(value);
      else input.value = String(value);
      const { Event } = session.page.window;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await session.settle();
    },
    async click(selector) {
      element(selector).click();
      await session.settle();
    },
    async submit(selector = 'form') {
      const form = element(selector);
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new session.page.window.Event('submit', { bubbles: true, cancelable: true }));
      await session.settle();
    },
    async press(selector, key) {
      const target = element(selector);
      const { KeyboardEvent } = session.page.window;
      ['keydown', 'keypress', 'keyup'].forEach((type) => target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true })));
      await session.settle();
    },
    async open(name = 'index.html') {
      const [pageName, query = ''] = String(name).replace(/^\//, '').split('?');
      await session.open(pageName, query ? `?${query}` : '');
      await session.settle();
    },
    async wait(ms = 100) { await sleep(Math.min(Number(ms) || 0, 2000)); await session.settle(); },
    async waitFor(test, ms = 2000) {
      const started = Date.now();
      const check = () => (typeof test === 'function' ? test() : Boolean(doc().querySelector(test)));
      while (Date.now() - started < Math.min(ms, 3000)) {
        if (check()) return true;
        await sleep(20);
        await session.settle();
      }
      return check();
    },
    async api(method, path, body, headers = {}) {
      const [route, query = ''] = String(path).split('?');
      const response = await session.serverRequest({
        method: String(method).toUpperCase(),
        path: route.startsWith('/') ? route : `/${route}`,
        query: query ? `?${query}` : '',
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body)),
      });
      let data = response.body;
      try { data = JSON.parse(response.body); } catch { /* not JSON */ }
      return { status: response.status, body: data, headers: response.headers || {} };
    },
    page: () => session.pageName,
    get storage() { return session.storage; },
    get calls() { return session.calls; },
    get logs() { return session.logs; },
    get errors() { return session.logs.filter((entry) => entry.level === 'error').map((entry) => entry.text); },
    get alerts() { return session.logs.filter((entry) => entry.level === 'alert').map((entry) => entry.text); },
    file: (name) => { const found = runtime.findFile(files, name); return found ? found.code : ''; },
    hasServer: () => Boolean(runtime.serverEntry(files)),
    expect(condition, message = 'Check failed') {
      if (!condition) throw new CheckFailure(message);
    },
  };
  return t;
}

async function runCheck(files, check) {
  const session = createSession(files);
  try {
    await session.open('index.html');
    await session.settle();
    const t = helpers(session, files);
    const body = `with (t) {\n${String(check.script || '')}\n}`;
    const fn = new AsyncFunction('t', body);
    let timer;
    const outcome = await Promise.race([
      fn(t).then(() => ({ status: 'pass' })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'fail', message: 'This check took too long (over 5 seconds).' }), CHECK_TIMEOUT_MS); }),
    ]).catch((error) => ({
      status: 'fail',
      message: error instanceof CheckFailure ? error.message : `Error while checking: ${error && error.message ? error.message : String(error)}`,
    }));
    clearTimeout(timer);
    return outcome;
  } catch (error) {
    return { status: 'fail', message: `Your project could not be loaded: ${error && error.message ? error.message : String(error)}` };
  } finally {
    session.close();
  }
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const payload = JSON.parse(input || '{}');
  const files = runtime.normalizeFiles(payload.files);
  const checks = Array.isArray(payload.checks) ? payload.checks : [];

  const results = [];
  for (const check of checks) {
    const outcome = await runCheck(files, check);
    results.push({
      id: String(check.id || ''),
      label: String(check.label || 'Check'),
      points: Math.max(0, Number(check.points) || 0),
      status: outcome.status,
      message: outcome.message || null,
    });
  }

  // One extra load of the project, only to collect console output for the student.
  let logs = [];
  try {
    const session = createSession(files);
    await session.open('index.html');
    await session.settle();
    logs = session.logs.slice(0, 50);
    session.close();
  } catch { /* logs are optional */ }

  process.stdout.write(JSON.stringify({ results, logs }));
  process.exit(0);
}

main().catch((error) => {
  process.stdout.write(JSON.stringify({ error: error && error.message ? error.message : String(error) }));
  process.exit(1);
});
