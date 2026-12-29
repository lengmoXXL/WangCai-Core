const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { test } = require('node:test');
const { until, withHome } = require('@lengmoxxl/wangcai-testkit');
const { drawnOrder, makeGroup, mockWorkspace, mockWorkspaceRow, press, rowIds, untilReading, watch } = require('./core-ui.cjs');

const provider = mockWorkspace({
  rows: ['w1', 'w2', 'w3'].map(mockWorkspaceRow),
});
const lists = { workspaces: [provider], tabs: [] };
// Mark Core as already installed, so the first window is Core's own rather than the temporary upgrade window.
const appVersion = require('../../WangCai/desktop/package.json').version;

const writeInit = (home, after = 'w2') => {
  writeFileSync(join(home, '.local/share/wangcai/app-version'), appVersion);
  writeFileSync(join(home, '.config/wangcai/init.ts'), `export default {
  workspaces: [${JSON.stringify({ id: provider.id, directory: provider.directory })}],
  tabs: [],
  keys: {
    '<leader>wn': { desc: '新建下一个工作区', global: true, command: 'next' },
  },
  commands: {
    next: ({ request }) => request('${provider.id}', 'workspace-create', { key: 'local', after: '${after}' }),
  },
};
`);
};

const groupsFile = (home) => join(home, '.local/share/wangcai/data/core/groups.json');
const storedGroups = (home) => JSON.parse(readFileSync(groupsFile(home), 'utf8'));

test('a workspace created after a grouped row joins its group right after it', { timeout: 180000 }, () =>
  withHome('wangcai-workspace-after-group', lists, async ({ home, open }) => {
    writeInit(home);
    const { page } = await open();
    const errors = watch(page);
    const rows = page.locator('.workspaces > .workspace');
    const menu = page.locator('#workspace-row-menu');
    await rows.last().waitFor();
    await makeGroup(page, '一组');
    await page.locator('.workspace[data-workspace="w2"]').click({ button: 'right' });
    await menu.getByRole('menuitem', { name: '移入 一组', exact: true }).click();
    const group = page.locator('.workspace-group');
    await untilReading(() => rowIds(group.locator('.workspace')), ['w2'], 'the row is filed into its group');

    await press(page, 'Control+Space', 'w', 'n');
    await page.evaluate(() => window.wangcai.call('publish', 'workspaces', null));
    await untilReading(() => rowIds(group.locator('.workspace')), ['w2', 'w4'], 'the new row joins the group next to its neighbor');
    await untilReading(() => rowIds(rows), ['w1', 'w3'], 'the ungrouped rows stay beside the group');
    await until(() => {
      try {
        return storedGroups(home)[0].workspaces.join() === 'w2,w4';
      } catch {
        return false;
      }
    });
    assert.deepEqual(errors, []);
  }));

test('a workspace created after an ungrouped row keeps groups anchored to their neighbors', { timeout: 180000 }, () =>
  withHome('wangcai-workspace-after-slot', lists, async ({ home, open }) => {
    mkdirSync(dirname(groupsFile(home)), { recursive: true });
    writeFileSync(groupsFile(home), JSON.stringify([{ id: 'g1', name: '甲', collapsed: false, workspaces: [], after: 2 }]));
    writeInit(home, 'w1');
    const { page } = await open();
    const errors = watch(page);
    await page.locator('.workspace[data-workspace="w3"]').waitFor();
    await untilReading(() => drawnOrder(page), ['row', 'row', '甲', 'row'], 'the group starts between the second and third rows');
    await press(page, 'Control+Space', 'w', 'n');
    await page.evaluate(() => window.wangcai.call('publish', 'workspaces', null));
    await untilReading(() => drawnOrder(page), ['row', 'row', 'row', '甲', 'row'], 'the new row lands after its neighbor without moving the group past w2');
    await untilReading(() => rowIds(page.locator('.workspaces > .workspace')), ['w1', 'w4', 'w2', 'w3'], 'the new row is drawn directly after w1');
    await until(() => {
      try {
        return storedGroups(home)[0].after === 3;
      } catch {
        return false;
      }
    });
    assert.deepEqual(errors, []);
  }));
