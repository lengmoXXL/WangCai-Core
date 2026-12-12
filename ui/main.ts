import type { Profile, Theme } from '@lengmoxxl/sdk';
import type { Dispose, Logger, TabRecord, UiContext } from '@lengmoxxl/sdk/channel';
import { fullscreenTopic, previewMessage, previewUrl, uiFont, type PluginInfo } from '@lengmoxxl/sdk/bridge';
import { agentDownload } from './agent';
import { call } from './bridge';
import { installsPage } from './installs';
import { bindWindowKeys, handKeysTo, visiblePageOf } from './keymap';
import { sidebarDividers } from './layout';
import { notifications } from './notify';
import { prompts } from './prompt';
import { sidebarTabs } from './tabs';
import { workspaceSidebar } from './workspace-sidebar';
import type { KeymapPayload } from '../main/keymap';
import type { FontConfig } from '../main/wangcai.api';
import './style.css';

const root = document.getElementById('root')!;
const disposers: Dispose[] = [];
let closing = false;
window.addEventListener('beforeunload', () => {
  closing = true;
  for (const dispose of disposers.reverse()) void dispose();
});

async function start() {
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
  // The window is asked once per load, and followed for every change after that.
  const applyChrome = (fullscreen: unknown) => {
    if (fullscreen === true) document.documentElement.style.setProperty('--wc-chrome', '0px');
    else document.documentElement.style.removeProperty('--wc-chrome');
  };
  window.wangcai.subscribe(fullscreenTopic, applyChrome);
  applyChrome(await call<boolean>('fullscreen'));
  root.append(installsPage());
  const main = document.createElement('main');
  main.className = 'desktop-main';
  const plugins = await call<PluginInfo[]>('plugins');
  // Nothing to load fills the pane rather than the window: the page above it is what reported the plugins
  // that are out.
  if (!plugins.length) main.textContent = '未安装插件';
  // The report is appended after the text an empty pane writes, which would replace it.
  main.append(agentDownload());
  // The window's bottom-right corner holds what a binding says and, under it, the hint of a prefix waiting for its next
  // key: one column, so neither covers the other.
  const corner = document.createElement('div');
  corner.className = 'corner';
  document.body.append(corner);
  disposers.push(notifications(corner));
  // Every bound sequence — Core's, the plugins' and init.ts's — is read once the plugins have activated, since they add
  // theirs.
  disposers.push(bindWindowKeys(await call<KeymapPayload>('keymap'), corner));
  disposers.push(prompts(root));
  // The tab strip is built before `workspaceColumn`, which is what knows the page the keys fall back to, so it asks for
  // that page only when it hands the keys over, once `workspaceColumn` is there.
  const tabStrip = await sidebarTabs(root, () => workspaceColumn.pageInFront());
  // The topic Core's own `<leader>w` publishes; a plugin's binding may publish it too.
  window.wangcai.subscribe('core:close-tab', () => tabStrip.closeSelected());
  const providers = plugins.filter((plugin) => plugin.workspaces && !plugin.error).map((plugin) => plugin.id);
  const workspaceColumn = await workspaceSidebar({
    root,
    providers,
    tabs: tabStrip,
    closing: () => closing,
    disposers,
  });
  root.append(workspaceColumn.element, main, tabStrip.element);
  sidebarDividers(root, workspaceColumn.element, tabStrip.element, disposers);
  // The window is three panes in a row: the list of workspaces, the page of the workspace in front, and the right
  // sidebar's tab in front. Each of the two keys hands the keys to the neighbour in its direction, stepping over a pane
  // with nowhere to put them, and the ends of the row hold them.
  const panes = [
    { element: workspaceColumn.element, takes: () => true, take: workspaceColumn.takeKeys },
    { element: main, takes: () => workspaceColumn.pageInFront() !== undefined, take: () => handKeysTo(workspaceColumn.pageInFront()) },
    { element: tabStrip.element, takes: tabStrip.takesKeys, take: tabStrip.takeKeys },
  ];
  const moveKeys = (step: -1 | 1) => {
    const at = panes.findIndex((pane) => pane.element.contains(document.activeElement));
    for (let index = (at < 0 ? 1 : at) + step; index >= 0 && index < panes.length; index += step) {
      if (!panes[index].takes()) continue;
      panes[index].take();
      return;
    }
  };
  window.wangcai.subscribe('core:focus-left', () => moveKeys(-1));
  window.wangcai.subscribe('core:focus-right', () => moveKeys(1));

  const opens = new Map<string, (record?: TabRecord, register?: UiContext['host']['tabs']) => Promise<void>>();
  for (const plugin of plugins) {
    if (!plugin.error && !plugin.ui) continue;
    // The stylesheet of a plugin is scoped to this element, which holds the container the plugin is handed: what it
    // writes reaches that container and everything in it, and nothing outside.
    const scopeRoot = document.createElement('div');
    scopeRoot.dataset.pluginScope = plugin.id;
    const container = document.createElement('section');
    container.className = 'plugin';
    container.dataset.plugin = plugin.id;
    // Focusable without a tab stop, so clicking a page puts the focus there and its local keys start working.
    container.tabIndex = -1;
    scopeRoot.append(container);
    main.append(scopeRoot);
    const subscriptions = new Set<() => void>();
    let stylesheet: HTMLLinkElement | undefined;
    let dispose: Dispose | undefined;
    const notify = {
      info: (message: string) => void call('notify', plugin.id, 'info', message),
      warn: (message: string) => void call('notify', plugin.id, 'warn', message),
      error: (message: string) => void call('notify', plugin.id, 'error', message),
    };
    const fail = async (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      notify.error(message);
      for (const off of subscriptions) off();
      await dispose?.();
      stylesheet?.remove();
      container.hidden = false;
      container.className = 'plugin-error';
      container.textContent = `${plugin.id}: ${message}`;
    };
    try {
      if (plugin.error) throw new Error(plugin.error);
      if (plugin.css) {
        stylesheet = document.createElement('link');
        stylesheet.rel = 'stylesheet';
        stylesheet.href = plugin.css;
        const loaded = new Promise<void>((resolve, reject) => {
          stylesheet!.onload = () => resolve();
          stylesheet!.onerror = () => reject(new Error('Cannot load plugin stylesheet'));
        });
        document.head.append(stylesheet);
        await loaded;
      }
      const logger = (name?: string): Logger => ({
        info: (message) => void call('log', plugin.id, name, 'info', message),
        warn: (message) => void call('log', plugin.id, name, 'warn', message),
        error: (message) => void call('log', plugin.id, name, 'error', message),
      });
      const context: UiContext = {
        global: {
          publish: (event, data) => call('publish', event, data),
          subscribe(topic, callback) {
            const off = window.wangcai.subscribe(topic, callback as (data: unknown) => void);
            subscriptions.add(off);
            return () => { off(); subscriptions.delete(off); };
          },
        },
        ui: {
          request: (method, params) => call('request', plugin.id, method, params),
          subscribe(topic, callback) {
            const off = window.wangcai.subscribe(`${plugin.id}:${topic}`, callback as (data: unknown) => void);
            subscriptions.add(off);
            return () => { off(); subscriptions.delete(off); };
          },
        },
        log: { ...logger(), file: (name) => logger(name) },
        notify,
        host: {
          config: { ...profile, ...plugin.config },
          preview: { url: previewUrl, message: previewMessage },
          tabs: (options) => tabStrip.open(plugin.id, options),
          open: (url) => call('open', url),
        },
      };
      const module = await import(/* @vite-ignore */ plugin.ui!);
      if (module.open) container.hidden = true;
      dispose = await module.mount(container, context);
      if (module.open) {
        const open = async (record?: TabRecord, register?: UiContext['host']['tabs']) => {
          const scope = register ? { ...context, host: { ...context.host, tabs: register } } : context;
          try { await module.open(scope, record); } catch (error) { await fail(error); }
        };
        tabStrip.addView(module.title ?? plugin.id, () => { void open(); });
        opens.set(plugin.id, open);
      }
      const cleanup = async () => {
        for (const off of subscriptions) off();
        await dispose?.();
        stylesheet?.remove();
        scopeRoot.remove();
      };
      if (closing) await cleanup(); else disposers.push(cleanup);
    } catch (error) {
      await fail(error);
    }
  }
  window.wangcai.subscribe('core:show-view', async (value) => {
    const plugin = (value as { plugin?: unknown } | undefined)?.plugin;
    if (typeof plugin !== 'string') return;
    if (tabStrip.reveal(plugin)) return;
    const open = opens.get(plugin);
    if (!open) {
      if (!workspaceColumn.reveal(plugin)) handKeysTo(visiblePageOf(plugin));
      return;
    }
    await open();
  });
  disposers.push(tabStrip.dispose);
  const restored = tabStrip.restore((record, register) => opens.get(record.plugin)?.(record, register));
  // The first workspace can be selected before its plugin draws a page to take the keys.
  if (document.activeElement === document.body) tabStrip.takeKeys();
  await restored;
}
void start().catch((error) => { root.textContent = String(error); });
