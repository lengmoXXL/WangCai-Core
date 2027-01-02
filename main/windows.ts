import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { coreScheme, fullscreenTopic, link, pluginPageTopic, pluginScheme, previewUrl } from '@lengmoxxl/sdk/bridge';
import type { CoreHost, HostBrowser, HostScreen, HostWindow, WindowBounds, WindowOpenRequest, WindowPosition } from './host';
import { externalTarget } from './protocols';

export const CHILD_SIZE = { width: 980, height: 720, minWidth: 740, minHeight: 460 };

// The shell contract does not lend screen yet, so in Electron Core reads it directly; a shell that lends it wins.
const electronScreen = () => {
  if (!process.versions.electron) return undefined;
  try {
    return (createRequire(__filename)('electron') as { screen?: HostScreen }).screen;
  } catch (error) {
    // Electron is present but its screen module could not be loaded; placement reports it when used.
    console.error('Electron screen unavailable:', error);
    return undefined;
  }
};

const boundsFor = (position: WindowPosition, workArea: WindowBounds, size: { width: number; height: number } = CHILD_SIZE): WindowBounds => {
  if (position === 'fill') return { ...workArea };
  if (position === 'left' || position === 'right') {
    const width = Math.floor(workArea.width / 2);
    return { x: position === 'left' ? workArea.x : workArea.x + workArea.width - width, y: workArea.y, width, height: workArea.height };
  }
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width, height,
  };
};

type WindowManagerOptions = {
  host: Pick<CoreHost, 'paths' | 'openExternal'> & { browser: HostBrowser };
  background: string;
  dispatch: (window: string, method: string, ...args: unknown[]) => unknown;
  closed: (window: string) => void;
  beforeCloseMain: () => Promise<void>;
};

export const createWindowManager = ({ host, background, dispatch, closed, beforeCloseMain }: WindowManagerOptions) => {
  const browser = host.browser;
  const screen = browser.screen ?? electronScreen();
  const windows = new Map<string, HostWindow>();
  const closing = new Set<string>();
  const windowIds = new Map<number, string>();
  const minSizes = new Map<string, { width: number; height: number }>();
  const pendingPlace = new Map<string, WindowBounds>();
  const statePath = join(host.paths.storage, 'window-state.json');

  const displayFor = (bounds?: WindowBounds) => {
    if (!screen) throw new Error('Window screen is unavailable');
    return bounds ? screen.getDisplayMatching(bounds) : screen.getPrimaryDisplay();
  };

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
  };

  const releaseWindow = (id: string, contentId: number) => {
    windows.delete(id);
    closing.delete(id);
    windowIds.delete(contentId);
    minSizes.delete(id);
    pendingPlace.delete(id);
  };

  const windowOptions = () => ({
    backgroundColor: background, titleBarStyle: 'hiddenInset',
    // On macOS an unfocusable window cannot enter native fullscreen; showInactive already keeps test windows in the background.
    show: !browser.unfocused, focusable: !browser.unfocused || process.platform === 'darwin',
    webPreferences: { preload: browser.preload },
  });

  // A child window placed on half of a small screen must be allowed to be narrower than its own minimum.
  const applyBounds = (id: string, win: HostWindow, bounds: WindowBounds) => {
    const min = minSizes.get(id);
    if (!min) throw new Error(`Unknown child window: ${id}`);
    win.setMinimumSize(Math.min(min.width, bounds.width), Math.min(min.height, bounds.height));
    win.setBounds(bounds);
  };

  const attachWindow = (id: string, win: HostWindow) => {
    win.on('enter-full-screen', () => { send(fullscreenTopic, true, id); });
    win.on('leave-full-screen', () => {
      send(fullscreenTopic, false, id);
      const bounds = pendingPlace.get(id);
      if (bounds) {
        pendingPlace.delete(id);
        applyBounds(id, win, bounds);
      }
    });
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
      if (/^https?:/i.test(url)) {
        void host.openExternal(url).catch((error: unknown) => {
          // The new-window request is denied either way; report why the browser could not open it.
          console.error('Open external link:', error);
        });
      }
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    // The origin a trusted frame was first sent to on its initial request, so a first-response redirect can only stay
    // within that same gateway origin.
    const pendingLoopback = new WeakMap<object, string>();
    const guardFrameNavigation = (event: { url: string; isMainFrame: boolean; frame: { url: string } | null; initiator?: { url: string } | null; preventDefault(): void }, redirect: boolean) => {
      if (event.isMainFrame) {
        if (redirect && !event.url.startsWith(`${coreScheme}://`)) event.preventDefault();
        return;
      }
      // A plugin's CGI preview owns a loopback HTTP virtual host per session; only a trusted page may create a frame
      // on it, and an existing frame may only navigate or redirect within that same origin.
      const loopbackOrigin = (url: string) => {
        try {
          const address = new URL(url);
          return address.protocol === 'http:' && /^[^.]+\.localhost$/.test(address.hostname) ? address.origin : undefined;
        } catch {
          // A malformed URL is not a loopback gateway origin.
          return undefined;
        }
      };
      const frameUrl = event.frame?.url ?? '';
      const frameLoopback = loopbackOrigin(frameUrl);
      const targetLoopback = loopbackOrigin(event.url);
      const freshFrame = !frameUrl || frameUrl === 'about:blank' || frameUrl.startsWith('about:srcdoc');
      if (!freshFrame && event.frame) pendingLoopback.delete(event.frame);
      if (targetLoopback) {
        if (freshFrame) {
          const initiator = event.initiator?.url ?? '';
          if (!initiator.startsWith(`${coreScheme}://`) && !initiator.startsWith(`${pluginScheme}://`)) {
            event.preventDefault();
            return;
          }
          if (redirect) {
            if (!event.frame || pendingLoopback.get(event.frame) !== targetLoopback) event.preventDefault();
            return;
          }
          if (event.frame) pendingLoopback.set(event.frame, targetLoopback);
          return;
        }
        if (frameLoopback === targetLoopback) return;
        event.preventDefault();
        return;
      }
      if (frameLoopback) {
        event.preventDefault();
        return;
      }
      if (!frameUrl.startsWith(previewUrl)) {
        const trustedFrame = frameUrl.startsWith(`${coreScheme}://`) || frameUrl.startsWith(`${pluginScheme}://`);
        const freshFrame = !frameUrl || frameUrl === 'about:blank' || frameUrl.startsWith('about:srcdoc');
        const initiator = event.initiator?.url ?? '';
        const trustedInitiator = initiator.startsWith(`${coreScheme}://`) || initiator.startsWith(`${pluginScheme}://`);
        const allowedTarget = event.url.startsWith(`${coreScheme}://`) || event.url.startsWith(`${pluginScheme}://`)
          || event.url.startsWith(previewUrl);
        if (allowedTarget) {
          if (!trustedFrame && !(freshFrame && trustedInitiator && !redirect)) event.preventDefault();
          return;
        }
        const internalTarget = event.url === 'about:blank' || event.url.startsWith('about:srcdoc')
          || event.url.startsWith('data:') || event.url.startsWith('blob:');
        if (!internalTarget) event.preventDefault();
        return;
      }
      // Wrapped external links go to the preview scheme handler, which opens the browser and keeps the document.
      if (externalTarget(event.url)) return;
      event.preventDefault();
      if (/^https?:/i.test(event.url)) {
        void host.openExternal(event.url).catch((error: unknown) => {
          // Navigation is blocked either way; report why the browser could not open the link.
          console.error('Open external link:', error);
        });
      }
    };
    win.webContents.on('will-frame-navigate', (event) => guardFrameNavigation(event, false));
    win.webContents.on('will-redirect', (event) => guardFrameNavigation(event, true));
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
    const size = { width: options.width ?? CHILD_SIZE.width, height: options.height ?? CHILD_SIZE.height };
    const min = { width: options.minWidth ?? CHILD_SIZE.minWidth, height: options.minHeight ?? CHILD_SIZE.minHeight };
    const positioned = request.position ? boundsFor(request.position, displayFor(request.anchor ?? at).workArea, size) : undefined;
    const detached = new browser.BrowserWindow({
      ...(positioned ?? {
        width: size.width, height: size.height,
        x: at ? at.x + (offset.x ?? 32) : undefined, y: at ? at.y + (offset.y ?? 32) : undefined,
      }),
      minWidth: positioned ? Math.min(min.width, positioned.width) : min.width,
      minHeight: positioned ? Math.min(min.height, positioned.height) : min.height,
      parent,
      ...windowOptions(),
      title: request.title ? `旺财 — ${request.title}` : '旺财',
    });
    const contentId = detached.webContents.id;
    registerWindow(request.id, detached);
    minSizes.set(request.id, min);
    attachWindow(request.id, detached);
    detached.on('page-title-updated', (event) => event.preventDefault());
    if (browser.unfocused) detached.showInactive();
    detached.on('closed', () => {
      releaseWindow(request.id, contentId);
      closed(request.id);
    });
    try {
      const page = request.path ?? (request.workspaceId !== undefined ? `index.html?detached=${encodeURIComponent(request.workspaceId)}` : 'index.html');
      await detached.loadURL(`${coreScheme}://core/${page.replace(/^\/+/, '')}`);
    } catch (error) {
      if (!detached.isDestroyed()) detached.destroy();
      throw error;
    }
  };

  const place = (id: string, position: WindowPosition) => {
    const win = windows.get(id);
    if (!win || win.isDestroyed()) throw new Error(`Unknown window: ${id}`);
    const bounds = boundsFor(position, displayFor(win.getBounds()).workArea);
    if (win.isFullScreen()) {
      // Electron applies bounds only after macOS leaves native fullscreen, so place it when that event arrives.
      pendingPlace.set(id, bounds);
      win.setFullScreen(false);
      return;
    }
    if (win.isMaximized()) win.unmaximize();
    applyBounds(id, win, bounds);
  };

  const createMain = async () => {
    const { maximized, ...bounds } = existsSync(statePath)
      ? JSON.parse(readFileSync(statePath, 'utf8')) as { maximized?: boolean; width?: number; height?: number; x?: number; y?: number }
      : { width: 1180, height: 780 };
    const win = new browser.BrowserWindow({
      ...bounds, minWidth: CHILD_SIZE.minWidth, minHeight: CHILD_SIZE.minHeight,
      ...windowOptions(),
      title: '旺财',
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
      releaseWindow('main', contentId);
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
    bounds: (id: string) => {
      const win = windows.get(id);
      return win && !win.isDestroyed() ? win.getBounds() : undefined;
    },
    place,
    focus,
    close: (id: string) => {
      const win = windows.get(id);
      if (!win || win.isDestroyed() || closing.has(id)) return;
      closing.add(id);
      win.close();
    },
    reload: () => { for (const win of windows.values()) if (!win.isDestroyed()) win.webContents.reload(); },
    fullscreen: (id = 'main') => {
      const win = windows.get(id);
      return win && !win.isDestroyed() ? win.isFullScreen() : false;
    },
  };
};
