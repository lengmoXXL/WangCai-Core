const { test } = require('node:test');
const assert = require('node:assert/strict');
const { until, withWindow } = require('@lengmoxxl/wangcai-testkit');
const { inFront, makeGroup, mockWorkspace, mockWorkspaceRow, openView, plugin, viewPlugin, viewTabs, workspacePage, workspaces } = require('./core-ui.cjs');

// What a provider reports when a workspace comes to the front: a command opens one, or a plugin switches, without the
// list being clicked at all.
const report = (page, id) => page.evaluate((workspaceId) => window.wangcai.call('publish', 'workspace:active', {
  machine: { id: 'local', name: '本机', host: 'local' }, sessionId: 's1', workspaceId, name: '~',
}), id);

test('the row in front is the one the provider reports, not the one last clicked', { timeout: 180000 }, () => withWindow('wangcai-front-report', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1'), mockWorkspaceRow('w2')] })],
  tabs: [],
}, async ({ page, errors }) => {
  await inFront(page, 'w1');
  await report(page, 'w2');
  await inFront(page, 'w2');
  // A click still chooses, and the report that answers it names the row already in front.
  await page.locator('.workspace[data-workspace="w1"]').click();
  await inFront(page, 'w1');
  await report(page, 'w1');
  await inFront(page, 'w1');
  assert.deepEqual(errors, []);
}));

test('a workspace provider with no workspaces draws its page', { timeout: 180000 }, () => withWindow('wangcai-front-empty', {
  workspaces: [mockWorkspace({ id: 'empty', rows: [], ui: workspacePage })],
  tabs: [],
}, async ({ page, errors }) => {
  await page.locator('[data-plugin="empty"]').waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-plugin="empty"]').isVisible(), true);
  assert.deepEqual(errors, []);
}));

test('a workspace opened outside the list comes to the front', { timeout: 180000 }, () => withWindow('wangcai-front-opened', {
  workspaces: [mockWorkspace()],
  tabs: [],
}, async ({ page, errors }) => {
  const created = await page.evaluate(async () => window.wangcai.call('request', 'workspace', 'workspace-create', { key: 'local' }));
  // The rows are asked for again and the front is reported right behind it, so the report can arrive before the rows.
  await page.evaluate(() => window.wangcai.call('publish', 'workspaces', null));
  await report(page, created.id);
  await inFront(page, created.id);
  assert.deepEqual(errors, []);
}));

test('a delayed workspace refresh cannot undo a newer workspace and its tabs', { timeout: 180000 }, () => withWindow('wangcai-front-delayed', {
  workspaces: [plugin('workspace', { 'main.cjs': `exports.activate = ({ ui }) => {
    const rows = ${JSON.stringify(['w1', 'w2'].map(mockWorkspaceRow))};
    let visible = rows.slice(0, 1);
    let delayed;
    let release;
    ui.handle('workspaces', () => {
      if (!delayed) return visible;
      const snapshot = delayed;
      delayed = undefined;
      return new Promise(resolve => { release = () => resolve(snapshot); });
    });
    ui.handle('workspace-menu', () => [{ key: 'local', label: '本机' }]);
    ui.handle('workspace-select', () => {});
    ui.handle('workspace-create', () => {
      delayed = visible;
      visible = rows;
      return { id: 'w2' };
    });
    ui.handle('delayed', () => Boolean(release));
    ui.handle('release', async () => {
      release();
      // Let the workspaces reply leave the main process before this request replies.
      await new Promise(setImmediate);
    });
  };` })],
  tabs: [viewPlugin('notes', '随工作区标签')],
}, async ({ page, errors }) => {
  const request = (method) => page.evaluate((method) => window.wangcai.call('request', 'workspace', method), method);
  const selected = page.locator('.workspace[aria-selected="true"]');
  const created = page.locator('.workspace[data-workspace="w2"]');
  await inFront(page, 'w1');
  await workspaces(page, 1);
  await until(() => request('delayed'));
  await page.evaluate(() => window.wangcai.call('publish', 'workspaces', null));
  await created.waitFor();
  const selectedBeforeRelease = await selected.getAttribute('data-workspace');
  await created.click();
  await openView(page, '随工作区标签');
  await viewTabs(page).first().waitFor();

  await request('release');
  assert.equal(await selected.getAttribute('data-workspace'), 'w2', 'the late response cannot restore the old selection');
  assert.equal(await viewTabs(page).count(), 1, 'the shared tab stays open');
  assert.equal(selectedBeforeRelease, 'w2', 'creating a workspace can finish using the newer response');
  assert.deepEqual(errors, []);
}));

test('closing the active workspace selects the next visible row or the previous one at the end', { timeout: 180000 }, () => withWindow('wangcai-front-close', {
  workspaces: [mockWorkspace({ rows: ['w1', 'w2', 'w3', 'w4'].map(mockWorkspaceRow) })],
  tabs: [],
}, async ({ page, errors }) => {
  const row = (id) => page.locator(`.workspace[data-workspace="${id}"]`);
  const menu = (name) => page.getByRole('menuitem', { name, exact: true });
  const close = async (id) => {
    await row(id).click({ button: 'right' });
    await menu('关闭工作区').click();
    await row(id).waitFor({ state: 'detached' });
  };
  await inFront(page, 'w1');
  await makeGroup(page, '末尾');
  await row('w2').click({ button: 'right' });
  await menu('移入 末尾').click();
  await page.locator('.workspace-group').locator(row('w2')).waitFor();

  await row('w4').click();
  await close('w4');
  await inFront(page, 'w2');
  await page.evaluate(() => window.wangcai.call('request', 'workspace', 'workspace-close', { id: 'w2' }));
  await row('w2').waitFor({ state: 'detached' });
  await inFront(page, 'w3');
  await close('w1');
  await inFront(page, 'w3');
  await close('w3');
  assert.deepEqual(errors, []);
}));
