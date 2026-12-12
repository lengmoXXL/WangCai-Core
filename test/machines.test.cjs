const assert = require('node:assert/strict');
const { test } = require('node:test');
const { withWindow } = require('@lengmoxxl/wangcai-testkit');
const { plugin } = require('./plugin.cjs');

test('a cancelled request leaves the other caller connected, regardless of which one started the connection', () => {
  const probe = plugin('cancellation', { 'main.cjs': `
exports.activate = ({ connect, ui }) => {
  ui.handle('open', async (cancel) => {
    const callers = [new AbortController(), new AbortController()];
    const results = Promise.allSettled(callers.map(({ signal }) => connect({}, signal)));
    // Both calls have reached the same async agent startup when this turn ends.
    await new Promise(resolve => setImmediate(resolve));
    for (const index of cancel) callers[index].abort();
    const settled = await results;
    const statuses = settled.map(result => result.status === 'fulfilled' ? result.value.state.status : result.status);
    const held = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
    const shared = new Set(held).size < 2;
    for (const node of held) node.disconnect();
    return { statuses, shared, released: held.every(node => node.state.status === 'disconnected') };
  });
};
` });
  return withWindow('wangcai-connect-cancel', { tabs: [probe] }, async ({ page, errors }) => {
    const open = (cancel) => page.evaluate(indices => window.wangcai.call('request', 'cancellation', 'open', indices), cancel);
    for (const cancel of [[0], [1], [0, 1], []]) {
      assert.deepEqual(await open(cancel), {
        statuses: [0, 1].map(index => cancel.includes(index) ? 'rejected' : 'connected'),
        shared: true, released: true,
      });
    }
    assert.deepEqual(errors, []);
  });
});
