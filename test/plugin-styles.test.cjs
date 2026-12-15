const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withHome } = require('@lengmoxxl/wangcai-testkit');
const { mockWorkspace, mockWorkspaceRow, openView, plugin, watch } = require('./core-ui.cjs');

// A view that puts a class of its own on the container Core hands it and draws one line of a class every plugin here
// uses, with a stylesheet that colours both. The stylesheet also reaches for the window's own workspace list, which is
// what a plugin must not be able to style.
const shared = (id, colour) => plugin(id, {
  'ui.js': `function draw(container) {
  container.classList.add('shared-root');
  const line = document.createElement('div');
  line.className = 'shared';
  line.textContent = ${JSON.stringify(id)};
  container.append(line);
  return () => { container.classList.remove('shared-root'); line.remove(); };
}
export const title = ${JSON.stringify(id)};
export function mount() {}
export function open(context) { context.host.tabs({ id: ${JSON.stringify(id)}, title: ${JSON.stringify(id)}, mount: (container) => ({ dispose: draw(container) }) }); }
`,
  'ui.css': `.shared-root { background-color: ${colour}; }\n.shared { color: ${colour}; }\n.workspaces { outline: 1px solid rgb(9, 9, 9); }\n`,
});

test('a plugin stylesheet reaches the pages of its own plugin and nothing else', { timeout: 180000 }, () => withHome('wangcai-plugin-styles', {
  workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
  tabs: [shared('one', 'rgb(1, 2, 3)'), shared('two', 'rgb(4, 5, 6)')],
}, async ({ open }) => {
  const { page } = await open();
  const errors = watch(page);
  await openView(page, 'one');
  await openView(page, 'two');
  const panel = (id) => page.locator(`.sidebar-panel[data-plugin=${id}]`);
  const line = (id) => panel(id).locator('.shared');
  const painted = (locator, property) => locator.evaluate((element, name) => getComputedStyle(element)[name], property);
  await line('two').waitFor();
  // Both panels and both lines answer to the same classes, so without a scope the stylesheet loaded last would colour
  // all four — and a scope rooted at the container would leave the panels unpainted.
  assert.equal(await painted(line('one'), 'color'), 'rgb(1, 2, 3)');
  assert.equal(await painted(line('two'), 'color'), 'rgb(4, 5, 6)');
  assert.equal(await painted(panel('one'), 'backgroundColor'), 'rgb(1, 2, 3)');
  assert.equal(await painted(panel('two'), 'backgroundColor'), 'rgb(4, 5, 6)');
  assert.equal(await page.locator('.workspaces').evaluate((list) => getComputedStyle(list).outlineStyle), 'none');
  assert.deepEqual(errors, []);
}));

test('a plugin stylesheet stays the file it is, with what leads a stylesheet still leading it', { timeout: 180000 }, () => {
  // Scoping must preserve the encoding and byte order of the original sheet.
  const sheets = {
    latin: { lead: Buffer.from('@charset "ISO-8859-1";'), rules: Buffer.from('\n.shared::after { content: "café"; }\n', 'latin1') },
    bom: { lead: Buffer.from([0xef, 0xbb, 0xbf]), rules: Buffer.from('.shared::after { content: "café"; }\n') },
    wide: { lead: Buffer.from([0xff, 0xfe]), rules: Buffer.from('\n.shared::after { content: "café"; }\n', 'utf16le') },
    big: { lead: Buffer.from([0xfe, 0xff]), rules: Buffer.from('\n.shared::after { content: "café"; }\n', 'utf16le').swap16() },
  };
  const pageUi = (id) => `export const title = ${JSON.stringify(id)};
export function mount() {}
export function open(context) { context.host.tabs({ id: ${JSON.stringify(id)}, title: ${JSON.stringify(id)}, mount: () => ({ dispose() {} }) }); }
`;
  return withHome('wangcai-plugin-stylesheet', {
    workspaces: [mockWorkspace({ rows: [mockWorkspaceRow('w1')] })],
    tabs: Object.keys(sheets).map((id) => plugin(id, {
      'ui.js': pageUi(id),
      'ui.css': Buffer.concat([sheets[id].lead, sheets[id].rules]),
    })),
  }, async ({ open }) => {
    const { page } = await open();
    const errors = watch(page);
    for (const [id, { lead, rules }] of Object.entries(sheets)) {
      // The page loads it as a file of the plugin's own, which is what a relative url() in it is read against.
      const href = await page.locator(`link[rel=stylesheet][href$="/${id}/ui.css"]`).getAttribute('href');
      const served = Buffer.from(await page.evaluate(async (url) => [...new Uint8Array(await (await fetch(url)).arrayBuffer())], href));
      const written = (text) => id === 'big' ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, id === 'wide' ? 'utf16le' : 'utf8');
      const scope = written(`@scope ([data-plugin-scope="${id}"]) {`);
      const close = written('}');
      assert.deepEqual(served.subarray(0, lead.length), lead, `${id}: what leads the sheet stays first, as the bytes it is`);
      assert.deepEqual(served.subarray(lead.length, lead.length + scope.length), scope, `${id}: the scope opens in the sheet's own byte order`);
      assert.deepEqual(served.subarray(lead.length + scope.length, served.length - close.length), rules, `${id}: the rules are the bytes that were written`);
      assert.deepEqual(served.subarray(served.length - close.length), close, `${id}: the scope closes`);
    }
    assert.deepEqual(errors, []);
  });
});
