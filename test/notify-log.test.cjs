const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { withWindow } = require('@lengmoxxl/wangcai-testkit');
const { plugin, mockWorkspace } = require('./core-ui.cjs');

// A plugin that speaks through the unified API in both realms: its main.cjs logs and notifies on a method call, its
// ui.js on mount.
const notifier = plugin('notifier', {
  'main.cjs': `exports.activate = (context) => {
  context.ui.handle('workspaces', () => []);
  context.ui.handle('go', () => {
    context.log.info('plain line');
    context.log.file('lsp').warn('named line');
    context.notify.warn('警告卡片');
    context.notify.error('错误卡片');
  });
};
`,
  'ui.js': `export function mount(container, context) {
  context.log.file('ui').info('from ui');
  context.notify.info('界面卡片');
  return () => {};
}
`,
});

test('notifications carry their level and every line lands in the log', { timeout: 240000 }, () => withWindow('wangcai-notify-log', {
  workspaces: [mockWorkspace(), notifier],
}, async ({ page, errors, home }) => {
  await page.locator('.notification.info', { hasText: '界面卡片' }).waitFor();
  await page.evaluate(() => window.wangcai.call('request', 'notifier', 'go'));
  await page.locator('.notification.warn', { hasText: '警告卡片' }).waitFor();
  await page.locator('.notification.error', { hasText: '错误卡片' }).waitFor();
  // A repeat of the same news while its card is still up is dropped.
  await page.evaluate(() => window.wangcai.call('request', 'notifier', 'go'));
  assert.equal(await page.locator('.notification.warn').count(), 1);
  const logs = join(home, '.local/share/wangcai/logs');
  const main = readFileSync(join(logs, 'notifier.log'), 'utf8');
  assert.match(main, /\[info\] plain line/);
  assert.match(main, /\[warn\] 警告卡片/);
  assert.match(main, /\[error\] 错误卡片/);
  assert.match(readFileSync(join(logs, 'notifier.lsp.log'), 'utf8'), /\[warn\] named line/);
  assert.match(readFileSync(join(logs, 'notifier.ui.log'), 'utf8'), /\[info\] from ui/);
  assert.deepEqual(errors, []);
}));
