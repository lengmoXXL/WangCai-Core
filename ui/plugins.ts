import type { Profile } from '@lengmoxxl/sdk';
import type { Dispose, Logger, UiContext } from '@lengmoxxl/sdk/channel';
import { previewMessage, previewUrl, type PluginInfo } from '@lengmoxxl/sdk/bridge';
import { uiTopic, windowTopic } from '../main/topics';
import { call } from './bridge';

type OpenView = (register?: UiContext['host']['tabs']) => Promise<void>;

interface PluginModule {
  title?: string;
  mount(container: HTMLElement, context: UiContext): void | Dispose | Promise<void | Dispose>;
  open?(context: UiContext): void | Promise<void>;
}

// Each scope must surround the page so a plugin can style the page itself as well as its children.
export function pluginPage(id: string, className: 'plugin' | 'sidebar-panel') {
  const scopeRoot = document.createElement('div');
  scopeRoot.dataset.pluginScope = id;
  const page = document.createElement('section');
  page.className = className;
  page.dataset.plugin = id;
  page.tabIndex = -1;
  scopeRoot.append(page);
  return { scopeRoot, page };
}

// Closing a window or a tab cannot wait for asynchronous plugin cleanup.
export async function disposeSafely(dispose: Dispose) {
  try { await dispose(); } catch (error) { console.error(error); }
}

export async function mountPlugin(main: HTMLElement, plugin: PluginInfo, profile: Profile, tabs: UiContext['host']['tabs']) {
  const { id, ui, error } = plugin;
  if (!ui && !error) return;
  const { scopeRoot, page } = pluginPage(id, 'plugin');
  main.append(scopeRoot);
  const notify: UiContext['notify'] = {
    info: (message) => void call('notify', id, 'info', message).catch(console.error),
    warn: (message) => void call('notify', id, 'warn', message).catch(console.error),
    error: (message) => void call('notify', id, 'error', message).catch(console.error),
  };
  const fail = async (message: string, undo?: Dispose) => {
    notify.error(message);
    await undo?.();
    page.hidden = false;
    page.className = 'plugin-error';
    page.textContent = `${id}: ${message}`;
  };
  if (error) return fail(error);

  const subscriptions = new Set<() => void>();
  const subscribe: UiContext['global']['subscribe'] = (topic, callback) => {
    const off = window.wangcai.subscribe(topic, callback as (data: unknown) => void);
    subscriptions.add(off);
    return () => { if (subscriptions.delete(off)) off(); };
  };
  const logger = (name?: string): Logger => ({
    info: (message) => void call('log', id, name, 'info', message).catch(console.error),
    warn: (message) => void call('log', id, name, 'warn', message).catch(console.error),
    error: (message) => void call('log', id, name, 'error', message).catch(console.error),
  });
  const context: UiContext = {
    global: {
      publish: (event, data) => call('publish', event, data),
      subscribe,
    },
    window: {
      publish: (event, data) => call('publish', event, data, 'window'),
      subscribe: (topic, callback) => subscribe(windowTopic(topic), callback as (data: unknown) => void),
    },
    ui: {
      request: (method, params) => call('request', id, method, params),
      subscribe: (topic, callback) => subscribe(uiTopic(id, topic), callback),
    },
    log: { ...logger(), file: logger },
    notify,
    host: {
      config: { ...profile, ...plugin.config },
      preview: { url: previewUrl, message: previewMessage },
      tabs,
      open: (url) => call('open', url),
    },
  };
  let stylesheet: HTMLLinkElement | undefined;
  let unmount: void | Dispose;
  const cleanup = async () => {
    for (const off of subscriptions) off();
    subscriptions.clear();
    try { await unmount?.(); } finally { stylesheet?.remove(); }
  };
  try {
    if (plugin.css) {
      const link = document.createElement('link');
      stylesheet = link;
      link.rel = 'stylesheet';
      link.href = plugin.css;
      await new Promise<void>((resolve, reject) => {
        link.onload = () => resolve();
        link.onerror = () => reject(new Error('Cannot load plugin stylesheet'));
        document.head.append(link);
      });
    }
    const module: PluginModule = await import(/* @vite-ignore */ ui!);
    const openView = module.open?.bind(module);
    if (openView) page.hidden = true;
    if (plugin.workspaces && !openView) {
      page.dataset.workspacePage = '';
      page.hidden = true;
    }
    unmount = await module.mount(page, context);
    // A failed open leaves the plugin mounted. Its other tabs still need their styles and subscriptions.
    const open: OpenView | undefined = openView && (async (register) => {
      const scoped = register ? { ...context, host: { ...context.host, tabs: register } } : context;
      try { await openView(scoped); }
      catch (error) {
        notify.error(error instanceof Error ? error.message : String(error));
        // The tab strip needs the rejection to know the default open failed.
        throw error;
      }
    });
    return {
      title: module.title ?? id, open,
      async dispose() {
        try { await cleanup(); } finally { scopeRoot.remove(); }
      },
    };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error), cleanup);
  }
}
