const assert = require('node:assert/strict');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { until, withHome } = require('@lengmoxxl/wangcai-testkit');
const { mockWorkspace, mockWorkspaceRow, openView, press, viewPlugin, watch } = require('./core-ui.cjs');

const provider = mockWorkspace({ rows: [mockWorkspaceRow('w1'), mockWorkspaceRow('w2')] });
const tab = viewPlugin('files', '文件');
const lists = { workspaces: [provider], tabs: [tab] };

const writeInit = (home) => writeFileSync(join(home, '.config/wangcai/init.ts'), `export default {
  workspaces: [${JSON.stringify({ id: provider.id, directory: provider.directory })}],
  tabs: [${JSON.stringify({ id: tab.id, directory: tab.directory })}],
  keys: {
    '<leader>ww': { desc: '左右分屏', global: true, command: 'split' },
    '<leader>wm': { desc: '填满', global: true, command: 'fill' },
    '<leader>wtw': { desc: '切换主区域', global: true, command: 'toggleMain' },
    '<leader>wtt': { desc: '切换右侧栏', global: true, command: 'toggleSidebar' },
    '<leader>wx': { desc: '关闭当前窗口', global: true, command: 'close' },
    '<leader>wp': { desc: '普通窗口', global: true, command: 'plain' },
  },
  commands: {
    split: async ({ workspaces, createWindow }) => {
      const rows = await workspaces();
      await createWindow({ workspaceId: rows[0].id, position: 'left' });
      await createWindow({ workspaceId: rows[1].id, position: 'right' });
    },
    fill: ({ moveWindow }) => moveWindow('fill'),
    toggleMain: ({ toggleMain }) => toggleMain(),
    toggleSidebar: ({ toggleSidebar }) => toggleSidebar(),
    close: ({ closeWindow }) => closeWindow(),
    plain: ({ createWindow }) => createWindow({ title: '普通' }),
  },
};
`);

test('init.ts creates, moves and closes child windows and triggers both pane toggles', { timeout: 180000 }, () => withHome('wangcai-window-control', lists, async ({ home, open }) => {
  writeInit(home);
  const { desktop, page, close } = await open();
  const errors = watch(page);
  try {
    await page.locator('.workspace[data-workspace="w1"]').waitFor();
    await page.locator('.workspace[data-workspace="w1"]').click();
    await openView(page, '文件');
    await press(page, 'Control+Space', 'w', 't', 't');
    await page.locator('.sidebar-right').waitFor({ state: 'hidden' });
    await press(page, 'Control+Space', 'w', 't', 't');
    await page.locator('.sidebar-right').waitFor({ state: 'visible' });
    await press(page, 'Control+Space', 'w', 'w');
    await until(async () => await desktop.evaluate(({ BrowserWindow }) => {
      const urls = BrowserWindow.getAllWindows().map((win) => win.webContents.getURL());
      return urls.some((url) => url.includes('?detached=w1')) && urls.some((url) => url.includes('?detached=w2'));
    }));
    const layout = await desktop.evaluate(({ BrowserWindow, screen }) => {
      const windows = BrowserWindow.getAllWindows();
      const find = (id) => windows.find((win) => win.webContents.getURL().includes('?detached=' + id));
      const describe = (win) => {
        const bounds = win.getBounds();
        const workArea = screen.getDisplayMatching(bounds).workArea;
        return { bounds, workArea };
      };
      return { left: describe(find('w1')), right: describe(find('w2')) };
    });
    const half = Math.floor(layout.left.workArea.width / 2);
    assert.deepEqual(layout.left.bounds, {
      x: layout.left.workArea.x, y: layout.left.workArea.y, width: half, height: layout.left.workArea.height,
    });
    assert.deepEqual(layout.right.bounds, {
      x: layout.right.workArea.x + layout.right.workArea.width - half, y: layout.right.workArea.y, width: half, height: layout.right.workArea.height,
    });

    let detached;
    await until(() => {
      detached = desktop.windows().find((candidate) => candidate.url().includes('?detached=w1'));
      return Boolean(detached);
    });
    await detached.locator('.desktop-titlebar .titlebar-workspace').waitFor();
    await detached.locator('.sidebar-right').waitFor({ state: 'visible' });
    const mainSidebarVisible = await page.locator('.sidebar-right').isVisible();
    await press(detached, 'Control+Space', 'w', 't', 'w');
    await detached.locator('.desktop-main').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.desktop-main').isVisible(), true, 'a child shortcut leaves the main window alone');
    await press(detached, 'Control+Space', 'w', 't', 'w');
    await detached.locator('.desktop-main').waitFor({ state: 'visible' });
    await press(detached, 'Control+Space', 'w', 't', 't');
    await detached.locator('.sidebar-right').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.sidebar-right').isVisible(), mainSidebarVisible, 'a child sidebar shortcut leaves the main window alone');
    await press(detached, 'Control+Space', 'w', 't', 't');
    await detached.locator('.sidebar-right').waitFor({ state: 'visible' });
    await press(detached, 'Control+Space', 'w', 'm');
    await until(async () => {
      const bounds = await desktop.evaluate(({ BrowserWindow, screen }) => {
        const win = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('?detached=w1'));
        return win ? { bounds: win.getBounds(), workArea: screen.getDisplayMatching(win.getBounds()).workArea } : null;
      });
      return bounds && JSON.stringify(bounds.bounds) === JSON.stringify(bounds.workArea);
    });
    await press(detached, 'Control+Space', 'w', 'x');
    await until(async () => await desktop.evaluate(({ BrowserWindow }) =>
      !BrowserWindow.getAllWindows().some((win) => win.webContents.getURL().includes('?detached=w1'))));
    assert.equal(await page.locator('.desktop-main').isVisible(), true, 'closing a child window leaves the main window open');

    await press(page, 'Control+Space', 'w', 't', 'w');
    await page.locator('.desktop-main').waitFor({ state: 'hidden' });
    await press(page, 'Control+Space', 'w', 't', 'w');
    await page.locator('.desktop-main').waitFor({ state: 'visible' });

    await press(page, 'Control+Space', 'w', 'p');
    await until(async () => await desktop.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((win) => win.getTitle() === '旺财 — 普通' && win.webContents.getURL().endsWith('/index.html'))));
    const plain = await desktop.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === '旺财 — 普通');
      if (!win) return null;
      const bounds = win.getBounds();
      const workArea = screen.getDisplayMatching(bounds).workArea;
      return { url: win.webContents.getURL(), bounds, workArea };
    });
    assert.ok(plain && plain.url.endsWith('/index.html'));
    const width = Math.min(980, plain.workArea.width);
    const height = Math.min(720, plain.workArea.height);
    assert.deepEqual(plain.bounds, {
      x: plain.workArea.x + Math.round((plain.workArea.width - width) / 2),
      y: plain.workArea.y + Math.round((plain.workArea.height - height) / 2),
      width, height,
    });
    assert.deepEqual(errors, []);
  } finally {
    // The case may have closed its window already.
    await close().catch(() => {});
  }
}));

test('init.ts closes the main window with the configured key', { timeout: 180000 }, () => withHome('wangcai-window-close-main', lists, async ({ home, open }) => {
  writeInit(home);
  const { page } = await open();
  const errors = watch(page);
  await page.locator('.workspace[data-workspace="w1"]').waitFor();
  // The key closes the page, so the press promise may reject as its target disappears.
  await press(page, 'Control+Space', 'w', 'x').catch(() => {});
  await until(() => page.isClosed());
  assert.deepEqual(errors, []);
}));
