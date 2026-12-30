const { test } = require('node:test');
const assert = require('node:assert/strict');
const { withWindow } = require('@lengmoxxl/wangcai-testkit');

test('the main pane toggle collapses the main pane and hands its width to the sidebar', { timeout: 180000 }, () => withWindow('wangcai-main-collapse', {}, async ({ page }) => {
  const mainToggle = page.getByRole('button', { name: '切换主区域' });
  const sidebarToggle = page.getByRole('button', { name: '切换右侧栏' });
  const mainToggleBox = await mainToggle.boundingBox();
  const sidebarToggleBox = await sidebarToggle.boundingBox();
  assert.ok(mainToggleBox.x + mainToggleBox.width <= sidebarToggleBox.x, 'the main pane toggle sits left of the tab toggle');
  await sidebarToggle.click();
  await page.locator('.sidebar-right').waitFor({ state: 'visible' });
  const before = await page.locator('.sidebar-right').boundingBox();
  await mainToggle.click();
  await page.locator('.desktop-main').waitFor({ state: 'hidden' });
  assert.equal(await mainToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.sidebar-left').isVisible(), true);
  const after = await page.locator('.sidebar-right').boundingBox();
  assert.ok(after.width > before.width + 100, `the sidebar grew from ${before.width} to ${after.width}`);
  assert.equal(await page.locator('.sidebar-right').evaluate(right => getComputedStyle(right, '::after').borderRadius), '8px');
  await mainToggle.click();
  await page.locator('.desktop-main').waitFor({ state: 'visible' });
  assert.equal(await mainToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('.sidebar-right').evaluate(right => getComputedStyle(right, '::after').borderRadius), '0px 8px 8px 0px');
  const restored = await page.locator('.sidebar-right').boundingBox();
  assert.ok(Math.abs(restored.width - before.width) < 2, `the sidebar returned from ${after.width} to ${restored.width}, expected ${before.width}`);
  await mainToggle.click();
  await page.locator('.desktop-main').waitFor({ state: 'hidden' });
  const leftDivider = page.getByRole('separator', { name: '调整左侧栏宽度' });
  for (let step = 0; step < 80; step += 1) await leftDivider.press('ArrowRight');
  const collapsedRootBox = await page.locator('#root').boundingBox();
  const collapsedSidebarBox = await page.locator('.sidebar-right').boundingBox();
  assert.ok(collapsedSidebarBox.x + collapsedSidebarBox.width <= collapsedRootBox.x + collapsedRootBox.width + 1, 'a widened left sidebar leaves the collapsed sidebar inside the window');
  await mainToggle.click();
  await page.locator('.desktop-main').waitFor({ state: 'visible' });
  const rootBox = await page.locator('#root').boundingBox();
  const rightBox = await page.locator('.sidebar-right').boundingBox();
  assert.ok(rightBox.x + rightBox.width <= rootBox.x + rootBox.width + 1, 'restoring the main pane leaves the sidebar inside the window');
  assert.ok(await page.locator('.desktop-main').boundingBox().then((box) => box.width >= 240), 'restoring the main pane keeps its minimum width');
  assert.ok(Math.abs(rightBox.width - before.width) < 2, `the sidebar returned from ${before.width} to ${rightBox.width}, expected ${before.width}`);
}));

test('the workspace keeps a rectangular scroll clip and reserves its border width as the sidebar toggles', { timeout: 180000 }, () => withWindow('wangcai-pane-frame', {}, async ({ page }) => {
  await page.locator('#root').evaluate(root => root.style.setProperty('--wc-pane-border-width', '2px'));
  const toggle = page.getByRole('button', { name: '切换右侧栏' });
  for (const [state, radius, width] of [
    ['visible', '8px 0px 0px 8px', '2px 0px 2px 2px'],
    ['hidden', '8px', '2px'],
  ]) {
    await toggle.click();
    await page.locator('.sidebar-right').waitFor({ state });
    const style = await page.locator('.desktop-main').evaluate(main => {
      const pane = getComputedStyle(main);
      const frame = getComputedStyle(main, '::after');
      return {
        overflow: pane.overflow, clipRadius: pane.borderRadius, padding: pane.padding,
        frameRadius: frame.borderRadius, frameWidth: frame.borderWidth,
      };
    });
    assert.equal(style.overflow, 'hidden');
    assert.equal(style.clipRadius, '0px');
    assert.equal(style.frameRadius, radius);
    assert.equal(style.frameWidth, width);
    assert.equal(style.padding, style.frameWidth);
  }
}));
