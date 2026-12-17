const assert = require('node:assert/strict');
const { test } = require('node:test');
const { until, withHome } = require('@lengmoxxl/wangcai-testkit');
const { plugin } = require('./plugin.cjs');

const provider = plugin('workspace', {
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
    void report(row.id);
    return { id: row.id };
  });
  ui.handle('workspace-select', ({ id }) => report(id));
  ui.handle('workspace-close', ({ id }) => {
    rows = rows.filter((row) => row.id !== id);
    if (active?.id === id) active = undefined;
    return global.publish('workspaces', rows);
  });
  global.subscribe('workspace:query', () => { void report(active?.id); });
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

test('a workspace moves into a child window, greys in the parent and returns when the child closes', { timeout: 180000 }, () =>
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

      // Detaching the row behind the front leaves the parent on the same workspace.
      const childOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const child = await childOpened;
      child.on('pageerror', (error) => errors.push(error.message));
      child.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await child.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      await until(async () => (await child.locator('.workspaces [role=tab]').count()) === 1 && (await activeOf(child)) === 'w1');
      assert.equal(await child.locator('.sidebar-left').isVisible(), false, 'a detached window has no workspace sidebar');
      assert.equal(await child.locator('.desktop-titlebar .name').textContent(), 'ws1');
      assert.equal(await child.locator('.desktop-titlebar .meta').textContent(), 'local');
      assert.equal(await child.locator('.desktop-titlebar .titlebar-workspace').getAttribute('data-state'), 'idle');
      await child.evaluate(() => window.wangcai.call('publish', 'workspace-status', { id: 'w1', status: 'working' }));
      await until(async () => (await child.locator('.desktop-titlebar .titlebar-workspace').getAttribute('data-state')) === 'working');
      assert.ok((await child.locator('.desktop-titlebar .state').textContent()).length > 0, 'the titlebar shows the workspace status');
      await child.evaluate(() => window.wangcai.call('publish', 'workspace-status', { id: 'w1', status: 'idle' }));
      assert.match(child.url(), /\?detached=w1$/);
      assert.equal(await activeOf(page), 'w2');
      assert.equal(await page.locator('.workspace[data-detached]').getAttribute('data-workspace'), 'w1');
      assert.equal(await page.evaluate(() => window.wangcai.call('request', 'workspace', 'active')), 'w2', 'the parent keeps the provider selection');

      assert.ok(await desktop.evaluate(({ BrowserWindow }) => {
        const windows = BrowserWindow.getAllWindows();
        const main = windows.find((win) => win.getParentWindow() === null);
        const detached = windows.find((win) => win.getParentWindow() !== null);
        return detached?.getParentWindow() === main;
      }), 'the detached window is a child of the main window');

      await desktop.evaluate(({ BrowserWindow }) => {
        const child = BrowserWindow.getAllWindows().find((win) => win.getParentWindow() !== null);
        globalThis.focusCalls = 0;
        child.focus = () => { globalThis.focusCalls += 1; };
      });
      await page.locator('.workspace[data-detached]').click();
      await until(() => desktop.evaluate(() => globalThis.focusCalls === 1));
      assert.equal(await activeOf(page), 'w2', 'clicking a detached row focuses its window instead of selecting it');

      const childClosed = child.waitForEvent('close');
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.getParentWindow() !== null)?.close());
      await childClosed;
      await page.locator('.workspace[data-detached]').waitFor({ state: 'detached' });
      await rowsOf(page).filter({ hasText: 'ws1' }).click();
      await until(async () => (await activeOf(page)) === 'w1');

      // Detaching the workspace in front moves the parent to another row and opens its own window.
      const secondOpened = desktop.waitForEvent('window');
      await openMenu(page, rowsOf(page).filter({ hasText: 'ws1' }));
      const second = await secondOpened;
      second.on('pageerror', (error) => errors.push(error.message));
      second.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
      await second.locator('.desktop-titlebar .titlebar-workspace').waitFor();
      await until(async () => (await activeOf(second)) === 'w1');
      await until(async () => (await activeOf(page)) === 'w2');
      assert.equal(await page.locator('.workspace[data-detached]').getAttribute('data-workspace'), 'w1');

      // Closing the parent closes its child first.
      const secondClosed = second.waitForEvent('close');
      await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.getParentWindow() === null)?.close());
      await Promise.race([secondClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('the child window did not close with its parent')), 15000))]);
      assert.deepEqual(errors, []);
    } finally {
      await close().catch(() => {});
    }
  }));
