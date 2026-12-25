const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { buildSync } = require('esbuild');
const { resolve } = require('node:path');

const { outputFiles: [{ text: code }] } = buildSync({
  entryPoints: [resolve(__dirname, '../main/protocols.ts')], bundle: true, platform: 'node', format: 'cjs', write: false,
});
const protocols = { exports: {} };
new Function('require', 'module', 'exports', code)(require, protocols, protocols.exports);
const { externalTarget, registerCoreProtocol, registerProtocols } = protocols.exports;

const load = (openExternal) => {
  const handlers = new Map();
  const fetched = [];
  return {
    handlers,
    fetched,
    host: {
      protocol: { handle(scheme, handler) { handlers.set(scheme, handler); } },
      fetch: async (url) => { fetched.push(url); return new Response('ok'); },
      openExternal: openExternal ?? (async () => {}),
    },
  };
};

test('the preview scheme serves its wrapper document and nothing else', async () => {
  const { handlers, host } = load();
  registerProtocols(host, async () => undefined);
  const handler = handlers.get('wangcai-preview');
  const page = await handler({ url: 'wangcai-preview://preview/' });
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  const html = await page.text();
  assert.match(html, /parent\.postMessage\('wangcai-preview', '\*'\)/);
  assert.match(html, /html::-webkit-scrollbar/, 'the frame carries Core scrollbar rules');
  assert.equal((await handler({ url: 'wangcai-preview://preview/next.html' })).status, 404);
});

test('a wrapped http address opens externally and 204 keeps the preview document', async () => {
  const opened = [];
  const { handlers, host } = load(async (url) => { opened.push(url); });
  registerProtocols(host, async () => undefined);
  const handler = handlers.get('wangcai-preview');
  const response = await handler({ url: 'wangcai-preview://https//example.com/a?b=1#c' });
  assert.equal(response.status, 204);
  assert.equal(await response.text(), '');
  assert.deepEqual(opened, ['https://example.com/a?b=1#c']);
  await handler({ url: 'wangcai-preview://http//example.com:8080/x' });
  assert.deepEqual(opened.at(-1), 'http://example.com:8080/x');
  assert.equal((await handler({ url: 'wangcai-preview://file//etc/passwd' })).status, 404);
  assert.equal(opened.length, 2);
  assert.equal(externalTarget('wangcai-preview://https//example.com/a').href, 'https://example.com/a');
  assert.equal(externalTarget('wangcai-preview://file///etc/passwd'), undefined);
});

test('a failed browser launch still keeps the preview document', async () => {
  const { handlers, host } = load(async () => { throw new Error('no browser'); });
  registerProtocols(host, async () => undefined);
  const response = await handlers.get('wangcai-preview')({ url: 'wangcai-preview://https//example.com/' });
  assert.equal(response.status, 204);
});

test('the preview wrapper lets http link clicks start navigation and keeps other links from leaving the document', async () => {
  const { handlers, host } = load();
  registerProtocols(host, async () => undefined);
  const html = await (await handlers.get('wangcai-preview')({ url: 'wangcai-preview://preview/' })).text();
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const listeners = new Map();
  const add = (type, fn) => {
    const list = listeners.get(type) ?? [];
    list.push(fn);
    listeners.set(type, list);
  };
  const writes = [];
  const document = {
    baseURI: 'wangcai-preview://preview/',
    open() { listeners.delete('click'); },
    write(data) { writes.push({ data, clicks: (listeners.get('click') ?? []).length }); },
    close() {},
    addEventListener() {},
    createElement() { return {}; },
    head: { prepend() {} },
  };
  const messages = [];
  const parent = { postMessage(data) { messages.push(data); } };
  const location = { href: 'wangcai-preview://preview/' };
  new Function('addEventListener', 'document', 'parent', 'location', script)(add, document, parent, location);
  messages.length = 0;
  listeners.get('message').at(-1)({ data: '<p>hi</p>' });
  assert.equal(writes[0].data, '<p>hi</p>');
  assert.ok(writes[0].clicks > 0, 'the click listener is installed before the page content is written');

  const click = listeners.get('click').at(-1);
  const press = (raw, tagName = 'A', xlink = false) => {
    const node = {
      tagName,
      attributes: xlink ? { 'xlink:href': raw } : { href: raw },
      getAttribute(name) { return this.attributes[name] ?? null; },
      getAttributeNS(_namespace, name) { return this.attributes[`xlink:${name}`] ?? null; },
    };
    let prevented = false;
    click({ composedPath: () => [node], preventDefault() { prevented = true; } });
    return prevented;
  };

  assert.equal(press(' https://example.com/a?b=1#c '), true);
  assert.equal(location.href, 'wangcai-preview://https://example.com/a?b=1#c');
  location.href = 'wangcai-preview://preview/';
  assert.equal(press('http://example.com:8080/x', 'AREA'), true);
  assert.equal(location.href, 'wangcai-preview://http://example.com:8080/x');
  location.href = 'wangcai-preview://preview/';
  for (const href of ['next.html', '../other.html', '/abs.html', 'mailto:a@b', '', '//example.com']) {
    assert.equal(press(href), true, href);
    assert.equal(location.href, 'wangcai-preview://preview/', href);
  }
  assert.equal(press('#bottom'), false);
  assert.equal(press(' https://example.com/a ', 'a', true), true);
  assert.equal(location.href, 'wangcai-preview://https://example.com/a');
  assert.deepEqual(messages, []);
});

test('the Core page keeps the strict frame-src CSP', () => {
  const html = readFileSync(resolve(__dirname, '../ui/index.html'), 'utf8');
  assert.match(html, /frame-src 'self' wangcai-preview:;/);
});

test('the core scheme serves its bundle and rejects paths outside it', async () => {
  const { handlers, fetched, host } = load();
  registerCoreProtocol(host, '/srv/core/ui');
  const handler = handlers.get('wangcai-core');
  assert.equal((await handler({ url: 'wangcai-core://core/' })).status, 200);
  assert.equal((await handler({ url: 'wangcai-core://core/app.js' })).status, 200);
  assert.equal((await handler({ url: 'wangcai-core://core/%2e%2e%2fsecret' })).status, 404);
  assert.equal((await handler({ url: 'wangcai-core://core/..%2fsecret' })).status, 404);
  assert.deepEqual(fetched, ['file:///srv/core/ui/index.html', 'file:///srv/core/ui/app.js']);
});
