const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const { resolve } = require('node:path');
const { previewUrl } = require('@lengmoxxl/sdk/bridge');

const { outputFiles: [{ text: code }] } = buildSync({
  entryPoints: [resolve(__dirname, '../main/windows.ts')], bundle: true, platform: 'node', format: 'cjs', write: false,
});
const windows = { exports: {} };
new Function('require', 'module', 'exports', code)(require, windows, windows.exports);
const { createWindowManager } = windows.exports;

const setup = async () => {
  const opened = [];
  const ipcHandlers = new Map();
  let created;
  let menu;
  class FakeWebContents {
    constructor() {
      this.id = 1;
      this.listeners = new Map();
      this.copied = 0;
    }
    send() {}
    reload() {}
    copy() { this.copied += 1; }
    paste() {}
    selectAll() {}
    on(type, listener) { this.listeners.set(type, listener); }
    setWindowOpenHandler(handler) { this.openHandler = handler; }
  }
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.listeners = new Map();
      this.webContents = new FakeWebContents();
      created = this;
    }
    on(type, listener) { this.listeners.set(type, listener); }
    loadURL(url) { this.loaded = url; return Promise.resolve(); }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    restore() {}
    show() {}
    showInactive() {}
    focus() {}
    maximize() {}
    isMaximized() { return false; }
    close() {}
    destroy() {}
    getBounds() { return { x: 0, y: 0, width: 1000, height: 700 }; }
    getNormalBounds() { return { x: 0, y: 0, width: 1000, height: 700 }; }
  }
  const host = {
    paths: { storage: '/tmp/wangcai-windows-test-no-state' },
    openExternal: async (url) => { opened.push(url); },
    browser: {
      BrowserWindow: FakeWindow,
      Menu: {
        buildFromTemplate: (template) => template,
        setApplicationMenu: (value) => { menu = value; },
      },
      ipcMain: { handle: (channel, listener) => { ipcHandlers.set(channel, listener); } },
      preload: '/preload.js',
      unfocused: true,
    },
  };
  const manager = createWindowManager({
    host, background: '#191a1b', dispatch() {}, closed() {}, beforeCloseMain: async () => {},
  });
  await manager.createMain();
  const navigate = (event) => {
    let prevented = false;
    created.webContents.listeners.get('will-frame-navigate')({ preventDefault() { prevented = true; }, ...event });
    return prevented;
  };
  return { created, opened, menu, ipcHandlers, navigate };
};

test('preview frame navigation opens http links externally and blocks every other navigation', async () => {
  const { created, opened, menu, ipcHandlers, navigate } = await setup();
  assert.equal(created.loaded, 'wangcai-core://core/index.html');
  assert.ok(menu);
  assert.ok(ipcHandlers.has('wangcai:invoke'));

  assert.equal(navigate({ isMainFrame: false, frame: { url: previewUrl }, url: 'https://example.com/a?b=1#c' }), true);
  assert.deepEqual(opened, ['https://example.com/a?b=1#c']);
  assert.equal(navigate({ isMainFrame: false, frame: { url: previewUrl }, url: 'http://example.com:8080/x' }), true);
  assert.deepEqual(opened.at(-1), 'http://example.com:8080/x');

  assert.equal(navigate({ isMainFrame: false, frame: { url: previewUrl }, url: 'wangcai-preview://https//example.com/a' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: previewUrl }, url: 'wangcai-preview://preview/next.html' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: previewUrl }, url: 'mailto:a@b' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: previewUrl }, url: previewUrl }), true);
  assert.equal(opened.length, 2);
  assert.equal(navigate({ isMainFrame: true, frame: { url: previewUrl }, url: 'https://example.com/' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'wangcai-core://core/index.html' }, url: 'https://example.com/' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'wangcai-core://core/index.html' }, url: 'wangcai-plugin://plugins/one/ui.html' }), false);
  assert.equal(opened.length, 2);

  let prevented = false;
  created.webContents.listeners.get('will-navigate')({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);

  assert.deepEqual(created.webContents.openHandler({ url: 'https://example.com/popup' }), { action: 'deny' });
  assert.deepEqual(created.webContents.openHandler({ url: 'wangcai-preview://preview/next.html' }), { action: 'deny' });
  assert.deepEqual(opened, ['https://example.com/a?b=1#c', 'http://example.com:8080/x', 'https://example.com/popup']);

  let keyPrevented = false;
  created.webContents.listeners.get('before-input-event')({ preventDefault() { keyPrevented = true; } }, { meta: true, control: false, alt: false, type: 'keyDown', key: 'c' });
  assert.equal(keyPrevented, true);
  assert.equal(created.webContents.copied, 1);
});
