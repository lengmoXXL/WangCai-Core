import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coreScheme, fullscreenTopic, link, pluginPageTopic, previewUrl } from '@lengmoxxl/sdk/bridge';
import type { CoreHost, HostBrowser, HostWindow, WindowOpenRequest } from './host';
import { externalTarget } from './protocols';

type WindowManagerOptions = {
  host: Pick<CoreHost, 'paths' | 'openExternal'> & { browser: HostBrowser };
  background: string;
  dispatch: (window: string, method: string, ...args: unknown[]) => unknown;
  closed: (window: string) => void;
  beforeCloseMain: () => Promise<void>;
};

export const createWindowManager = ({ host, background, dispatch, closed, beforeCloseMain }: WindowManagerOptions) => {
  const browser = host.browser;
  const windows = new Map<string, HostWindow>();
  const windowIds = new Map<number, string>();
  const fullscreenStates = new Map<string, boolean>();
  const statePath = join(host.paths.storage, 'window-state.json');

  const send = (topic: string, data?: unknown, windowId?: string) => {
    if (windowId !== undefined) {
      const win = windows.get(windowId);
      if (win && !win.isDestroyed()) win.webContents.send(link.channel, topic, data);
      return;
    }
    for (const win of windows.values()) if (!win.isDestroyed()) win.webContents.send(link.channel, topic, data);
  };

  const registerWindow = (id: string, win: HostWindow) => {
    windows.set(id, win);
    windowIds.set(win.webContents.id, id);
    fullscreenStates.set(id, false);
  };

  const attachWindow = (id: string, win: HostWindow) => {
    win.on('enter-full-screen', () => { fullscreenStates.set(id, true); send(fullscreenTopic, true, id); });
    win.on('leave-full-screen', () => { fullscreenStates.set(id, false); send(fullscreenTopic, false, id); });
    win.webContents.on('before-input-event', (event, input) => {
      if (!input.meta || input.control || input.alt || input.type !== 'keyDown') return;
      const key = input.key.toLowerCase();
      if (key !== 'c' && key !== 'v' && key !== 'a') return;
      event.preventDefault();
      if (key === 'c') win.webContents.copy();
      else if (key === 'v') win.webContents.paste();
      else win.webContents.selectAll();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void host.openExternal(url).catch(() => undefined);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame) return;
      if (!event.frame?.url.startsWith(previewUrl)) {
        if (/^https?:/i.test(event.url)) event.preventDefault();
        return;
      }
      // Wrapped external links go to the preview scheme handler, which opens the browser and keeps the document.
      if (externalTarget(event.url)) return;
      event.preventDefault();
      if (/^https?:/i.test(event.url)) void host.openExternal(event.url).catch(() => undefined);
    });
  };

  const focus = (id: string) => {
    const win = windows.get(id);
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };

  const open = async (request: WindowOpenRequest) => {
    if (windows.has(request.id)) return;
    const options = request.options ?? {};
    const offset = options.offset ?? {};
    const mainWindow = windows.get('main');
    const at = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : undefined;
    const parent = options.parent && mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const detached = new browser.BrowserWindow({
      width: options.width ?? 980, height: options.height ?? 720,
      x: at ? at.x + (offset.x ?? 32) : undefined, y: at ? at.y + (offset.y ?? 32) : undefined,
      minWidth: options.minWidth ?? 740, minHeight: options.minHeight ?? 460,
      parent,
      backgroundColor: background,
      title: request.title ? `旺财 — ${request.title}` : '旺财', titleBarStyle: 'hiddenInset',
      show: !browser.unfocused, focusable: !browser.unfocused,
      webPreferences: { preload: browser.preload },
    });
    const contentId = detached.webContents.id;
    registerWindow(request.id, detached);
    attachWindow(request.id, detached);
    detached.on('page-title-updated', (event) => event.preventDefault());
    if (browser.unfocused) detached.showInactive();
    detached.on('closed', () => {
      windows.delete(request.id);
      windowIds.delete(contentId);
      fullscreenStates.delete(request.id);
      closed(request.id);
    });
    try {
      const page = request.path ?? `index.html?detached=${encodeURIComponent(request.workspaceId)}`;
      await detached.loadURL(`${coreScheme}://core/${page.replace(/^\/+/, '')}`);
    } catch (error) {
      if (!detached.isDestroyed()) detached.destroy();
      throw error;
    }
  };

  const createMain = async () => {
    const { maximized, ...bounds } = existsSync(statePath)
      ? JSON.parse(readFileSync(statePath, 'utf8')) as { maximized?: boolean; width?: number; height?: number; x?: number; y?: number }
      : { width: 1180, height: 780 };
    const win = new browser.BrowserWindow({
      ...bounds, minWidth: 740, minHeight: 460,
      backgroundColor: background, title: '旺财', titleBarStyle: 'hiddenInset',
      show: !browser.unfocused, focusable: !browser.unfocused,
      webPreferences: { preload: browser.preload },
    });
    const contentId = win.webContents.id;
    registerWindow('main', win);
    attachWindow('main', win);
    if (browser.unfocused) win.showInactive();
    if (maximized) win.maximize();
    let closingMain = false;
    let readyToCloseMain = false;
    win.on('close', (event) => {
      if (!readyToCloseMain) {
        event.preventDefault();
        if (closingMain) return;
        closingMain = true;
        void beforeCloseMain().catch((error) => console.error('Window close:', error)).finally(() => {
          readyToCloseMain = true;
          if (!win.isDestroyed()) win.close();
        });
        return;
      }
      if (!win.isDestroyed()) {
        writeFileSync(`${statePath}.tmp`, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
        renameSync(`${statePath}.tmp`, statePath);
      }
    });
    win.on('closed', () => {
      windows.delete('main');
      windowIds.delete(contentId);
      fullscreenStates.delete('main');
      closed('main');
    });
    browser.Menu.setApplicationMenu(browser.Menu.buildFromTemplate([
      { label: '旺财', submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'quit' },
      ] },
      { label: '视图', submenu: [
        { label: '插件', click: () => send(pluginPageTopic, undefined, 'main') },
      ] },
    ]));
    browser.ipcMain.handle(link.invoke, (event, method, ...args) => dispatch(windowIds.get(event.sender.id) ?? 'main', method, ...args));
    await win.loadURL(`${coreScheme}://core/index.html`);
  };

  return {
    send,
    createMain,
    open,
    focus,
    close: (id: string) => { windows.get(id)?.close(); },
    reload: () => { for (const win of windows.values()) if (!win.isDestroyed()) win.webContents.reload(); },
    fullscreen: (id = 'main') => fullscreenStates.get(id) ?? false,
  };
};
