const assert = require('node:assert/strict');
const { test } = require('node:test');
const { until, withHome } = require('@lengmoxxl/wangcai-testkit');
const { plugin } = require('./plugin.cjs');

const provider = plugin('provider', {
  'main.cjs': `exports.activate = ({ global, ui }) => {
  let rows = [];
  let n = 0;
  let active;
  const report = (id) => {
    const row = rows.find((item) => item.id === id);
    active = row;
    return row
      ? global.publish('workspace:active', { machine: { id: 'local', name: '本机' }, sessionId: 's-' + row.id, workspaceId: row.id, name: row.label })
      : global.publish('workspace:active', null);
  };
  ui.handle('workspaces', () => rows);
  ui.handle('active', () => active?.id);
  ui.handle('workspace-menu', () => [{ key: 'local', label: '本机' }]);
  ui.handle('workspace-create', () => {
    const row = { id: 'w' + (++n), label: 'ws' + n, machine: 'local', running: true };
    rows.push(row);
    void report(row.id).catch(console.error);
    return { id: row.id };
  });
  ui.handle('workspace-select', ({ id }) => report(id));
  ui.handle('workspace-close', ({ id }) => {
    rows = rows.filter((row) => row.id !== id);
    if (active?.id === id) active = undefined;
    return global.publish('workspaces', rows);
  });
  global.subscribe('workspace:query', () => { void report(active?.id).catch(console.error); });
};`,
  'ui.js': `export const title = '工作区';
export function mount(container, { global }) {
  const span = document.createElement('span');
  span.id = 'active-id';
  span.textContent = 'none';
  container.append(span);
  global.subscribe('workspace:active', (value) => { span.textContent = value?.workspaceId ?? 'none'; });
  global.publish('workspace:query', null);
}`,
});

const lists = { workspaces: [provider], tabs: [] };
const rowsOf = (page) => page.getByRole('tablist', { name: '工作区' }).getByRole('tab');
const activeOf = (page) => page.locator('#active-id').textContent();
const openMenu = async (page, row) => {
  await row.click({ button: 'right' });
  await page.locator('#workspace-row-menu').getByRole('menuitem', { name: '拆出窗口', exact: true }).click();
};

test('a workspace moves into a detached window, greys in the main window and returns when it closes', { timeout: 180000 }, () =>
  withHome('wangcai-window-detach', lists, async ({ open }) => {
    const { desktop, page, close } = await open();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    try {
      await page.locator('.workspaces').waitFor();
      for (let index = 0; index < 2; index += 1) {
        const box = await page.locator('.workspaces').boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4, { button: 'right' });
        await page.locator('#workspace-row-menu').getByRole('menuitem', { name: '新建 本机', exact: true }).click();
        await rowsOf(page).last().waitFor();
      }
      await until(async () => (await activeOf(page)) === 'w2');

      // Detaching the row behind the front leaves the main window on the same workspace.
      const detachedOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const detached = await detachedOpened;
      detached.on('pageerror', (error) => errors.push(error.message));
      detached.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await detached.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      await until(async () => (await detached.locator('.workspaces [role=tab]').count()) === 1 && (await activeOf(detached)) === 'w1');
      assert.equal(await detached.locator('.sidebar-left').isVisible(), false, 'a detached window has no workspace sidebar');
      assert.equal(await detached.locator('.desktop-titlebar .name').textContent(), 'ws1');
      assert.equal(await detached.locator('.desktop-titlebar .meta').textContent(), 'local');
      assert.equal(await detached.locator('.desktop-titlebar .titlebar-workspace').getAttribute('data-state'), 'idle');
      await detached.evaluate(() => window.wangcai.call('publish', 'workspace-status', { id: 'w1', status: 'working' }));
      await until(async () => (await detached.locator('.desktop-titlebar .titlebar-workspace').getAttribute('data-state')) === 'working');
      await until(async () => (await page.locator('.workspace[data-workspace="w1"]').getAttribute('data-state')) === 'working');
      assert.ok((await detached.locator('.desktop-titlebar .state').textContent()).length > 0, 'the titlebar shows the workspace status');
      await detached.evaluate(() => window.wangcai.call('publish', 'workspace-status', { id: 'w1', status: 'idle' }));
      await until(async () => (await detached.locator('.desktop-titlebar .titlebar-workspace').getAttribute('data-state')) === 'idle');
      await until(async () => (await page.locator('.workspace[data-workspace="w1"]').getAttribute('data-state')) === 'idle');
      // Focusing a detached window makes its workspace the provider's front without moving the main window's selection.
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await until(async () => (await page.evaluate(() => window.wangcai.call('request', 'provider', 'active'))) === 'w2');
      await detached.evaluate(() => window.dispatchEvent(new Event('focus')));
      await until(async () => (await page.evaluate(() => window.wangcai.call('request', 'provider', 'active'))) === 'w1');
      assert.equal(await activeOf(page), 'w2', 'focusing a detached window leaves the main selection alone');
      assert.equal(await activeOf(detached), 'w1');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await until(async () => (await page.evaluate(() => window.wangcai.call('request', 'provider', 'active'))) === 'w2');
      assert.match(detached.url(), /\?detached=w1$/);
      assert.equal(await activeOf(page), 'w2');
      assert.equal(await page.locator('.workspace[data-detached]').getAttribute('data-workspace'), 'w1');
      assert.equal(await page.evaluate(() => window.wangcai.call('request', 'provider', 'active')), 'w2', 'the main window keeps the provider selection');

      assert.ok(await desktop.evaluate(({ BrowserWindow }) => {
        const windows = BrowserWindow.getAllWindows();
        return windows.length === 2 && windows.every((win) => win.getParentWindow() === null);
      }), 'the detached window is independent so the main window can come back in front');

      await desktop.evaluate(({ BrowserWindow }) => {
        const detached = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('?detached='));
        globalThis.focusCalls = 0;
        detached.focus = () => { globalThis.focusCalls += 1; };
      });
      await page.locator('.workspace[data-detached]').click();
      await until(() => desktop.evaluate(() => globalThis.focusCalls === 1));
      assert.equal(await activeOf(page), 'w2', 'clicking a detached row focuses its window instead of selecting it');

      const detachedClosed = detached.waitForEvent('close');
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('?detached='))?.close());
      await detachedClosed;
      await page.locator('.workspace[data-detached]').waitFor({ state: 'detached' });
      await until(async () => (await page.evaluate(() => window.wangcai.call('request', 'provider', 'active'))) === 'w2');
      await rowsOf(page).filter({ hasText: 'ws1' }).click();
      await until(async () => (await activeOf(page)) === 'w1');

      // Detaching the workspace in front moves the main window to another row and opens its own window.
      const secondDetachedOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const secondDetached = await secondDetachedOpened;
      secondDetached.on('pageerror', (error) => errors.push(error.message));
      secondDetached.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await secondDetached.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      await until(async () => (await activeOf(secondDetached)) === 'w1');
      await until(async () => (await activeOf(page)) === 'w2');
      assert.equal(await page.locator('.workspace[data-detached]').getAttribute('data-workspace'), 'w1');

      // Closing the main window closes its detached windows first.
      const secondDetachedClosed = secondDetached.waitForEvent('close');
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => !win.webContents.getURL().includes('?detached='))?.close());
      await Promise.race([secondDetachedClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('the detached window did not close with the main window')), 15000))]);
      assert.deepEqual(errors, []);
    } finally {
      // The main window was already closed by the case.
      await close().catch(() => {});
    }
  }));

test('Ctrl+h in a detached window hands the keys to the main workspace sidebar', { timeout: 180000 }, () =>
  withHome('wangcai-detach-focus-left', { workspaces: [provider], tabs: [] }, async ({ open }) => {
    const { desktop, page, close } = await open();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    try {
      await page.locator('.workspaces').waitFor();
      for (let index = 0; index < 2; index += 1) {
        const box = await page.locator('.workspaces').boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4, { button: 'right' });
        await page.locator('#workspace-row-menu').getByRole('menuitem', { name: '新建 本机', exact: true }).click();
        await rowsOf(page).last().waitFor();
      }
      await until(async () => (await activeOf(page)) === 'w2');
      const detachedOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const detached = await detachedOpened;
      detached.on('pageerror', (error) => errors.push(error.message));
      detached.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await detached.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      await until(async () => (await detached.locator('.workspaces [role=tab]').count()) === 1 && (await activeOf(detached)) === 'w1');
      await detached.locator('.desktop-main [data-plugin="provider"]').focus();
      await detached.keyboard.press('Control+h');
      await until(async () => await page.evaluate(() => document.activeElement?.closest('.workspaces') !== null));
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.workspace), 'w2');
      assert.equal(await page.evaluate(() => window.wangcai.call('request', 'provider', 'active')), 'w2', 'the focused main window takes over');
      assert.deepEqual(errors, []);
    } finally {
      // Teardown may race a window that already closed during the case.
      await close().catch(() => {});
    }
  }));

const channelView = plugin('channel-view', {
  'main.cjs': `exports.activate = ({ global, window, ui }) => {
  window.subscribe('relay', (data) => window.publish('relayed', data));
  ui.handle('click', () => window.publish('onclick', 'from-main'));
  ui.handle('shared', () => global.publish('workspace-status', { id: 'w1', status: 'working' }));
};`,
  'ui.js': `export const title = '频道';
export function mount(_container, { global, window: bus, ui }) {
  window.received = [];
  window.publishWindow = (topic, data) => bus.publish(topic, data);
  window.publishGlobal = (topic, data) => global.publish(topic, data);
  window.callPlugin = (method) => ui.request(method);
  bus.subscribe('onclick', (data) => window.received.push(data));
  bus.subscribe('editor:preview', (data) => window.received.push(data));
  bus.subscribe('relayed', (data) => window.received.push('relayed:' + data));
  global.subscribe('onclick', (data) => window.received.push('global-onclick:' + data));
  global.subscribe('global:ping', (data) => window.received.push('global:' + data));
  global.subscribe('workspace-status', (data) => window.received.push('shared:' + data.id + ':' + data.status));
}`,
});

const collapseTabs = ['视图', '很长很长的第二个标签很长很长的第二个标签', '很长很长的第三个标签很长很长的第三个标签', '很长很长的第四个标签很长很长的第四个标签', '很长很长的第五个标签很长很长的第五个标签']
  .map((title, index) => plugin(`collapse-tab-${index + 1}`, {
    'ui.js': `export const title = ${JSON.stringify(title)};
export function mount() {}
export function open(context) {
  context.host.tabs({ id: 'collapse-tab-${index + 1}', title: ${JSON.stringify(title)}, mount: () => ({ dispose() {} }) });
}`,
  }));

const uiTopicProbe = plugin('workspace', {
  'main.cjs': `exports.activate = ({ ui }) => {
  ui.handle('publish', () => ui.publish('active', { marker: 'ui' }));
};`,
  'ui.js': `export const title = '界面频道';
export function mount(_container, { global, ui }) {
  window.received = [];
  window.callPlugin = (method) => ui.request(method);
  ui.subscribe('active', (value) => window.received.push('ui:' + value.marker));
  global.subscribe('workspace:active', (value) => window.received.push('global:' + value.workspaceId));
}`,
});

test('a plugin ui topic stays separate from global workspace events', { timeout: 120000 }, () =>
  withHome('wangcai-ui-channel', { workspaces: [], tabs: [uiTopicProbe] }, async ({ open }) => {
    const { page, close } = await open();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    try {
      await until(async () => await page.evaluate(() => typeof window.callPlugin === 'function'));
      await page.evaluate(() => window.callPlugin('publish'));
      await until(async () => (await page.evaluate(() => window.received)).includes('ui:ui'));
      assert.deepEqual(await page.evaluate(() => window.received), ['ui:ui']);
      await page.evaluate(() => window.wangcai.call('publish', 'workspace:active', {
        machine: { id: 'local', name: '本机' }, sessionId: 's', workspaceId: 'w1', name: 'ws1',
      }));
      await until(async () => (await page.evaluate(() => window.received)).includes('global:w1'));
      assert.deepEqual(await page.evaluate(() => window.received), ['ui:ui', 'global:w1']);
      assert.deepEqual(errors, []);
    } finally {
      // Teardown may race a window that already closed during the case.
      await close().catch(() => {});
    }
  }));

test('a detached window collapses its main pane into the tab sidebar', { timeout: 180000 }, () =>
  withHome('wangcai-detached-collapse', { workspaces: [provider], tabs: collapseTabs }, async ({ open }) => {
    const { desktop, page, close } = await open();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    try {
      await page.locator('.workspaces').waitFor();
      const box = await page.locator('.workspaces').boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4, { button: 'right' });
      await page.locator('#workspace-row-menu').getByRole('menuitem', { name: '新建 本机', exact: true }).click();
      await rowsOf(page).last().waitFor();
      await until(async () => (await activeOf(page)) === 'w1');
      const detachedOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const detached = await detachedOpened;
      detached.on('pageerror', (error) => errors.push(error.message));
      detached.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await detached.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      const background = await detached.evaluate(() => getComputedStyle(document.body).backgroundColor);
      assert.equal(await detached.locator('.desktop-titlebar').evaluate((element) => getComputedStyle(element).backgroundColor), background, 'the detached titlebar shares the window background');
      assert.equal(await detached.locator('.sidebar-tabs').evaluate((element) => getComputedStyle(element).backgroundColor), background, 'the detached tab strip shares the window background');
      const rootBox = await detached.locator('#root').boundingBox();
      const mainBox = await detached.locator('.desktop-main').boundingBox();
      assert.ok(Math.abs(mainBox.y - rootBox.y - 3) <= 1, 'the main pane border fills the detached window');
      const titlebar = detached.locator('.desktop-titlebar');
      assert.equal(await titlebar.evaluate((element) => element.parentElement?.className), 'desktop-main');
      await detached.locator('.titlebar-workspace .name').evaluate((element) => { element.textContent = '很长很长的工作区名称'.repeat(6); });
      const titlebarLimit = await detached.locator('.desktop-titlebar-status').evaluate((element) => ({
        max: parseFloat(getComputedStyle(element).maxWidth),
        rendered: element.getBoundingClientRect().width,
        expected: window.innerWidth * 0.382,
      }));
      assert.ok(Math.abs(titlebarLimit.max - titlebarLimit.expected) < 1, 'the title block takes at most 1 - 0.618 of the window');
      assert.ok(titlebarLimit.rendered <= titlebarLimit.expected + 1, 'the rendered title block stays within its width budget');
      assert.equal(await detached.locator('.sidebar-tabs-drag').evaluate((element) => getComputedStyle(element).webkitAppRegion), 'drag');
      assert.equal(await detached.locator('.sidebar-tab').first().evaluate((element) => getComputedStyle(element).webkitAppRegion), 'no-drag');
      const sidebarToggleBox = await detached.getByRole('button', { name: '切换右侧栏' }).boundingBox();
      const mainToggleBox = await detached.getByRole('button', { name: '切换主区域' }).boundingBox();
      const firstToggleX = Math.min(sidebarToggleBox.x, mainToggleBox.x);
      const titleBox = await titlebar.boundingBox();
      const pageBox = await detached.locator('.desktop-main [data-plugin="provider"]').boundingBox();
      assert.ok(pageBox.y >= titleBox.y + titleBox.height - 1, 'the titlebar sits above the page inside the main pane');
      const badgeBox = await detached.locator('.titlebar-window-number').boundingBox();
      const workspaceBox = await detached.locator('.titlebar-workspace').boundingBox();
      const mainToggle = detached.getByRole('button', { name: '切换主区域' });
      const sidebarToggle = detached.getByRole('button', { name: '切换右侧栏' });
      await detached.locator('.sidebar-right').waitFor({ state: 'visible' });
      await sidebarToggle.click();
      await detached.locator('.sidebar-right').waitFor({ state: 'hidden' });
      const wideTitleBox = await titlebar.boundingBox();
      assert.ok(wideTitleBox.x + wideTitleBox.width <= firstToggleX + 1, 'the titlebar stays clear of the window controls when the sidebar is hidden');
      await sidebarToggle.click();
      await detached.locator('.sidebar-right').waitFor({ state: 'visible' });
      await mainToggle.click();
      await detached.locator('.desktop-main').waitFor({ state: 'hidden' });
      assert.equal(await detached.locator('.sidebar-left').isVisible(), false);
      assert.equal(await titlebar.evaluate((element) => element.parentElement?.className), 'sidebar-tabs');
      assert.equal(await titlebar.evaluate((element) => getComputedStyle(element).backgroundColor), 'rgba(0, 0, 0, 0)', 'the tab strip divider shows under the titlebar too');
      const collapsedTitleBox = await titlebar.boundingBox();
      const tabsBox = await detached.locator('.sidebar-tab:visible').evaluateAll((tabs) => {
        const boxes = tabs.map((tab) => tab.getBoundingClientRect());
        return {
          count: boxes.length,
          left: Math.min(...boxes.map((box) => box.left)),
          right: Math.max(...boxes.map((box) => box.right)),
        };
      });
      assert.ok(tabsBox.count === collapseTabs.length, 'the collapsed tab strip keeps every tab');
      assert.ok(collapsedTitleBox.x + collapsedTitleBox.width + 10 <= tabsBox.left, 'the titlebar sits left of the tabs with spacing');
      assert.equal(await titlebar.evaluate((element) => getComputedStyle(element).flexShrink), '0');
      const tabListOverflow = await detached.locator('.sidebar-tabs-list').evaluate((list) => ({
        scroll: list.scrollWidth, client: list.clientWidth,
      }));
      assert.ok(tabListOverflow.scroll > tabListOverflow.client, 'wide tabs scroll inside the tab strip');
      const collapsedWidth = await detached.locator('.sidebar-tabs').evaluate((element) => {
        const gap = element.querySelector('.sidebar-tabs-gap').getBoundingClientRect();
        const bar = element.querySelector('.desktop-titlebar').getBoundingClientRect();
        return { used: gap.width + bar.width, budget: window.innerWidth * 0.382 };
      });
      assert.ok(collapsedWidth.used <= collapsedWidth.budget + 1, 'the collapsed title block includes the controls gap in its width budget');
      const collapsedBadgeBox = await detached.locator('.titlebar-window-number').boundingBox();
      const collapsedWorkspaceBox = await detached.locator('.titlebar-workspace').boundingBox();
      for (const [before, after] of [[badgeBox, collapsedBadgeBox], [workspaceBox, collapsedWorkspaceBox]]) {
        for (const key of ['x', 'y', 'width', 'height']) {
          assert.ok(Math.abs(before[key] - after[key]) <= 1, `the title keeps its ${key} when the main pane is toggled`);
        }
      }
      const sidebarBox = await detached.locator('.sidebar-right').boundingBox();
      assert.ok(sidebarBox.x + sidebarBox.width <= rootBox.x + rootBox.width + 1, 'the tab sidebar fills the detached window');
      assert.ok(sidebarBox.width > rootBox.width * .8, `the tab sidebar took the window width: ${sidebarBox.width} of ${rootBox.width}`);
      await mainToggle.click();
      await detached.locator('.desktop-main').waitFor({ state: 'visible' });
      assert.equal(await mainToggle.getAttribute('aria-expanded'), 'true');
      assert.equal(await titlebar.evaluate((element) => element.parentElement?.className), 'desktop-main');
      await mainToggle.click();
      await detached.locator('.desktop-main').waitFor({ state: 'hidden' });
      await sidebarToggle.click();
      await detached.locator('.sidebar-right').waitFor({ state: 'hidden' });
      assert.equal(await detached.locator('.desktop-main').isVisible(), false, 'both the main pane and tab sidebar can be collapsed');
      assert.equal(await titlebar.evaluate((element) => element.parentElement?.id), 'root');
      assert.equal(await detached.locator('.desktop-titlebar .titlebar-workspace').isVisible(), true, 'the title stays visible when both panes are hidden');
      await desktop.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('?detached='))?.setFullScreen(true);
      });
      await detached.waitForFunction(() => document.querySelector('#root')?.classList.contains('fullscreen'));
      assert.equal(await detached.locator('.desktop-titlebar-status').evaluate((element) => getComputedStyle(element).paddingLeft), '12px', 'fullscreen title uses the left offset with both panes hidden');
      assert.equal(await detached.locator('.desktop-titlebar .titlebar-workspace').isVisible(), true);
      await desktop.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('?detached='))?.setFullScreen(false);
      });
      await detached.waitForFunction(() => !document.querySelector('#root')?.classList.contains('fullscreen'));
      await sidebarToggle.click();
      await detached.locator('.sidebar-right').waitFor({ state: 'visible' });
      assert.equal(await titlebar.evaluate((element) => element.parentElement?.className), 'sidebar-tabs');
      await mainToggle.click();
      await detached.locator('.desktop-main').waitFor({ state: 'visible' });
      assert.equal(await mainToggle.getAttribute('aria-expanded'), 'true');
      assert.deepEqual(errors, []);
    } finally {
      // Teardown may race a window that already closed during the case.
      await close().catch(() => {});
    }
  }));

test('a detached window keeps its drag area clear and the title width stable when the sidebar widens', { timeout: 180000 }, () =>
  withHome('wangcai-detached-drag', { workspaces: [provider], tabs: [collapseTabs[0]] }, async ({ open }) => {
    const { desktop, page, close } = await open();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    try {
      await page.locator('.workspaces').waitFor();
      const box = await page.locator('.workspaces').boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4, { button: 'right' });
      await page.locator('#workspace-row-menu').getByRole('menuitem', { name: '新建 本机', exact: true }).click();
      await rowsOf(page).last().waitFor();
      await until(async () => (await activeOf(page)) === 'w1');
      const detachedOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const detached = await detachedOpened;
      detached.on('pageerror', (error) => errors.push(error.message));
      detached.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await detached.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      await detached.locator('.sidebar-right').waitFor({ state: 'visible' });
      await detached.locator('.sidebar-tab').first().waitFor();
      await detached.locator('.titlebar-workspace .name').evaluate((element) => { element.textContent = '很长很长的工作区名称'.repeat(6); });

      const dragBox = await detached.locator('.sidebar-tabs-drag').boundingBox();
      assert.ok(dragBox.width > 0, 'the drag area has room beside a short tab');
      const firstToggleX = Math.min(
        ...await detached.locator('.sidebar-toggle').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().left)),
      );
      assert.ok(dragBox.x + dragBox.width <= firstToggleX + 1, 'the drag area stays left of the window controls');

      const contentWidth = () => detached.locator('.desktop-titlebar-status').evaluate((element) => {
        const style = getComputedStyle(element);
        return element.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      });
      const expandedContentWidth = await contentWidth();
      const divider = detached.getByRole('separator', { name: '调整右侧栏宽度' });
      for (let step = 0; step < 80; step += 1) await divider.press('ArrowLeft');
      const expandedWorkspace = await detached.locator('.titlebar-workspace').boundingBox();
      const mainToggle = detached.getByRole('button', { name: '切换主区域' });
      await mainToggle.click();
      await detached.locator('.desktop-main').waitFor({ state: 'hidden' });
      const collapsedWorkspace = await detached.locator('.titlebar-workspace').boundingBox();
      for (const key of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(expandedWorkspace[key] - collapsedWorkspace[key]) <= 1, `the title keeps its ${key} with the sidebar at its widest`);
      }
      assert.ok(Math.abs(expandedContentWidth - await contentWidth()) <= 1, 'the title content width stays the same when the sidebar changed');
      assert.deepEqual(errors, []);
    } finally {
      await close().catch(() => {});
    }
  }));

test('cross-plugin events from a window stay on that window channel', { timeout: 180000 }, () =>
  withHome('wangcai-window-channel', { workspaces: [provider], tabs: [channelView] }, async ({ open }) => {
    const { desktop, page, close } = await open();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    try {
      await page.locator('.workspaces').waitFor();
      const box = await page.locator('.workspaces').boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height - 4, { button: 'right' });
      await page.locator('#workspace-row-menu').getByRole('menuitem', { name: '新建 本机', exact: true }).click();
      await rowsOf(page).last().waitFor();
      await until(async () => (await activeOf(page)) === 'w1');
      const detachedOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const detached = await detachedOpened;
      detached.on('pageerror', (error) => errors.push(error.message));
      detached.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await detached.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      await until(async () => (await page.evaluate(() => typeof window.publishWindow === 'function'))
        && (await detached.evaluate(() => typeof window.publishWindow === 'function')));
      await page.evaluate(() => { window.received = []; });
      await detached.evaluate(() => { window.received = []; });
      const received = (target) => target.evaluate(() => window.received);

      await detached.evaluate(() => window.publishWindow('onclick', 'ui-detached'));
      await until(async () => (await received(detached)).includes('ui-detached'));
      assert.deepEqual(await received(page), [], 'an event from the detached window does not reach the main window');

      await page.evaluate(() => window.publishWindow('onclick', 'ui-main'));
      await until(async () => (await received(page)).includes('ui-main'));
      assert.deepEqual(await received(detached), ['ui-detached'], 'an event from the main window does not reach the detached window');

      await detached.evaluate(() => window.callPlugin('click'));
      await until(async () => (await received(detached)).includes('from-main'));
      assert.ok(!(await received(page)).includes('from-main'), 'a plugin main event follows the window that made the request');

      await detached.evaluate(() => window.publishWindow('editor:preview', { file: 'x' }));
      await until(async () => (await received(detached)).some((value) => value?.file === 'x'));
      assert.ok(!(await received(page)).some((value) => value?.file === 'x'), 'another window event stays in the detached window');

      await detached.evaluate(() => window.publishWindow('relay', 'back'));
      await until(async () => (await received(detached)).includes('relayed:back'));
      assert.ok(!(await received(page)).includes('relayed:back'), 'a plugin main reply follows the window that published the event');

      await detached.evaluate(() => window.publishGlobal('global:ping', 'from-ui'));
      await until(async () => (await received(page)).includes('global:from-ui') && (await received(detached)).includes('global:from-ui'));

      await detached.evaluate(() => window.publishGlobal('onclick', 'global-only'));
      await until(async () => (await received(detached)).includes('global-onclick:global-only') && (await received(page)).includes('global-onclick:global-only'));
      assert.ok(!(await received(detached)).includes('global-only') && !(await received(page)).includes('global-only'), 'a global event does not reach window subscribers');
      assert.ok(!(await received(detached)).some((value) => typeof value === 'string' && value.startsWith('global-onclick:') && value !== 'global-onclick:global-only'), 'a window event does not reach global subscribers');

      await detached.evaluate(() => window.callPlugin('shared'));
      await until(async () => (await received(page)).includes('shared:w1:working'));
      assert.ok((await received(detached)).includes('shared:w1:working'), 'shared workspace state still reaches every window');
      assert.deepEqual(errors, []);
    } finally {
      // Teardown may race a window that already closed during the case.
      await close().catch(() => {});
    }
  }));
