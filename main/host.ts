import type { InstallStatus, PluginEntry } from '@lengmoxxl/sdk/bridge';

export type WindowOpenRequest = {
  id: string; workspaceId: string; title?: string;
  // Both travel so an older shell can build the route from workspaceId while a newer one loads path.
  path?: string;
  options?: {
    width?: number; height?: number; minWidth?: number; minHeight?: number; parent?: boolean;
    offset?: { x?: number; y?: number };
  };
};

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
  reload(): void;
  fullscreen(window?: string): boolean;
  /** The shell's other windows: a detached workspace opens in one of its own. */
  window?: {
    open(request: WindowOpenRequest): Promise<void>;
    focus(id: string): void;
    close(id: string): void;
  };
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
  dispose(): Promise<void>;
}
