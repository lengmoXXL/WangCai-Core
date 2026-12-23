import type { Profile, Theme } from '@lengmoxxl/sdk';
import type { Dispose } from '@lengmoxxl/sdk/channel';
import { fullscreenTopic, uiFont, type PluginInfo } from '@lengmoxxl/sdk/bridge';
import { agentDownload } from './agent';
import { call } from './bridge';
import { installsPage } from './installs';
import { bindWindowKeys, handKeysTo, visiblePageOf } from './keymap';
import { sidebarDividers } from './layout';
import { notifications } from './notify';
import { disposeSafely, mountPlugin } from './plugins';
import { prompts } from './prompt';
import { trackScrollbars } from './scroll';
import { sidebarTabs } from './tabs';
import { workspaceSidebar } from './workspace-sidebar';
import { windowTopic } from '../main/topics';
import type { KeymapPayload } from '../main/keymap';
import type { FontConfig } from '../main/wangcai.api';
import './style.css';

const pinned = new URLSearchParams(location.search).get('detached') ?? undefined;

const root = document.getElementById('root')!;
const disposers: Dispose[] = [];
let closing = false;
window.addEventListener('beforeunload', () => {
  closing = true;
  for (const dispose of disposers.reverse()) void disposeSafely(dispose);
});

async function start() {
  const reportFocus = () => { void call('window-focused').catch(console.error); };
  window.addEventListener('focus', reportFocus);
  disposers.push(() => window.removeEventListener('focus', reportFocus));
  // A window that opens already focused held focus before this listener existed.
  if (document.hasFocus()) reportFocus();
  disposers.push(trackScrollbars());
  if (pinned) {
    root.classList.add('detached-window');
    const titlebar = document.createElement('div');
    titlebar.className = 'desktop-titlebar';
    const status = document.createElement('div');
    status.className = 'desktop-titlebar-status';
    titlebar.append(status);
    document.body.prepend(titlebar);
  }
  // Set the window's appearance before plugins load, so the install page is styled while they are still building.
  const { font = {}, ...profile } = await call<Profile & { font?: FontConfig }>('config');
  document.documentElement.style.setProperty('--wc-font', font.family ?? uiFont);
  if (font.size !== undefined) document.body.style.fontSize = `${font.size}px`;
  if (font.lineHeight !== undefined) document.body.style.lineHeight = String(font.lineHeight);
  const applyTheme = (theme: Theme) => {
    for (const [token, color] of Object.entries(theme)) document.documentElement.style.setProperty(`--wc-${token}`, color);
    // The browser's own widgets read the scheme rather than the tokens, so it is derived from the background again.
    const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.map(Number);
    document.documentElement.style.colorScheme = r * 299 + g * 587 + b * 114 > 128_000 ? 'light' : 'dark';
  };
  applyTheme(profile.theme);
  disposers.push(window.wangcai.subscribe('theme', (theme) => applyTheme(theme as Theme)));
  const applyChrome = (fullscreen: unknown) => {
    if (fullscreen === true) document.documentElement.style.setProperty('--wc-chrome', '0px');
    else document.documentElement.style.removeProperty('--wc-chrome');
  };
  disposers.push(window.wangcai.subscribe(fullscreenTopic, applyChrome));
  applyChrome(await call<boolean>('fullscreen'));
  root.append(installsPage());
  const main = document.createElement('main');
  main.className = 'desktop-main';
  let mainCollapsed = false;
  const plugins = await call<PluginInfo[]>('plugins');
  if (!plugins.length) main.textContent = '未安装插件';
  main.append(agentDownload());
  // Notifications and shortcut hints share a column so neither covers the other.
  const corner = document.createElement('div');
  corner.className = 'corner';
  document.body.append(corner);
  disposers.push(notifications(corner));
  disposers.push(bindWindowKeys(await call<KeymapPayload>('keymap'), corner));
  disposers.push(prompts(root));
  // The tab strip only needs the workspace page when handing focus back to it.
  const tabStrip = await sidebarTabs(root, () => mainCollapsed ? undefined : workspaceColumn.pageInFront());
  const providers = plugins.filter((plugin) => plugin.workspaces && !plugin.error).map((plugin) => plugin.id);
  const workspaceColumn = await workspaceSidebar({
    root,
    providers,
    tabs: tabStrip,
    closing: () => closing,
    disposers,
    pinned,
    titlebar: pinned ? document.querySelector<HTMLElement>('.desktop-titlebar-status') ?? undefined : undefined,
  });
  workspaceColumn.element.hidden = pinned !== undefined;
  root.append(workspaceColumn.element, main, tabStrip.element);
  sidebarDividers(root, workspaceColumn.element, tabStrip.element, disposers);
  const mainToggle = document.createElement('button');
  mainToggle.className = 'sidebar-toggle main-toggle';
  mainToggle.textContent = '◧';
  mainToggle.setAttribute('aria-label', '切换 terminal-agent');
  mainToggle.setAttribute('aria-expanded', 'true');
  const setMainCollapsed = (collapsed: boolean, focusPage = true) => {
    mainCollapsed = collapsed;
    root.classList.toggle('main-collapsed', collapsed);
    main.hidden = collapsed;
    mainToggle.setAttribute('aria-expanded', String(!collapsed));
    if (collapsed) {
      if (tabStrip.takesKeys()) tabStrip.takeKeys();
      else if (pinned === undefined) workspaceColumn.takeKeys();
      else mainToggle.focus();
    } else if (focusPage) {
      const page = workspaceColumn.pageInFront();
      if (page) handKeysTo(page);
    }
  };
  const toggleMain = () => { if (!mainToggle.disabled) setMainCollapsed(!mainCollapsed); };
  mainToggle.onclick = toggleMain;
  root.insertBefore(mainToggle, root.querySelector('.sidebar-toggle'));
  const syncMainToggle = () => { mainToggle.disabled = pinned !== undefined && tabStrip.element.hidden; };
  const tabObserver = new MutationObserver(() => {
    syncMainToggle();
    if (pinned !== undefined && mainCollapsed && tabStrip.element.hidden) setMainCollapsed(false);
  });
  tabObserver.observe(tabStrip.element, { attributes: true, attributeFilter: ['hidden'] });
  disposers.push(() => tabObserver.disconnect());
  syncMainToggle();
  // The order here matches the window. Skip panes that have no page to focus.
  const panes = [
    ...(pinned === undefined ? [{ element: workspaceColumn.element, takes: () => true, take: workspaceColumn.takeKeys }] : []),
    { element: main, takes: () => !mainCollapsed && workspaceColumn.pageInFront() !== undefined, take: () => handKeysTo(workspaceColumn.pageInFront()) },
    { element: tabStrip.element, takes: tabStrip.takesKeys, take: tabStrip.takeKeys },
  ];
  const moveKeys = (step: -1 | 1) => {
    const at = panes.findIndex((pane) => pane.element.contains(document.activeElement));
    for (let index = (at < 0 ? 1 : at) + step; index >= 0 && index < panes.length; index += step) {
      if (!panes[index].takes()) continue;
      panes[index].take();
      return;
    }
    if (step === -1 && pinned !== undefined) void call('focus-workspace-sidebar').catch(console.error);
  };
  disposers.push(window.wangcai.subscribe(windowTopic('core:focus-left'), () => moveKeys(-1)));
  disposers.push(window.wangcai.subscribe(windowTopic('core:focus-right'), () => moveKeys(1)));
  disposers.push(window.wangcai.subscribe(windowTopic('core:focus-sidebar'), () => workspaceColumn.takeKeys()));
  disposers.push(window.wangcai.subscribe(windowTopic('core:toggle-main'), toggleMain));
  disposers.push(window.wangcai.subscribe(windowTopic('core:toggle-sidebar'), () => tabStrip.toggleSidebar()));

  for (const plugin of plugins) {
    const view = await mountPlugin(main, plugin, profile, (options) => tabStrip.open(plugin.id, options));
    if (!view) continue;
    if (closing) { await view.dispose(); return; }
    disposers.push(view.dispose);
    const { open } = view;
    if (!open) continue;
    tabStrip.register(plugin.id, view.title, open);
  }
  disposers.push(window.wangcai.subscribe(windowTopic('core:show-view'), (value) => {
    const plugin = (value as { plugin?: unknown } | undefined)?.plugin;
    if (typeof plugin !== 'string') return;
    if (tabStrip.reveal(plugin)) return;
    if (mainCollapsed && providers.includes(plugin)) setMainCollapsed(false, false);
    if (!workspaceColumn.reveal(plugin)) handKeysTo(visiblePageOf(plugin));
  }));
  disposers.push(tabStrip.dispose);
  // The first workspace can be selected before its plugin draws a page to take the keys.
  if (document.activeElement === document.body) tabStrip.takeKeys();
}
void start().catch((error) => { root.textContent = String(error); });
