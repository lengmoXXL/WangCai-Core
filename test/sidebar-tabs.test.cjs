const { test } = require('node:test');
const assert = require('node:assert/strict');
const { until, withHome, withWindow } = require('@lengmoxxl/wangcai-testkit');
const { inFront, mockWorkspace, mockWorkspaceRow, openView, plugin, untilTabs, viewPlugin, viewTabs, watch, workspaces } = require('./core-ui.cjs');

test('a failed default open is reported and can be retried from a key', () => {
  const view = plugin('reader', {
    'ui.css': '.line { color: rgb(12, 34, 56); }',
    'ui.js': `
let attempts = 0;
export const title = '读者';
export function mount(_container, { global }) {
  return global.subscribe('update', text => {
    for (const line of document.querySelectorAll('.line')) line.textContent = text;
  });
}
export function open({ host }) {
  const id = String(++attempts);
  if (id === '1') throw new Error('cannot open');
  host.tabs({ id, title: id, mount(panel) {
    const line = document.createElement('div');
    line.className = 'line';
    panel.append(line);
    return { dispose: () => line.remove() };
  } });
}
`,
  });
  return withWindow('wangcai-open-retry', {
    workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
    tabs: [view],
  }, async ({ page, errors }) => {
    await page.locator('.notification.error', { hasText: 'cannot open' }).waitFor();
    await page.evaluate(() => window.wangcai.call('publish', 'core:show-view', { plugin: 'reader' }, 'window'));
    await untilTabs(page, ['2'], 'the next open creates the tab');
    await page.evaluate(() => window.wangcai.call('publish', 'update', 'still here'));
    const line = page.locator('.sidebar-panel:visible .line');
    await line.filter({ hasText: 'still here' }).waitFor();
    assert.equal(await line.evaluate(node => getComputedStyle(node).color), 'rgb(12, 34, 56)');
    assert.equal(await page.locator('.sidebar-tabs').evaluate((element) => getComputedStyle(element).backgroundColor), await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'the tab strip shares the window background');
    assert.deepEqual(errors, []);
  });
});

test('sidebar tabs can be dragged into a new order and remember it', { timeout: 180000 }, () => withHome('wangcai-tab-order', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [viewPlugin('files', '文件'), viewPlugin('terminal', '终端')],
}, async ({ open }) => {
  let { page, close } = await open();
  const errors = watch(page);
  const tab = (name) => viewTabs(page).filter({ has: page.getByRole('tab', { name, exact: true }) });
  const dropped = () => page.locator('[data-drop]');
  await untilTabs(page, ['文件', '终端'], 'the tabs are drawn in plugin order');
  // A tab is grabbed by its label and dropped on the one it should stand in front of; the pointer says where in that
  // tab it lets go, which is what decides the side.
  const sourceBox = await tab('文件').boundingBox();
  const targetBox = await tab('终端').boundingBox();
  await page.mouse.move(sourceBox.x + 20, sourceBox.y + 18);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + 20, targetBox.y + 18, { steps: 6 });
  await until(async () => (await dropped().count()) === 1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await until(async () => (await dropped().count()) === 0);
  await tab('终端').dragTo(tab('文件'), { targetPosition: { x: 4, y: 18 } });
  await untilTabs(page, ['终端', '文件'], 'the dropped tab takes the place it was let go on');
  await tab('终端').dragTo(tab('文件'), { targetPosition: { x: 45, y: 18 } });
  await untilTabs(page, ['文件', '终端'], 'and letting go on the other side puts it back');
  await tab('终端').dragTo(tab('文件'), { targetPosition: { x: 4, y: 18 } });
  await untilTabs(page, ['终端', '文件'], 'the tab is ordered again');
  await workspaces(page, 1);
  await inFront(page, 'w2');
  await untilTabs(page, ['终端', '文件'], 'a new workspace keeps the same global tab order');
  await page.locator('.workspace[data-workspace=w1]').click();
  await inFront(page, 'w1');
  await untilTabs(page, ['终端', '文件'], 'the order is shared across workspaces');
  await close();
  ({ page, close } = await open());
  watch(page, errors);
  await untilTabs(page, ['终端', '文件'], 'a window opened again draws the tabs in the order they were left');
  assert.deepEqual(errors, []);
}));

const fieldValue = (page) => page.locator('.sidebar-panel:visible input').inputValue();

test('a view keeps its state per workspace and opens by default in a new one', { timeout: 180000 }, () => {
  const view = plugin('probe', { 'ui.js': `
export const title = '探针';
export function mount() {}
export function open({ host }) {
  host.tabs({ id: 'probe', title: '探针', mount(panel) {
    const input = document.createElement('input');
    panel.append(input);
    return { dispose() {} };
  } });
}
` });
  const lists = { workspaces: [mockWorkspace({ rows: ['w1', 'w2'].map(mockWorkspaceRow) })], tabs: [view] };
  return withHome('wangcai-workspace-tabs', lists, async ({ open }) => {
    const { page } = await open();
    const input = page.locator('.sidebar-panel:visible input');
    await untilTabs(page, ['探针'], 'the plugin tab is drawn with no menu');
    await input.fill('first workspace');
    await page.locator('.workspace[data-workspace=w2]').click();
    await page.locator('.workspace[aria-selected=true][data-workspace=w2]').waitFor();
    await until(async () => (await input.inputValue()) === '');
    await input.fill('second workspace');
    await page.locator('.workspace[data-workspace=w1]').click();
    await page.locator('.workspace[aria-selected=true][data-workspace=w1]').waitFor();
    await until(async () => (await input.inputValue()) === 'first workspace');
    await openView(page, '探针');
    assert.equal(await fieldValue(page), 'first workspace');
  });
});
