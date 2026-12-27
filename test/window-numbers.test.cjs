const assert = require('node:assert/strict');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { until, withHome } = require('@lengmoxxl/wangcai-testkit');
const { mockWorkspace, mockWorkspaceRow, press, watch } = require('./core-ui.cjs');

const provider = mockWorkspace({
  rows: [
    { ...mockWorkspaceRow('w1'), label: 'ws1' },
    { ...mockWorkspaceRow('w2'), label: 'ws2' },
  ],
});
const lists = { workspaces: [provider], tabs: [] };
const manyProvider = mockWorkspace({
  rows: Array.from({ length: 10 }, (_, index) => {
    const number = index + 1;
    return { ...mockWorkspaceRow(`w${number}`), label: `ws${number}` };
  }),
});

const writeInit = (home) => writeFileSync(join(home, '.config/wangcai/init.ts'), `export default {
  workspaces: [${JSON.stringify({ id: provider.id, directory: provider.directory })}],
  tabs: [],
  keys: {
    '<leader>ww': { desc: '左右分屏', global: true, command: 'split' },
  },
  commands: {
    split: async ({ workspaces, createWindow }) => {
      const rows = await workspaces();
      await createWindow({ workspaceId: rows[0].id, title: rows[0].label, position: 'left' });
      await createWindow({ workspaceId: rows[1].id, title: rows[1].label, position: 'right' });
    },
  },
};
`);

const windowKeys = async (page) => (await page.evaluate(() => window.wangcai.call('keymap')))
  .bindings.filter((binding) => binding.id.startsWith('core:window/'))
  .map((binding) => binding.keys);

test('detached windows get reusable numbers, switch with leader w<number>, and show their number', { timeout: 180000 }, () =>
  withHome('wangcai-window-numbers', lists, async ({ home, open }) => {
    writeInit(home);
    const { desktop, page, close } = await open();
    const errors = watch(page);
    try {
      await page.locator('.workspace[data-workspace="w1"]').waitFor();
      await press(page, 'Control+Space', 'w', 'w');
      const waitWindow = async (marker) => {
        let found;
        await until(() => {
          found = desktop.windows().find((candidate) => candidate.url().includes(marker));
          return Boolean(found);
        });
        return found;
      };
      const first = await waitWindow('?detached=w1');
      const second = await waitWindow('?detached=w2');
      watch(first, errors);
      watch(second, errors);
      await first.locator('.titlebar-workspace').waitFor();
      await second.locator('.titlebar-workspace').waitFor();
      assert.equal(await first.locator('.titlebar-window-number').textContent(), '1');
      assert.equal(await second.locator('.titlebar-window-number').textContent(), '2');
      const titlebarOrder = await first.locator('.desktop-titlebar-status').evaluate((status) =>
        [...status.children].map((child) => child.className));
      assert.equal(titlebarOrder[0], 'titlebar-window-number');
      assert.ok(titlebarOrder[1].includes('titlebar-workspace'));
      const badgeBox = await first.locator('.titlebar-window-number').boundingBox();
      const workspaceBox = await first.locator('.titlebar-workspace').boundingBox();
      assert.ok(badgeBox.x < workspaceBox.x, 'the number sits before the workspace information');
      assert.equal(await first.evaluate(() => window.wangcai.call('window-number')), 1);
      assert.equal(await second.evaluate(() => window.wangcai.call('window-number')), 2);
      await until(async () => JSON.stringify(await windowKeys(page)) === JSON.stringify(['<leader>w0', '<leader>w1', '<leader>w2']));
      await until(async () => JSON.stringify(await windowKeys(first)) === JSON.stringify(['<leader>w0', '<leader>w1', '<leader>w2']));

      const installFocusSpies = () => desktop.evaluate(({ BrowserWindow }) => {
        globalThis.focusCalls = [];
        for (const win of BrowserWindow.getAllWindows()) {
          const url = win.webContents.getURL();
          const id = url.includes('?detached=w1') ? 'w1' : url.includes('?detached=w2') ? 'w2' : 'main';
          win.focus = () => { globalThis.focusCalls.push(id); };
        }
      });
      const focusCalls = () => desktop.evaluate(() => globalThis.focusCalls);
      await installFocusSpies();
      await press(page, 'Control+Space', 'w', '1');
      await until(async () => (await focusCalls()).at(-1) === 'w1');
      await press(second, 'Control+Space', 'w', '0');
      await until(async () => (await focusCalls()).at(-1) === 'main');
      await press(first, 'Control+Space', 'w', '2');
      await until(async () => (await focusCalls()).at(-1) === 'w2');

      const firstClosed = first.waitForEvent('close');
      await desktop.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('?detached=w1'))?.close();
      });
      await firstClosed;
      await until(async () => !(await windowKeys(page)).includes('<leader>w1'));
      await until(async () => !(await windowKeys(second)).includes('<leader>w1'));

      const reopened = desktop.waitForEvent('window');
      await press(page, 'Control+Space', 'w', 'w');
      const replacement = await reopened;
      watch(replacement, errors);
      await replacement.locator('.titlebar-workspace').waitFor();
      assert.equal(await replacement.locator('.titlebar-window-number').textContent(), '1');
      await until(async () => (await windowKeys(page)).includes('<leader>w1'));
      await until(async () => (await windowKeys(replacement)).includes('<leader>w2'));
      await installFocusSpies();
      await press(page, 'Control+Space', 'w', '1');
      await until(async () => (await focusCalls()).at(-1) === 'w1');
      await press(replacement, 'Control+Space', 'w', '0');
      await until(async () => (await focusCalls()).at(-1) === 'main');
      assert.deepEqual(errors, []);
    } finally {
      // Teardown may race a window that already closed during the case.
      await close().catch(() => {});
    }
  }));

test('window numbers above 9 keep their number without a shortcut and still recycle', { timeout: 180000 }, () =>
  withHome('wangcai-window-numbers-over-nine', { workspaces: [manyProvider], tabs: [] }, async ({ home, open }) => {
    writeFileSync(join(home, '.config/wangcai/init.ts'), `export default {
  workspaces: [${JSON.stringify({ id: manyProvider.id, directory: manyProvider.directory })}],
  tabs: [],
  keys: {
    '<leader>ww': { desc: '全部分离', global: true, command: 'all' },
  },
  commands: {
    all: async ({ workspaces, createWindow }) => {
      for (const row of await workspaces()) await createWindow({ workspaceId: row.id, title: row.label });
    },
  },
};
`);
    const { desktop, page, close } = await open();
    const errors = watch(page);
    try {
      await page.locator('.workspace[data-workspace="w1"]').waitFor();
      await press(page, 'Control+Space', 'w', 'w');
      await until(async () => await desktop.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().length === 11), { timeout: 120000 });
      const waitWindow = async (id) => {
        let found;
        await until(() => {
          found = desktop.windows().find((candidate) => candidate.url().endsWith(`?detached=${id}`));
          return Boolean(found);
        });
        return found;
      };
      const ninth = await waitWindow('w9');
      const tenth = await waitWindow('w10');
      watch(ninth, errors);
      watch(tenth, errors);
      await tenth.locator('.titlebar-workspace').waitFor();
      assert.equal(await tenth.locator('.titlebar-window-number').textContent(), '10');
      assert.equal(await tenth.evaluate(() => window.wangcai.call('window-number')), 10);
      const keys = ['<leader>w0', ...Array.from({ length: 9 }, (_, index) => `<leader>w${index + 1}`)];
      await until(async () => JSON.stringify(await windowKeys(page)) === JSON.stringify(keys));

      await desktop.evaluate(({ BrowserWindow }) => {
        globalThis.focusCalls = [];
        for (const win of BrowserWindow.getAllWindows()) {
          const url = win.webContents.getURL();
          const id = url.match(/\?detached=(.*)$/)?.[1] ?? 'main';
          win.focus = () => { globalThis.focusCalls.push(id); };
        }
      });
      const focusCalls = () => desktop.evaluate(() => globalThis.focusCalls);
      for (const number of [3, 4, 5, 6, 7, 8, 9]) {
        await press(page, 'Control+Space', 'w', String(number));
        await until(async () => (await focusCalls()).at(-1) === `w${number}`);
      }
      await press(tenth, 'Control+Space', 'w', '0');
      await until(async () => (await focusCalls()).at(-1) === 'main');

      const fifth = await waitWindow('w5');
      const fifthClosed = fifth.waitForEvent('close');
      await desktop.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('?detached=w5'))?.close();
      });
      await fifthClosed;
      const reopened = desktop.waitForEvent('window');
      await press(page, 'Control+Space', 'w', 'w');
      const replacement = await reopened;
      await replacement.locator('.titlebar-window-number').waitFor();
      assert.equal(await replacement.locator('.titlebar-window-number').textContent(), '5');
      assert.equal(await replacement.evaluate(() => window.wangcai.call('window-number')), 5);
      await until(async () => JSON.stringify(await windowKeys(page)) === JSON.stringify(keys));
      assert.deepEqual(errors, []);
    } finally {
      // Teardown may race a window that already closed during the case.
      await close().catch(() => {});
    }
  }));
