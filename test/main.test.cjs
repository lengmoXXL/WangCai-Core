const assert = require('node:assert/strict');
const { test } = require('node:test');
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { wangcaiApp, withHome } = require('@lengmoxxl/wangcai-testkit');
const { activate } = require('../dist/main.cjs');
const { plugin } = require('./plugin.cjs');

const uiTopic = (id, topic) => `\u001fui:${id}:${topic}`;

function startCore(home, plugins = [], options = {}) {
  return activate({
    paths: { storage: join(home, '.local/share/wangcai') },
    sources: wangcaiApp(), version: 'test', config: { network: {} },
    protocol: { handle() {} },
    plugins: async () => plugins,
    send() {},
    ...options,
  });
}

test('startup migrates legacy tabs and preserves groups already in the current directory', () =>
  withHome('wangcai-state', {}, async ({ home }) => {
    const storage = join(home, '.local/share/wangcai');
    const current = join(storage, 'data/core');
    mkdirSync(current, { recursive: true });
    const tabs = [{ plugin: 'files', id: 'directory', workspaceId: 'w' }];
    const groups = [{ id: 'g', name: '工作', workspaces: ['w'] }];
    writeFileSync(join(storage, 'tabs.json'), JSON.stringify(tabs));
    writeFileSync(join(storage, 'groups.json'), '[]');
    writeFileSync(join(current, 'groups.json'), JSON.stringify(groups));
    const core = await startCore(home);
    assert.deepEqual(core.dispatch('tabs'), tabs);
    assert.deepEqual(core.dispatch('groups'), groups);
    assert.equal(existsSync(join(storage, 'tabs.json')), false);
    assert.equal(readFileSync(join(storage, 'groups.json'), 'utf8'), '[]');
    core.dispatch('save-tabs', []);
    assert.deepEqual(JSON.parse(readFileSync(join(current, 'tabs.json'), 'utf8')), []);
    assert.equal(existsSync(join(current, 'tabs.json.tmp')), false);
    await core.dispose();
  }));

test('ui publish stays on the plugin topic even when its name matches a workspace event', () =>
  withHome('wangcai-ui-topic', {}, async ({ home }) => {
    const entry = plugin('workspace', { 'main.cjs': `exports.activate = ({ ui }) => { ui.publish('active', { marker: 'ui' }); };` });
    const sent = [];
    const core = await startCore(home, [entry], { send(...args) { sent.push(args); } });
    await core.dispatch('plugins');
    assert.deepEqual(sent, [[uiTopic('workspace', 'active'), { marker: 'ui' }, undefined]]);
    await core.dispose();
  }));

test('main global and window subscriptions stay on their own channels', () =>
  withHome('wangcai-main-channels', {}, async ({ home }) => {
    const entry = plugin('channels', { 'main.cjs': `exports.activate = ({ global, window, ui }) => {
  const events = [];
  global.subscribe('probe', (data) => events.push('global:' + data));
  window.subscribe('probe', (data) => events.push('window:' + data));
  ui.handle('publish-window', () => window.publish('probe', 'w'));
  ui.handle('publish-global', () => global.publish('probe', 'g'));
  ui.handle('publish-ui', () => ui.publish('probe', 'u'));
  ui.handle('events', () => events);
};` });
    const core = await startCore(home, [entry]);
    await core.dispatch('plugins');
    await core.dispatch('request', 'channels', 'publish-window');
    await core.dispatch('request', 'channels', 'publish-global');
    await core.dispatch('request', 'channels', 'publish-ui');
    assert.deepEqual(await core.dispatch('request', 'channels', 'events'), ['window:w', 'global:g']);
    await core.dispose();
  }));

test('requests during an update wait for cleanup and leave the new plugin keys active', () => withHome('wangcai-reload', {}, async ({ home }) => {
  const entry = plugin('reload', { 'main.cjs': `
exports.keys = { g: { event: 'go' } };
exports.activate = ({ ui, global }) => {
  let cleanup;
  ui.publish('started');
  ui.handle('hold', (pending) => { cleanup = pending; });
  ui.handle('publishLater', (later) => later.then(() => global.publish('old')));
  return async () => {
    ui.publish('stopping');
    await cleanup;
    ui.publish('stopped');
  };
};
` });
  const events = [];
  const stopping = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const later = Promise.withResolvers();
  const core = await startCore(home, [entry], {
    install: async () => true,
    reload: () => events.push('reload'),
    send(topic) {
      events.push(topic);
      if (topic === uiTopic('reload', 'stopping')) stopping.resolve();
    },
  });
  await core.dispatch('request', 'reload', 'hold', resume.promise);
  const lateMessage = core.dispatch('request', 'reload', 'publishLater', later.promise);
  const update = core.dispatch('install', ['reload']);
  await stopping.promise;
  const next = core.dispatch('plugins');
  await new Promise(resolve => setImmediate(resolve));
  resume.resolve();
  await Promise.all([update, next]);
  later.resolve();
  await lateMessage;
  assert.deepEqual(events, [uiTopic('reload', 'started'), uiTopic('reload', 'stopping'), uiTopic('reload', 'stopped'), 'reload', uiTopic('reload', 'started')]);
  assert.equal(core.dispatch('keymap').bindings.filter(item => item.id === 'reload/g').length, 1);
  await Promise.all([core.dispose(), core.dispose()]);
  assert.deepEqual(events.slice(5), [uiTopic('reload', 'stopping'), uiTopic('reload', 'stopped')]);
}));

test('a plugin that fails after activation cleans up without leaving methods or subscriptions', () => withHome('wangcai-invalid-keys', {}, async ({ home }) => {
  const entry = plugin('broken', { 'main.cjs': `
Object.defineProperty(exports, 'keys', { get() { throw new Error('invalid keys'); } });
exports.activate = ({ global, ui }) => {
  global.subscribe('ping', () => ui.publish('pong'));
  ui.handle('answer', () => true);
  return () => ui.publish('stopped');
};
` });
  const events = [];
  const core = await startCore(home, [entry], {
    send(topic) { if (topic === uiTopic('broken', 'stopped')) events.push(topic); },
  });
  const [broken] = await core.dispatch('plugins');
  assert.equal(broken.error, 'invalid keys');
  await assert.rejects(core.dispatch('request', 'broken', 'answer'), /Unknown plugin method/);
  await core.dispatch('publish', 'ping');
  await core.dispose();
  assert.deepEqual(events, [uiTopic('broken', 'stopped')]);
}));
