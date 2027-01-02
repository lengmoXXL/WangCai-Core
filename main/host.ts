import type { InstallStatus, PluginEntry } from '@lengmoxxl/sdk/bridge';

export type WindowPosition = 'left' | 'right' | 'fill' | 'center';

export type WindowBounds = { x: number; y: number; width: number; height: number };

export type WindowOpenRequest = {
  id: string; workspaceId?: string; title?: string;
  // Both travel so an older shell can build the route from workspaceId while a newer one loads path.
  path?: string;
  position?: WindowPosition;
  /** The bounds whose display a positioned window opens on; the main window is used when omitted. */
  anchor?: WindowBounds;
  options?: {
    width?: number; height?: number; minWidth?: number; minHeight?: number; parent?: boolean;
    offset?: { x?: number; y?: number };
  };
};

export interface HostFrameNavigateEvent {
  url: string;
  isMainFrame: boolean;
  frame: { url: string } | null;
  initiator?: { url: string } | null;
  preventDefault(): void;
}

export interface HostWindow {
  webContents: {
    id: number;
    send(channel: string, ...args: unknown[]): void;
    reload(): void;
    copy(): void;
    paste(): void;
    selectAll(): void;
    on(event: 'before-input-event', listener: (event: { preventDefault(): void }, input: { meta: boolean; control: boolean; alt: boolean; type: string; key: string }) => void): void;
    on(event: 'will-navigate', listener: (event: { preventDefault(): void }) => void): void;
    on(event: 'will-frame-navigate' | 'will-redirect', listener: (event: HostFrameNavigateEvent) => void): void;
    setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' | 'allow' }): void;
  };
  on(event: 'enter-full-screen' | 'leave-full-screen' | 'closed', listener: () => void): void;
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): void;
  on(event: 'page-title-updated', listener: (event: { preventDefault(): void }) => void): void;
  loadURL(url: string): Promise<void>;
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  showInactive(): void;
  focus(): void;
  maximize(): void;
  unmaximize(): void;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  setFullScreen(flag: boolean): void;
  setMinimumSize(width: number, height: number): void;
  setBounds(bounds: WindowBounds): void;
  close(): void;
  destroy(): void;
  getBounds(): WindowBounds;
  getNormalBounds(): WindowBounds;
}

export interface HostDisplay {
  workArea: WindowBounds;
}

export interface HostScreen {
  getPrimaryDisplay(): HostDisplay;
  getDisplayMatching(bounds: WindowBounds): HostDisplay;
}

export interface HostBrowser {
  BrowserWindow: new (options: Record<string, unknown>) => HostWindow;
  /** The display work areas; the current shell does not lend this yet, so Core falls back to Electron's screen. */
  screen?: HostScreen;
  Menu: {
    buildFromTemplate(template: unknown[]): unknown;
    setApplicationMenu(menu: unknown): void;
  };
  ipcMain: {
    handle(channel: string, listener: (event: { sender: { id: number } }, method: string, ...args: unknown[]) => unknown): void;
  };
  preload: string;
  unfocused: boolean;
}

/** What the shell lends Core: where a run keeps its files, its own version and sources, the Electron
 * capabilities Core answers through, and the installed plugins for this run. */
export interface CoreHost {
  paths: { storage: string };
  /** The shell's version, which is what the snapshot an agent reads is stamped with. */
  version: string;
  /** Where the shell's own sources are shipped: what that snapshot is copied from. */
  sources: string;
  /** The installed subset of the plugin sources Core requested. */
  plugins(): Promise<Pick<PluginEntry, 'id' | 'directory'>[]>;
  /** The rows the plugin page draws — the plugins, and Core itself — as they stand now. */
  statuses(): InstallStatus[];
  /** Installs or updates the rows these ids name, Core included; answers whether anything was built anew. */
  install(ids: string[]): Promise<boolean>;
  /** The shell registers the schemes before it is ready; Core serves what they hand out. */
  protocol: { handle(scheme: string, handler: (request: Request) => Response | Promise<Response>): void };
  /** A plugin's file, read through the shell's session. */
  fetch(url: string): Promise<Response>;
  /** One topic to a window, or to every window when no id is given. */
  send(topic: string, data: unknown, window?: string): void;
  openExternal(url: string): Promise<void>;
  /** Draws the windows again, which is what a plugin that was built anew needs. */
  reload?(): void;
  fullscreen?(window?: string): boolean;
  /** The shell's other windows: a detached workspace opens in one of its own. */
  window?: {
    open(request: WindowOpenRequest): Promise<void>;
    focus(id: string): void;
    close(id: string): void;
  };
  /** Electron's window primitives, when Core owns the windows rather than the shell. */
  browser?: HostBrowser;
}

/** What the shell gets back once Core is running. */
export interface Core {
  /** The contract this build answers, which the shell compares against what it lends. */
  contract: number;
  /** One method the window asks for by name; the shell only forwards the call. */
  dispatch(method: string, ...args: unknown[]): unknown;
  /** One method the named window asks for by name. */
  dispatchFrom?(window: string, method: string, ...args: unknown[]): unknown;
  /** The shell is about to close one of its windows, so Core can close the windows that depend on it first. */
  windowClosing?(window: string): Promise<void> | void;
  /** The shell has closed one of its windows. */
  windowClosed?(window: string): void;
  send?(topic: string, data?: unknown, window?: string): void;
  focusWindow?(id: string): void;
  dispose(): Promise<void>;
}
