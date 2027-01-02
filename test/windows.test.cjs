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

const setup = async (workArea = { x: 100, y: 50, width: 1600, height: 900 }) => {
  const opened = [];
  const ipcHandlers = new Map();
  const createdWindows = [];
  const display = { workArea };
  let created;
  let menu;
  let contentNumber = 0;
  class FakeWebContents {
    constructor() {
      this.id = ++contentNumber;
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
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 1000, height: options.height ?? 700 };
      this.minWidth = options.minWidth ?? 0;
      this.minHeight = options.minHeight ?? 0;
      this.fullscreen = false;
      this.maximized = false;
      created = this;
      createdWindows.push(this);
    }
    on(type, listener) { this.listeners.set(type, listener); }
    loadURL(url) { this.loaded = url; return Promise.resolve(); }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    restore() {}
    show() {}
    showInactive() {}
    focus() {}
    maximize() { this.maximized = true; }
    unmaximize() { this.maximized = false; }
    isMaximized() { return this.maximized; }
    isFullScreen() { return this.fullscreen; }
    setFullScreen(flag) { this.fullscreen = flag; if (!flag) this.listeners.get('leave-full-screen')?.(); }
    setMinimumSize(width, height) { this.minWidth = width; this.minHeight = height; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
    close() {}
    destroy() {}
    getBounds() { return { ...this.bounds }; }
    getNormalBounds() { return { ...this.bounds }; }
  }
  const host = {
    paths: { storage: '/tmp/wangcai-windows-test-no-state' },
    openExternal: async (url) => { opened.push(url); },
    browser: {
      BrowserWindow: FakeWindow,
      screen: {
        getPrimaryDisplay: () => display,
        getDisplayMatching: () => display,
      },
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
  return { created, createdWindows, manager, workArea, opened, menu, ipcHandlers, navigate };
};

test('an unfocused run keeps windows fullscreenable on macOS', async () => {
  const { created } = await setup();
  assert.equal(created.options.focusable, process.platform === 'darwin');
});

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
  const trusted = { url: 'wangcai-plugin://plugins/preview/ui.html' };
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'http://token.localhost:1234/scripts/app.sh' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: previewUrl }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'wangcai-core://core/index.html' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'wangcai-plugin://plugins/one/ui.html' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'about:blank' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'mailto:a@b' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'wangcai-plugin://plugins/preview/ui.html' }, url: previewUrl }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: { url: previewUrl }, url: 'http://token.localhost:1234/scripts/app.sh' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'http://token.localhost:1234/scripts/app.sh' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'http://token.localhost:1234/tools/index' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'http://other.localhost:1234/scripts/app.sh' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'http://token.localhost:5678/scripts/app.sh' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'wangcai-core://core/index.html' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'wangcai-plugin://plugins/preview/ui.html' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'wangcai-preview://https//example.com/' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'wangcai-preview://https//example.com/' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: { url: previewUrl }, url: 'wangcai-core://core/index.html' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: { url: previewUrl }, url: 'wangcai-plugin://plugins/one/ui.html' }), true);
  const redirect = (event) => {
    let prevented = false;
    created.webContents.listeners.get('will-redirect')({ preventDefault() { prevented = true; }, ...event });
    return prevented;
  };
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/redirect.sh' }, url: 'http://token.localhost:1234/scripts/target.sh' }), false);
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/redirect.sh' }, url: 'http://other.localhost:1234/scripts/target.sh' }), true);
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/redirect.sh' }, url: 'https://example.com/escape' }), true);
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'http://token.localhost:1234/scripts/redirect.sh' }), true);
  const redirectFrame = { url: 'about:blank' };
  assert.equal(navigate({ isMainFrame: false, frame: redirectFrame, initiator: trusted, url: 'http://token.localhost:1234/scripts/redirect.sh' }), false);
  assert.equal(redirect({ isMainFrame: false, frame: redirectFrame, initiator: trusted, url: 'http://token.localhost:1234/scripts/target.sh' }), false);
  assert.equal(redirect({ isMainFrame: false, frame: redirectFrame, initiator: trusted, url: 'http://other.localhost:1234/scripts/target.sh' }), true);
  assert.equal(redirect({ isMainFrame: false, frame: redirectFrame, initiator: trusted, url: 'http://token.localhost:5678/scripts/target.sh' }), true);
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'wangcai-plugin://plugins/one/ui.html' }), true);
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: 'wangcai-core://core/index.html' }), true);
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: trusted, url: previewUrl }), true);
  assert.equal(redirect({ isMainFrame: false, frame: { url: 'about:blank' }, initiator: { url: previewUrl }, url: 'http://token.localhost:1234/scripts/redirect.sh' }), true);
  assert.equal(redirect({ isMainFrame: true, frame: { url: 'wangcai-core://core/index.html' }, url: 'https://example.com/escape' }), true);
  assert.equal(redirect({ isMainFrame: true, frame: { url: 'wangcai-core://core/index.html' }, url: 'wangcai-core://core/index.html' }), false);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'http://token.localhost:1234/scripts/app.sh' }, url: 'https://example.com/escape' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'wangcai-core://core/index.html' }, url: 'http://token.localhost:1234/scripts/app.sh' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, url: 'http://token.localhost.evil.com:1234/x' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, url: 'http://a.b.localhost:1234/x' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, url: 'http://localhost:1234/x' }), true);
  assert.equal(navigate({ isMainFrame: false, frame: { url: 'about:blank' }, url: 'http://127.0.0.1:1234/x' }), true);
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

test('child windows open at screen positions and move between them', async () => {
  const { manager, createdWindows, workArea } = await setup();
  const openAt = async (id, position) => {
    await manager.open({ id, path: 'index.html', position });
    return createdWindows.at(-1);
  };
  const left = await openAt('left', 'left');
  assert.deepEqual(left.bounds, { x: workArea.x, y: workArea.y, width: 800, height: 900 });
  assert.equal(left.loaded, 'wangcai-core://core/index.html');
  const right = await openAt('right', 'right');
  assert.deepEqual(right.bounds, { x: 900, y: 50, width: 800, height: 900 });
  const fill = await openAt('fill', 'fill');
  assert.deepEqual(fill.bounds, { ...workArea });
  const center = await openAt('center', 'center');
  assert.deepEqual(center.bounds, { x: 410, y: 140, width: 980, height: 720 });

  left.maximized = true;
  manager.place('left', 'right');
  assert.equal(left.maximized, false, 'moving unmaximizes first');
  assert.deepEqual(left.bounds, { x: 900, y: 50, width: 800, height: 900 });
  manager.place('left', 'center');
  assert.deepEqual(left.bounds, { x: 410, y: 140, width: 980, height: 720 });
  left.fullscreen = true;
  manager.place('left', 'fill');
  assert.equal(left.fullscreen, false, 'moving leaves native fullscreen');
  assert.deepEqual(left.bounds, { ...workArea });
  assert.equal(await openAt('plain', undefined).then((win) => win.loaded), 'wangcai-core://core/index.html');
  // A window can be full screen before any enter-full-screen event reaches the manager.
  fill.fullscreen = true;
  assert.equal(manager.fullscreen('fill'), true);
});

test('a small work area lowers the minimum size to fit the position', async () => {
  const workArea = { x: 0, y: 0, width: 1200, height: 400 };
  const { manager, createdWindows } = await setup(workArea);
  const mainWindow = createdWindows.at(-1);
  assert.equal(mainWindow.minWidth, 740);
  assert.equal(mainWindow.minHeight, 460);
  await manager.open({ id: 'child', path: 'index.html', position: 'center' });
  const child = createdWindows.at(-1);
  assert.equal(child.minWidth, 740);
  assert.equal(child.minHeight, 400);
  assert.deepEqual(child.bounds, { x: 110, y: 0, width: 980, height: 400 });
  manager.place('child', 'left');
  assert.equal(child.minWidth, 600);
  assert.equal(child.minHeight, 400);
  assert.deepEqual(child.bounds, { x: 0, y: 0, width: 600, height: 400 });
  manager.place('child', 'center');
  assert.equal(child.minWidth, 740);
  assert.equal(child.minHeight, 400);
});
