const { test } = require('node:test');
const assert = require('node:assert/strict');
const { until, withHome, withWindow } = require('@lengmoxxl/wangcai-testkit');
const { inFront, keysIn, mockWorkspace, mockWorkspaceRow, openView, plugin, untilTabs, viewPlugin, watch, workspacePage, workspaces } = require('./core-ui.cjs');

test('every registered plugin has one permanent tab shared by all workspaces', { timeout: 180000 }, () => {
  const view = (id, title) => plugin(id, { 'ui.js': `
export const title = ${JSON.stringify(title)};
export function mount() {}
export function open({ host }, record) {
  if (record) throw new Error('a default tab is opened without a record');
  host.tabs({ id: ${JSON.stringify(id)}, title: ${JSON.stringify(title)}, mount(panel) {
    const input = document.createElement('input');
    input.value = location.hash || 'default';
    panel.append(input);
    return { dispose() { window.disposed = [...(window.disposed ?? []), ${JSON.stringify(id)}]; } };
  } });
}
` });
  const lists = {
    workspaces: [mockWorkspace({ rows: ['w1', 'w2'].map(mockWorkspaceRow) })],
    tabs: [view('files', '文件'), view('terminal', '终端')],
  };
  return withWindow('wangcai-permanent-tabs', lists, async ({ page, errors }) => {
    await inFront(page, 'w1');
    await untilTabs(page, ['文件', '终端'], 'all plugin tabs appear without opening them');
    assert.equal(await page.getByRole('button', { name: '新建侧栏标签页' }).count(), 0);
    assert.equal(await page.locator('.close-tab').count(), 0);
    const panel = page.locator('.sidebar-panel:visible');
    await panel.locator('input').fill('kept-w1');

    await page.locator('.workspace[data-workspace=w2]').click();
    await inFront(page, 'w2');
    await untilTabs(page, ['文件', '终端'], 'the shared tabs stay while the second workspace content opens');
    await panel.locator('input').fill('kept-w2');
    await page.locator('.workspace[data-workspace=w1]').click();
    await inFront(page, 'w1');
    await untilTabs(page, ['文件', '终端'], 'the shared tabs stay when switching back');
    assert.equal(await panel.locator('input').inputValue(), 'kept-w1');

    await workspaces(page, 1);
    await page.locator('.workspace[data-workspace=w3]').waitFor();
    await inFront(page, 'w3');
    await untilTabs(page, ['文件', '终端'], 'a new workspace shows the same shared tabs');
    assert.equal(await panel.locator('input').inputValue(), 'default');
    assert.deepEqual(errors, []);
  });
});

test('each workspace remembers its own selected tab without affecting the others', { timeout: 180000 }, () => {
  const view = (id, title) => plugin(id, { 'ui.js': `
export const title = ${JSON.stringify(title)};
export function mount() {}
export function open({ host }) {
  host.tabs({ id: ${JSON.stringify(id)}, title: ${JSON.stringify(title)}, mount(panel) {
    panel.append(document.createElement('input'));
    return { dispose() {} };
  } });
}
` });
  return withWindow('wangcai-shared-strip', {
    workspaces: [mockWorkspace({ rows: ['w1', 'w2'].map(mockWorkspaceRow) })],
    tabs: [view('one', '一'), view('two', '二')],
  }, async ({ page, errors }) => {
    await inFront(page, 'w1');
    await untilTabs(page, ['一', '二']);
    // The first workspace selects the second tab.
    await openView(page, '二');
    const input = page.locator('.sidebar-panel:visible input');
    await input.fill('w1');
    await page.evaluate(() => {
      window.tabNodes = [...document.querySelectorAll('.sidebar-tab')];
      window.tabButtons = [...document.querySelectorAll('.sidebar-tab [role=tab]')];
    });

    const stableStrip = () => page.evaluate(() => {
      const tabs = [...document.querySelectorAll('.sidebar-tab')];
      const buttons = [...document.querySelectorAll('.sidebar-tab [role=tab]')];
      return {
        sameTabs: tabs.length === window.tabNodes.length && tabs.every((tab, at) => tab === window.tabNodes[at]),
        sameButtons: buttons.length === window.tabButtons.length && buttons.every((button, at) => button === window.tabButtons[at]),
        names: buttons.map((button) => button.textContent),
        selected: buttons.map((button) => button.getAttribute('aria-selected')),
      };
    });

    const tab = (name) => page.getByRole('tab', { name, exact: true });
    await page.locator('.workspace[data-workspace=w2]').click();
    await inFront(page, 'w2');
    // A fresh workspace starts on its first tab, not on the one w1 chose.
    await until(async () => (await input.inputValue()) === '');
    assert.deepEqual(await stableStrip(), {
      sameTabs: true, sameButtons: true, names: ['一', '二'], selected: ['true', 'false'],
    }, 'the second workspace reuses the tabs but keeps its own selection');
    await input.fill('w2');
    await tab('二').click();
    await tab('一').click();
    await until(async () => (await input.inputValue()) === 'w2');

    // Switching tabs in w2 leaves w1 on its own tab.
    await page.locator('.workspace[data-workspace=w1]').click();
    await inFront(page, 'w1');
    await until(async () => (await input.inputValue()) === 'w1');
    assert.deepEqual(await stableStrip(), {
      sameTabs: true, sameButtons: true, names: ['一', '二'], selected: ['false', 'true'],
    }, 'switching back restores the first workspace selection');
    await tab('一').click();
    await input.fill('w1-one');
    await page.locator('.workspace[data-workspace=w2]').click();
    await inFront(page, 'w2');
    await until(async () => (await input.inputValue()) === 'w2');
    assert.deepEqual(await stableStrip(), {
      sameTabs: true, sameButtons: true, names: ['一', '二'], selected: ['true', 'false'],
    }, 'changing w1 selection does not move the second workspace');
    assert.deepEqual(errors, []);
  });
});

test('the sidebar tab selected in each workspace survives a restart', { timeout: 180000 }, () => {
  const lists = {
    workspaces: [mockWorkspace({ rows: ['w1', 'w2'].map(mockWorkspaceRow) })],
    tabs: [viewPlugin('one', '一'), viewPlugin('two', '二')],
  };
  return withHome('wangcai-tab-selection-restart', lists, async ({ open }) => {
    let { page, close } = await open();
    const errors = watch(page);
    const selected = (name) => page.getByRole('tab', { name, exact: true }).getAttribute('aria-selected');
    await inFront(page, 'w1');
    await untilTabs(page, ['一', '二']);
    await openView(page, '二');
    await until(async () => (await selected('二')) === 'true');
    await until(async () => (await page.evaluate(() => window.wangcai.call('selected-tabs'))).w1 === 'two');
    await close();

    ({ page, close } = await open());
    watch(page, errors);
    await inFront(page, 'w1');
    await untilTabs(page, ['一', '二']);
    await until(async () => (await selected('二')) === 'true');
    assert.equal(await page.locator('.sidebar-panel[data-plugin=two]:visible').count(), 1, 'the saved tab is the one shown');
    await page.locator('.workspace[data-workspace=w2]').click();
    await inFront(page, 'w2');
    await until(async () => (await selected('一')) === 'true');
    assert.equal(await page.locator('.sidebar-panel[data-plugin=one]:visible').count(), 1, 'a workspace without a saved tab still starts on its first tab');
    assert.deepEqual(errors, []);
    await close();
  });
});

test('a workspace keeps its first tab when its open finishes after switching away', { timeout: 180000 }, () => {
  const view = plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export async function open({ host }) {
  const n = ++calls;
  if (n === 2) await new Promise(resolve => { window.release = resolve; });
  host.tabs({ id: 'slow', title: '慢', mount(panel) {
    const input = document.createElement('input');
    panel.append(input);
    return { dispose() {} };
  } });
}
` });
  return withWindow('wangcai-background-open-selection', {
    workspaces: [mockWorkspace({ rows: ['w1', 'w2'].map(mockWorkspaceRow) })],
    tabs: [view],
  }, async ({ page, errors }) => {
    await inFront(page, 'w1');
    await untilTabs(page, ['慢']);
    await page.locator('.workspace[data-workspace=w2]').click();
    await inFront(page, 'w2');
    await page.waitForFunction(() => typeof window.release === 'function');
    // Leave w2 before its default tab has opened, then let it arrive in the background.
    await page.locator('.workspace[data-workspace=w1]').click();
    await inFront(page, 'w1');
    await page.evaluate(() => window.release());
    await until(async () => (await page.locator('.sidebar-panel[data-plugin=slow]').count()) === 2);
    await page.locator('.workspace[data-workspace=w2]').click();
    await inFront(page, 'w2');
    await until(async () => (await page.locator('.sidebar-panel[data-plugin=slow]:visible input').count()) === 1);
    assert.deepEqual(errors, []);
  });
});

test('a late content open for the selected tab does not steal focus from the workspace page', { timeout: 180000 }, () => {
  const view = plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export async function open({ host }) {
  const n = ++calls;
  if (n === 2) await new Promise(resolve => { window.release = resolve; });
  host.tabs({ id: 'slow', title: '慢', mount(panel) {
    const input = document.createElement('input');
    panel.append(input);
    return { onSelect: () => input.focus(), dispose() {} };
  } });
}
` });
  return withWindow('wangcai-late-open-focus', {
    workspaces: [mockWorkspace({ rows: ['w1', 'w2'].map(mockWorkspaceRow), ui: workspacePage })],
    tabs: [view],
  }, async ({ page, errors }) => {
    await inFront(page, 'w1');
    await untilTabs(page, ['慢']);
    await page.locator('.workspace[data-workspace=w2]').click();
    await inFront(page, 'w2');
    // The switch hands the keys to the workspace page, and the reader is typing there.
    await keysIn(page, 'workspace');
    await page.keyboard.type('x');
    await page.waitForFunction(() => typeof window.release === 'function');
    await page.evaluate(() => window.release());
    await until(async () => (await page.locator('.sidebar-panel[data-plugin=slow]:visible input').count()) === 1);
    // The content mounted, but the keys stay with the field the reader is typing in.
    await keysIn(page, 'workspace');
    assert.equal(await page.locator('.desktop-main [data-plugin=workspace] input').inputValue(), 'x');
    assert.deepEqual(errors, []);
  });
});

test('plugin keys still bring their permanent tab to the front', { timeout: 180000 }, () => withWindow('wangcai-permanent-keys', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [
    viewPlugin('files', '文件'),
    viewPlugin('git', 'Git', { keys: { '<leader>g': { global: true, event: 'core:show-view', data: { plugin: 'git' } } } }),
  ],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await untilTabs(page, ['文件', 'Git'], 'both tabs are drawn from the start');
  await page.keyboard.press('Control+Space');
  await page.keyboard.press('g');
  await page.getByRole('tab', { name: 'Git', exact: true }).waitFor();
  await until(() => page.locator('.sidebar-panel[data-plugin=git]').isVisible());
  assert.deepEqual(errors, []);
}));

test('a plugin open failure is reported without taking the other tabs away', { timeout: 180000 }, () => withWindow('wangcai-permanent-fail', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [
    plugin('broken', { 'ui.js': `
export const title = '坏的';
export function mount() {}
export function open() { throw new Error('cannot open'); }
` }),
    viewPlugin('files', '文件'),
  ],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await untilTabs(page, ['文件'], 'the plugin that can open keeps its tab');
  await page.locator('.notification.error', { hasText: 'cannot open' }).waitFor();
  assert.deepEqual(errors, []);
}));

test('closing a workspace with a pending open cleans it up instead of leaving a ghost tab', { timeout: 180000 }, () => withWindow('wangcai-permanent-close-pending', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '探针';
export function mount() {}
export async function open({ host }) {
  const n = ++calls;
  window.events = [...(window.events ?? []), 'open:' + n];
  await new Promise(resolve => { (window.releases ??= []).push(resolve); });
  host.tabs({ id: 'slow', title: '探针', onClose() {
    window.events.push('close:' + n);
  }, mount(panel) {
    window.events.push('mount:' + n);
    const input = document.createElement('input');
    panel.append(input);
    return { dispose() { window.events.push('dispose:' + n); } };
  } });
}
` })],
}, async ({ page, errors }) => {
  await page.waitForFunction(() => window.releases?.length === 1);
  await page.locator('.workspace[data-workspace=w1]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭工作区', exact: true }).click();
  await page.locator('.workspace[data-workspace=w1]').waitFor({ state: 'detached' });
  await page.evaluate(() => { window.releases.splice(0).forEach((release) => release()); });
  await until(async () => {
    const events = await page.evaluate(() => window.events);
    return events.includes('close:1') && events.includes('dispose:1');
  });
  assert.equal(await page.locator('.sidebar-tab').count(), 0);
  assert.equal(await page.locator('.sidebar-right').isVisible(), false);
  const records = await page.evaluate(() => window.wangcai.call('tabs'));
  assert.deepEqual(records, []);
  assert.deepEqual(errors, []);
}));

test('a fresh workspace report retries a plugin that declined to open earlier', { timeout: 180000 }, () => withWindow('wangcai-permanent-retry-report', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('late', { 'ui.js': `
let calls = 0;
export const title = '晚到';
export function mount() {}
export function open({ host }) {
  const n = ++calls;
  window.calls = [...(window.calls ?? []), n];
  if (n === 1) return;
  host.tabs({ id: 'late', title: '晚到', mount(panel) {
    panel.append(document.createElement('input'));
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => window.calls?.length === 1);
  assert.equal(await page.locator('.sidebar-tab').count(), 0);
  await page.evaluate(() => window.wangcai.call('publish', 'workspace:active', {
    machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId: 'w1', name: '~',
  }));
  await untilTabs(page, ['晚到'], 'the fresh report retries the default open');
  assert.deepEqual(await page.evaluate(() => window.calls), [1, 2]);
  assert.deepEqual(errors, []);
}));

test('a late open from a closed workspace cannot overwrite a reused workspace id', { timeout: 180000 }, () => withWindow('wangcai-permanent-reused-id', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '探针';
export function mount() {}
export function open({ host }) {
  const n = ++calls;
  window.calls = [...(window.calls ?? []), n];
  window.events = [...(window.events ?? []), 'open:' + n];
  const register = (value) => host.tabs({ id: 'slow', title: '探针', onClose() {
    window.events = [...window.events, 'close:' + n];
  }, mount(panel) {
    window.events = [...window.events, 'mount:' + n];
    const input = document.createElement('input');
    input.value = value;
    panel.append(input);
    return { dispose() { window.events = [...window.events, 'dispose:' + n]; } };
  } });
  if (n === 1) return new Promise(resolve => {
    window.releaseFirst = () => { register('call 1'); resolve(); };
  });
  register('call ' + n);
}
` })],
}, async ({ page, errors }) => {
  await page.waitForFunction(() => typeof window.releaseFirst === 'function');
  await page.locator('.workspace[data-workspace=w1]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭工作区', exact: true }).click();
  await page.locator('.workspace[data-workspace=w1]').waitFor({ state: 'detached' });
  await workspaces(page, 1);
  await page.locator('.workspace[aria-selected=true][data-workspace=w1]').waitFor();
  await untilTabs(page, ['探针']);
  await until(async () => (await page.locator('.sidebar-panel:visible input').inputValue()) === 'call 2');
  await page.evaluate(() => window.releaseFirst());
  await until(async () => {
    const events = await page.evaluate(() => window.events);
    return events.includes('close:1') && events.includes('dispose:1');
  });
  assert.equal(await page.locator('.sidebar-panel:visible input').inputValue(), 'call 2');
  assert.equal(await page.locator('.sidebar-tab').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.calls), [1, 2]);
  const records = await page.evaluate(() => window.wangcai.call('tabs'));
  assert.deepEqual(records.map(({ plugin, id, workspaceId }) => [plugin, id, workspaceId]), [['slow', 'slow', undefined]]);
  assert.deepEqual(errors, []);
}));

test('a pending reveal retries a bound open that declined', { timeout: 180000 }, () => withWindow('wangcai-permanent-reveal-retry', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export async function open({ host }) {
  const n = ++calls;
  window.calls = [...(window.calls ?? []), n];
  if (n === 1) {
    await new Promise(resolve => { window.release = resolve; });
    return;
  }
  host.tabs({ id: 'slow', title: '慢', mount(panel) {
    panel.append(document.createElement('input'));
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => typeof window.release === 'function');
  await page.evaluate(() => window.wangcai.call('publish', 'core:show-view', { plugin: 'slow' }, 'window'));
  await page.evaluate(() => window.release());
  await untilTabs(page, ['慢'], 'the pending reveal retries the declined open once');
  await until(() => page.locator('.sidebar-panel[data-plugin=slow]').isVisible());
  assert.deepEqual(await page.evaluate(() => window.calls), [1, 2]);
  assert.deepEqual(errors, []);
}));

test('a pending reveal retries a bound open that fails', { timeout: 180000 }, () => withWindow('wangcai-permanent-reveal-fail', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export async function open({ host }) {
  const n = ++calls;
  window.calls = [...(window.calls ?? []), n];
  if (n === 1) {
    await new Promise(resolve => { window.release = resolve; });
    throw new Error('boom');
  }
  host.tabs({ id: 'slow', title: '慢', mount(panel) {
    panel.append(document.createElement('input'));
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => typeof window.release === 'function');
  await page.evaluate(() => window.wangcai.call('publish', 'core:show-view', { plugin: 'slow' }, 'window'));
  await page.evaluate(() => window.release());
  await untilTabs(page, ['慢'], 'the pending reveal retries the failed bound open once');
  await page.locator('.notification.error', { hasText: 'boom' }).waitFor();
  await until(() => page.locator('.sidebar-panel[data-plugin=slow]').isVisible());
  assert.deepEqual(await page.evaluate(() => window.calls), [1, 2]);
  assert.deepEqual(errors, []);
}));

test('a superseded open callback does not close the plugin state of the winning attempt', { timeout: 180000 }, () => withWindow('wangcai-permanent-stale-open', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export function open({ host }) {
  const n = ++calls;
  (window.pending ??= []).push(() => host.tabs({ id: 'slow', title: '慢', onClose() {
    window.closes = [...(window.closes ?? []), n];
  }, mount(panel) {
    const input = document.createElement('input');
    input.value = 'call ' + n;
    panel.append(input);
    return { dispose() {} };
  } }));
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => window.pending?.length === 1);
  // A fresh report while the first callback is still pending starts a newer attempt.
  await page.evaluate(() => window.wangcai.call('publish', 'workspace:active', {
    machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId: 'w1', name: '~',
  }));
  await page.waitForFunction(() => window.pending?.length === 2);
  await page.evaluate(() => { window.pending[0](); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.pending[1](); });
  await untilTabs(page, ['慢']);
  await until(async () => (await page.locator('.sidebar-panel:visible input').inputValue()) === 'call 2');
  assert.deepEqual(await page.evaluate(() => window.closes ?? []), []);
  assert.deepEqual(errors, []);
}));

test('a fresh report replays a declined bound open once', { timeout: 180000 }, () => withWindow('wangcai-permanent-report-decline-replay', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export async function open({ host }) {
  const n = ++calls;
  window.calls = [...(window.calls ?? []), n];
  if (n === 1) {
    await new Promise(resolve => { window.release = resolve; });
    return;
  }
  host.tabs({ id: 'slow', title: '慢', mount(panel) {
    panel.append(document.createElement('input'));
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => typeof window.release === 'function');
  await page.evaluate(() => window.wangcai.call('publish', 'workspace:active', {
    machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId: 'w1', name: '~',
  }));
  await page.evaluate(() => window.release());
  await untilTabs(page, ['慢'], 'the replay opens the tab after the declined attempt');
  assert.deepEqual(await page.evaluate(() => window.calls), [1, 2]);
  assert.deepEqual(errors, []);
}));

test('no workspace shows no tabs and does not open plugins', { timeout: 180000 }, () => withWindow('wangcai-permanent-no-workspace', {
  workspaces: [mockWorkspace()],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export function open({ host }) {
  window.calls = [...(window.calls ?? []), ++calls];
  host.tabs({ id: 'slow', title: '慢', mount(panel) {
    panel.append(document.createElement('input'));
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await page.locator('.workspaces').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.sidebar-tab').count(), 0);
  assert.equal(await page.locator('.sidebar-right').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.calls ?? []), []);
  await workspaces(page, 1);
  await page.locator('.workspace[aria-selected=true][data-workspace=w1]').waitFor();
  await untilTabs(page, ['慢'], 'the workspace opens every plugin tab');
  assert.deepEqual(await page.evaluate(() => window.calls), [1]);
  await page.locator('.workspace[data-workspace=w1]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭工作区', exact: true }).click();
  await page.locator('.workspace[data-workspace=w1]').waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.sidebar-tab').count(), 0);
  assert.equal(await page.locator('.sidebar-right').isVisible(), false);
  assert.deepEqual(await page.evaluate(() => window.calls), [1]);
  assert.deepEqual(errors, []);
}));

test('a fresh workspace report replayed after a failed open retries it', { timeout: 180000 }, () => withWindow('wangcai-permanent-report-fail-replay', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export async function open({ host }) {
  const n = ++calls;
  window.calls = [...(window.calls ?? []), n];
  if (n === 1) {
    await new Promise(resolve => { window.release = resolve; });
    throw new Error('boom');
  }
  host.tabs({ id: 'slow', title: '慢', mount(panel) {
    panel.append(document.createElement('input'));
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => typeof window.release === 'function');
  await page.evaluate(() => window.wangcai.call('publish', 'workspace:active', {
    machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId: 'w1', name: '~',
  }));
  await page.evaluate(() => window.release());
  await untilTabs(page, ['慢'], 'the skipped ensure from the fresh report is replayed after failure');
  await page.locator('.notification.error', { hasText: 'boom' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), [1, 2]);
  assert.deepEqual(errors, []);
}));

test('replayed declined opens retry once without arming each other', { timeout: 180000 }, () => withWindow('wangcai-permanent-replay-loop', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: ['a', 'b'].map((id) => plugin(id, { 'ui.js': `
let calls = 0;
export const title = ${JSON.stringify(id.toUpperCase())};
export function mount() {}
export async function open() {
  const n = ++calls;
  window[${JSON.stringify(id)}] = [...(window[${JSON.stringify(id)}] ?? []), n];
  if (n === 1) await new Promise(resolve => { (window.releases ??= []).push(resolve); });
}
` })),
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => window.releases?.length === 2);
  await page.evaluate(() => window.wangcai.call('publish', 'workspace:active', {
    machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId: 'w1', name: '~',
  }));
  await page.evaluate(() => window.releases.splice(0).forEach((release) => release()));
  await page.waitForFunction(() => window.a?.length === 2 && window.b?.length === 2);
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => ({ a: window.a, b: window.b })), { a: [1, 2], b: [1, 2] });
  assert.deepEqual(errors, []);
}));

test('a reused workspace id waits for its own fresh workspace report', { timeout: 180000 }, () => withWindow('wangcai-permanent-reused-report', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('probe', { 'ui.js': `
let stamp;
export const title = '探针';
export function mount(_container, { global }) {
  global.subscribe('workspace:active', value => { stamp = value?.name; });
}
export function open({ host }) {
  window.calls = [...(window.calls ?? []), stamp ?? 'none'];
  if (!stamp || stamp !== window.expectedStamp) return;
  host.tabs({ id: 'probe', title: '探针', mount(panel) {
    panel.textContent = stamp;
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await page.waitForFunction(() => window.calls?.length === 1);
  assert.deepEqual(await page.evaluate(() => window.calls), ['none']);
  const report = (name) => page.evaluate((name) => window.wangcai.call('publish', 'workspace:active', {
    machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId: 'w1', name,
  }), name);
  await page.evaluate(() => { window.expectedStamp = 'first'; });
  await report('first');
  await untilTabs(page, ['探针']);
  await page.locator('.workspace[data-workspace=w1]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭工作区', exact: true }).click();
  await page.locator('.workspace[data-workspace=w1]').waitFor({ state: 'detached' });
  await page.evaluate(() => { window.expectedStamp = 'second'; });
  await report('stale');
  await workspaces(page, 1);
  await page.locator('.workspace[aria-selected=true][data-workspace=w1]').waitFor();
  await report('second');
  await untilTabs(page, ['探针'], 'the recreated workspace opens its default tab');
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.calls), ['none', 'first', 'second']);
  assert.equal(await page.locator('.sidebar-panel:visible').textContent(), 'second');
  assert.deepEqual(errors, []);
}));

test('a stale workspace:active report for a closed workspace does not select a reused row', { timeout: 180000 }, () => withWindow('wangcai-permanent-stale-sidebar-report', {
  workspaces: [plugin('workspace', { 'main.cjs': `exports.activate = ({ global, ui }) => {
  let rows = ${JSON.stringify(['w1', 'w2'].map(mockWorkspaceRow))};
  ui.handle('workspaces', () => rows);
  ui.handle('workspace-menu', () => [{ key: 'local', label: '本机' }]);
  ui.handle('workspace-select', () => {});
  ui.handle('workspace-close', ({ id }) => {
    rows = rows.filter((row) => row.id !== id);
    return global.publish('workspaces', rows);
  });
  ui.handle('reuse', () => { rows = [...rows, ${JSON.stringify(mockWorkspaceRow('w1'))}]; });
};` })],
  tabs: [plugin('probe', { 'ui.js': `
export const title = '探针';
export function mount() {}
export function open({ host }) {
  host.tabs({ id: 'probe', title: '探针', mount(panel) {
    const input = document.createElement('input');
    panel.append(input);
    return { dispose() {} };
  } });
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await untilTabs(page, ['探针']);
  await page.locator('.workspace[data-workspace=w2]').click();
  await inFront(page, 'w2');
  await until(async () => (await page.locator('.sidebar-panel:visible input').inputValue()) === '');
  await page.locator('.sidebar-panel:visible input').fill('kept');
  await page.locator('.workspace[data-workspace=w1]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭工作区', exact: true }).click();
  await page.locator('.workspace[data-workspace=w1]').waitFor({ state: 'detached' });
  await page.evaluate(() => window.wangcai.call('publish', 'workspace:active', {
    machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId: 'w1', name: 'w1',
  }));
  await page.evaluate(() => window.wangcai.call('request', 'workspace', 'reuse'));
  await page.evaluate(() => window.wangcai.call('publish', 'workspaces', null));
  await page.locator('.workspace[data-workspace=w1]').waitFor();
  await inFront(page, 'w2');
  assert.equal(await page.locator('.sidebar-panel:visible input').inputValue(), 'kept');
  assert.deepEqual(errors, []);
}));

test('a fresh reveal of a declined plugin is not retried again', { timeout: 180000 }, () => withWindow('wangcai-permanent-reveal-once', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [plugin('slow', { 'ui.js': `
let calls = 0;
export const title = '慢';
export function mount() {}
export function open() {
  window.calls = [...(window.calls ?? []), ++calls];
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await page.waitForFunction(() => window.calls?.length === 1);
  await page.evaluate(() => window.wangcai.call('publish', 'core:show-view', { plugin: 'slow' }, 'window'));
  await page.waitForFunction(() => window.calls?.length === 2);
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.calls), [1, 2]);
  assert.deepEqual(errors, []);
}));

test('reusing a closed id selects it through the provider again', { timeout: 180000 }, () => withWindow('wangcai-permanent-reused-select', {
  workspaces: [plugin('workspace', { 'main.cjs': `exports.activate = ({ global, ui }) => {
  let rows = ${JSON.stringify([mockWorkspaceRow('w1')])};
  let selects = 0;
  ui.handle('workspaces', () => rows);
  ui.handle('workspace-menu', () => [{ key: 'local', label: '本机' }]);
  ui.handle('workspace-select', () => { selects += 1; });
  ui.handle('selects', () => selects);
  ui.handle('workspace-close', ({ id }) => {
    rows = rows.filter((row) => row.id !== id);
    return global.publish('workspaces', rows);
  });
  ui.handle('reuse', () => { rows = [${JSON.stringify(mockWorkspaceRow('w1'))}]; });
};` })],
  tabs: [viewPlugin('probe', '探针')],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await untilTabs(page, ['探针']);
  const selects = () => page.evaluate(() => window.wangcai.call('request', 'workspace', 'selects'));
  assert.equal(await selects(), 1);
  await page.locator('.workspace[data-workspace=w1]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭工作区', exact: true }).click();
  await page.locator('.workspace[data-workspace=w1]').waitFor({ state: 'detached' });
  await page.evaluate(() => window.wangcai.call('request', 'workspace', 'reuse'));
  await page.evaluate(() => window.wangcai.call('publish', 'workspaces', null));
  await inFront(page, 'w1');
  await untilTabs(page, ['探针']);
  await until(async () => (await selects()) === 2);
  assert.deepEqual(errors, []);
}));

test('closing one workspace disposes its content and leaves another workspace intact', { timeout: 180000 }, () => withWindow('wangcai-permanent-close-one', {
  workspaces: [mockWorkspace({ rows: ['w1', 'w2'].map(mockWorkspaceRow) })],
  tabs: [plugin('probe', { 'ui.js': `
let calls = 0;
export const title = '探针';
export function mount() {}
export function open({ host }) {
  const n = ++calls;
  host.tabs({ id: 'probe', title: '探针', mount(panel) {
    const input = document.createElement('input');
    panel.append(input);
    return { dispose() { window.disposed = [...(window.disposed ?? []), n]; } };
  } });
}
` })],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await untilTabs(page, ['探针']);
  const input = page.locator('.sidebar-panel:visible input');
  await input.fill('first');
  await page.locator('.workspace[data-workspace=w2]').click();
  await inFront(page, 'w2');
  await until(async () => (await page.locator('.sidebar-panel:visible input').inputValue()) === '');
  await page.locator('.sidebar-panel:visible input').fill('second');
  await page.locator('.workspace[data-workspace=w1]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭工作区', exact: true }).click();
  await page.locator('.workspace[data-workspace=w1]').waitFor({ state: 'detached' });
  await inFront(page, 'w2');
  assert.equal(await page.locator('.sidebar-panel:visible input').inputValue(), 'second');
  assert.equal(await page.locator('.sidebar-tab').count(), 1);
  await until(async () => (await page.evaluate(() => window.disposed ?? [])).length === 1);
  assert.deepEqual(errors, []);
}));
