import { AsyncLocalStorage } from 'node:async_hooks';
import type { Profile, WorkspaceActive, WorkspaceRow } from '@lengmoxxl/sdk';
import { contractVersion, type Network, type PluginEntry } from '@lengmoxxl/sdk/bridge';
import { agentInstaller } from './agent';
import { fontOf, loadConfig, type CoreConfig } from './config';
import type { Core, CoreHost, WindowOpenRequest, WindowPosition } from './host';
import { keymapOf, type KeyContext } from './keymap';
import { logsOf } from './log';
import { connectorOf } from './machines';
import { loadPlugins, type ActiveWorkspace } from './plugins';
import { registerCoreProtocol, registerProtocols } from './protocols';
import { syncSources } from './resources';
import { stateOf } from './state';
import { themesOf } from './theme';
import { windowTopic } from './topics';
import { CHILD_SIZE, createWindowManager } from './windows';

export async function prepare(paths: { config: string; storage: string }, networkOf: (value: unknown) => Network) {
  const { config, plugins } = await loadConfig(paths, networkOf);
  return {
    network: config.network,
    plugins: Array.from(plugins.values(), ({ id, repo, commit, directory }) => ({ id, repo, commit, directory })),
    activate: (host: CoreHost) => activate({
      ...host,
      config,
      plugins: async () => (await host.plugins()).map(({ id, directory }) => {
        const spec = plugins.get(id)!;
        return { id, directory, workspaces: spec.workspaces, config: spec.config };
      }),
    }),
  };
}

// Earlier shells call activate with the configuration they loaded themselves.
export async function activate(host: Omit<CoreHost, 'plugins'> & { config: CoreConfig; plugins(): Promise<PluginEntry[]> }): Promise<Core> {
  const { storage } = host.paths;
  const font = fontOf(host.config.font);
  const state = stateOf(storage);
  syncSources(host.sources, storage, host.version);
  const themes = themesOf(host.config.theme);
  const profile: Profile = { theme: themes[state.theme.read()] ?? Object.values(themes)[0] };
  let windowManager: ReturnType<typeof createWindowManager> | undefined;
  const deliver = (topic: string, data?: unknown, window?: string) => {
    if (windowManager) windowManager.send(topic, data, window);
    else host.send(topic, data, window);
  };
  const logs = logsOf(storage, deliver);
  const agents = agentInstaller(storage, host.config.network, (value) => deliver('core:agent', value));
  const connect = connectorOf(agents);
  const reloadAll = () => { if (windowManager) windowManager.reload(); else host.reload?.(); };
  const fullscreenOf = (window = 'main') => windowManager ? windowManager.fullscreen(window) : host.fullscreen?.(window) ?? false;
  const focusWindowById = (id: string) => { if (windowManager) windowManager.focus(id); else host.window?.focus(id); };
  const closeWindowById = (id: string) => { if (windowManager) windowManager.close(id); else host.window?.close(id); };
  const openWindow = async (request: WindowOpenRequest) => {
    if (windowManager) await windowManager.open(request);
    else await host.window?.open(request);
  };
  const canManageWindows = () => Boolean(windowManager || host.window);

  // The window, the protocol handlers and key bindings share a single load. An update must finish
  // disposing the previous plugins (including their keys) before any of them can activate again.
  const workspace: ActiveWorkspace = {};
  // Each window has its own workspace in front; a detached workspace lives in a window of its own. Provider
  // reports are routed to the window whose workspace they describe, and the latest report per workspace lets a
  // late viewer ask again without disturbing the other window.
  const windowScope = new AsyncLocalStorage<{ window: string; query?: boolean } | undefined>();
  const windowWorkspace = new Map<string, string>();
  const windowProvider = new Map<string, string>();
  const childWindows = new Set<string>();
  const detachedByWindow = new Map<string, string>();
  const detachedByWorkspace = new Map<string, string>();
  const activeByWorkspace = new Map<string, WorkspaceActive>();
  const activeSent = new Map<string, number>();
  const rowsByProvider = new Map<string, Set<string>>();
  let providerFront: string | undefined;
  const providerFronts = new Map<string, string>();
  const readyWindows = new Set<string>();
  const pendingEvents = new Map<string, Array<{ topic: string; data?: unknown }>>();
  const windowNumberById = new Map<string, number>();
  const windowIdByNumber = new Map<number, string>();
  const windowLabelById = new Map<string, string>();
  let windowSequence = 0;
  let syncWindowKeys = () => {};
  // The window the person last worked in owns which workspace a provider treats as in front.
  let focusedWindow = 'main';
  let closingMain = false;
  let focusRevision = 0;
  let focusQueue = Promise.resolve();
  let restoreFocusAfterClose: (() => void) | undefined;
  // Child windows are independent: Electron's parent relationship keeps a child above its parent on macOS, so
  // clicking the main window could not bring it back in front.
  const childWindowOptions = { ...CHILD_SIZE, parent: false, offset: { x: 32, y: 32 } };
  const closeWaiters = new Map<string, Array<() => void>>();
  const waitForWindowClosed = (window: string) => new Promise<void>((resolve) => {
    const waiters = closeWaiters.get(window) ?? [];
    waiters.push(resolve);
    closeWaiters.set(window, waiters);
  });
  // An ask a binding makes is a dialog in the window: the call waits here for the answer the window sends back, and one
  // dismissed or closed there comes back as nothing.
  const asking = new Map<number, { window?: string; resolve: (value: unknown) => void }>();
  const settleAsks = (window?: string) => {
    for (const [id, pending] of [...asking]) {
      if (window !== undefined && pending.window !== window) continue;
      asking.delete(id);
      pending.resolve(undefined);
    }
  };
  const closeChildWindows = async () => {
    const ids = [...childWindows];
    await Promise.all(ids.map((id) => {
      if (!canManageWindows()) return undefined;
      const closed = waitForWindowClosed(id);
      closeWindowById(id);
      return closed;
    }));
  };
  const knownWorkspaces = () => new Set([...rowsByProvider.values()].flatMap((ids) => [...ids]));
  const providerOfWorkspace = (workspaceId: string) => {
    for (const [provider, ids] of rowsByProvider) if (ids.has(workspaceId)) return provider;
    return undefined;
  };
  const setWorkspaceRows = (provider: string, rows: unknown) => {
    if (!Array.isArray(rows)) return;
    const ids = new Set((rows as Array<{ id?: unknown }>).map((row) => row?.id).filter((id): id is string => typeof id === 'string'));
    rowsByProvider.set(provider, ids);
    const known = knownWorkspaces();
    for (const id of [...activeByWorkspace.keys()]) if (!known.has(id)) activeByWorkspace.delete(id);
  };
  const deliverActive = (window: string, data: WorkspaceActive | null) => {
    activeSent.set(window, (activeSent.get(window) ?? 0) + 1);
    deliver('workspace:active', data, window);
  };
  const replayActive = (window: string, workspaceId: string) => {
    const active = activeByWorkspace.get(workspaceId);
    if (active) deliverActive(window, active);
  };
  const broadcastDetached = () => deliver('core:detached', [...detachedByWorkspace.keys()]);
  const allocateWindowNumber = (windowId: string, label?: string) => {
    let number = 1;
    while (windowIdByNumber.has(number)) number += 1;
    windowNumberById.set(windowId, number);
    windowIdByNumber.set(number, windowId);
    if (label) windowLabelById.set(windowId, label);
    return number;
  };
  const releaseWindowNumber = (windowId: string) => {
    const number = windowNumberById.get(windowId);
    if (number !== undefined) {
      windowNumberById.delete(windowId);
      if (windowIdByNumber.get(number) === windowId) windowIdByNumber.delete(number);
    }
    windowLabelById.delete(windowId);
  };
  const closeChild = (windowId: string) => {
    const workspaceId = detachedByWindow.get(windowId);
    const wasFocused = focusedWindow === windowId;
    childWindows.delete(windowId);
    releaseWindowNumber(windowId);
    if (workspaceId !== undefined) {
      detachedByWindow.delete(windowId);
      detachedByWorkspace.delete(workspaceId);
    }
    windowWorkspace.delete(windowId);
    windowProvider.delete(windowId);
    readyWindows.delete(windowId);
    pendingEvents.delete(windowId);
    activeSent.delete(windowId);
    settleAsks(windowId);
    if (wasFocused) {
      focusedWindow = 'main';
      restoreFocusAfterClose?.();
    }
    if (workspaceId !== undefined) broadcastDetached();
    syncWindowKeys();
  };
  const broadcast = (topic: string, data: unknown, source?: string, channel: 'global' | 'window' | 'ui' = 'global'): boolean => {
    const scope = windowScope.getStore();
    const caller = scope?.window;
    if (channel === 'window') {
      if (!caller) throw new Error(`Window event has no current window: ${topic}`);
      deliver(windowTopic(topic), data, caller);
      return true;
    }
    if (channel === 'ui') {
      deliver(topic, data);
      return true;
    }
    if (topic === 'workspace:active') {
      const active = data && typeof data === 'object' && typeof (data as WorkspaceActive).workspaceId === 'string'
        ? data as WorkspaceActive
        : null;
      if (active) {
        if (source !== undefined) {
          const rows = rowsByProvider.get(source);
          if (rows && !rows.has(active.workspaceId)) return false;
        } else if (rowsByProvider.size && !knownWorkspaces().has(active.workspaceId)) {
          return false;
        }
        activeByWorkspace.set(active.workspaceId, active);
        providerFront = active.workspaceId;
        if (source !== undefined) providerFronts.set(source, active.workspaceId);
      }
      if (!active) {
        if (source !== undefined) {
          const front = providerFronts.get(source);
          providerFronts.delete(source);
          if (front === undefined) return true;
          activeByWorkspace.delete(front);
          for (const window of ['main', ...childWindows]) {
            if (windowWorkspace.get(window) !== front) continue;
            const owner = windowProvider.get(window) ?? providerOfWorkspace(front);
            if (owner !== undefined && owner !== source) continue;
            deliverActive(window, null);
          }
          return true;
        }
        let delivered = false;
        if (providerFront !== undefined) activeByWorkspace.delete(providerFront);
        for (const window of ['main', ...childWindows]) {
          if (windowWorkspace.get(window) !== providerFront) continue;
          deliverActive(window, null);
          delivered = true;
        }
        if (!delivered && !childWindows.size) deliverActive('main', null);
        return true;
      }
      if (scope?.query) {
        if (caller && windowWorkspace.get(caller) === active.workspaceId) {
          const owner = windowProvider.get(caller);
          if (source === undefined || owner === undefined || owner === source) deliverActive(caller, active);
        }
        return true;
      }
      for (const window of ['main', ...childWindows]) {
        if (windowWorkspace.get(window) !== active.workspaceId) continue;
        const owner = windowProvider.get(window);
        if (source !== undefined && owner !== undefined && owner !== source) continue;
        deliverActive(window, active);
      }
      if (caller === 'main' && !detachedByWorkspace.has(active.workspaceId) && windowWorkspace.get('main') !== active.workspaceId) {
        windowWorkspace.set('main', active.workspaceId);
        const provider = source ?? providerOfWorkspace(active.workspaceId);
        if (provider !== undefined) windowProvider.set('main', provider);
        else windowProvider.delete('main');
        deliverActive('main', active);
      }
      return true;
    }
    if (topic === 'workspaces' && Array.isArray(data)) {
      if (source) setWorkspaceRows(source, data);
      if (detachedByWindow.size) {
        const known = knownWorkspaces();
        for (const [windowId, workspaceId] of [...detachedByWindow]) {
          if (known.has(workspaceId)) continue;
          closeWindowById(windowId);
          closeChild(windowId);
        }
      }
    }
    deliver(topic, data);
    return true;
  };
  let loading: ReturnType<typeof loadPlugins> | undefined;
  let unloading = Promise.resolve();
  // Activating plugins can create timers and background work; keep those outside any window's context so a later
  // publish is not attributed to the window that happened to trigger the first load.
  const loaded = () => loading ??= unloading.then(() => host.plugins()).then((plugins) => windowScope.run(undefined, () => loadPlugins({
    storageDirectory: storage, connect, logs, profile, font, plugins, broadcast, keymap, workspace,
  })));
  const unload = () => {
    if (loading) {
      unloading = loading.then((plugins) => plugins.dispose());
      loading = undefined;
    }
    return unloading;
  };
  if (host.browser) registerCoreProtocol(host);
  registerProtocols(host, async (id) => (await loaded()).directory(id), font, () => profile.theme.foreground);
  const publishEvent = async (event: string, data: unknown, channel: 'global' | 'window') => (await loaded()).publish(event, data, undefined, channel);
  const request = async (id: string, method: string, params?: unknown) => (await loaded()).request(id, method, params);
  const listWorkspaces = async (): Promise<WorkspaceRow[]> => {
    const rows: WorkspaceRow[] = [];
    const window = windowScope.getStore()?.window ?? focusedWindow;
    for (const info of (await loaded()).plugins) {
      if (!info.workspaces || info.error) continue;
      const reply = await requestFrom(window, info.id, 'workspaces').catch((error: unknown) => {
        // A provider that cannot answer is skipped; the other providers' rows still load.
        console.error(`Workspaces from ${info.id}:`, error);
        return undefined;
      });
      if (Array.isArray(reply)) rows.push(...reply as WorkspaceRow[]);
    }
    return rows;
  };
  const positionOf = (value: unknown): WindowPosition => {
    if (value === 'left' || value === 'right' || value === 'fill' || value === 'center') return value;
    throw new Error(`Unknown window position: ${String(value)}`);
  };
  const placeWindowById = (id: string, position: WindowPosition) => {
    if (!windowManager) throw new Error('Window management is unavailable');
    windowManager.place(id, position);
  };
  const createChildWindow = async (window: string, input: { workspaceId?: unknown; title?: unknown; position?: unknown } = {}, defaultPosition?: WindowPosition) => {
    if (!canManageWindows()) throw new Error('Window management is unavailable');
    const workspaceId = typeof input.workspaceId === 'string' && input.workspaceId ? input.workspaceId : undefined;
    const title = typeof input.title === 'string' ? input.title : undefined;
    const explicitPosition = input.position === undefined ? undefined : positionOf(input.position);
    const position = explicitPosition ?? defaultPosition;
    if (workspaceId !== undefined) {
      const existing = detachedByWorkspace.get(workspaceId);
      if (existing) {
        if (explicitPosition) placeWindowById(existing, explicitPosition);
        focusWindowById(existing);
        return existing;
      }
    }
    const windowId = `window-${++windowSequence}`;
    allocateWindowNumber(windowId, title);
    childWindows.add(windowId);
    syncWindowKeys();
    let detachedProvider: string | undefined;
    let clearedWorkspace: string | undefined;
    let clearedProvider: string | undefined;
    if (workspaceId !== undefined) {
      detachedByWindow.set(windowId, workspaceId);
      detachedByWorkspace.set(workspaceId, windowId);
      windowWorkspace.set(windowId, workspaceId);
      detachedProvider = providerOfWorkspace(workspaceId);
      if (detachedProvider) windowProvider.set(windowId, detachedProvider);
      if (windowWorkspace.get(window) === workspaceId) {
        clearedWorkspace = workspaceId;
        clearedProvider = windowProvider.get(window);
        windowWorkspace.delete(window);
        windowProvider.delete(window);
        deliverActive(window, null);
      }
      // Main learns the workspace is detached before the new focused window can report its selection.
      broadcastDetached();
    }
    try {
      await openWindow({
        id: windowId, workspaceId, title,
        path: workspaceId === undefined ? 'index.html' : `index.html?detached=${encodeURIComponent(workspaceId)}`,
        position,
        anchor: windowManager?.bounds(window),
        options: childWindowOptions,
      });
    } catch (error) {
      if (clearedWorkspace !== undefined) {
        windowWorkspace.set(window, clearedWorkspace);
        if (clearedProvider !== undefined) windowProvider.set(window, clearedProvider);
        else windowProvider.delete(window);
      }
      closeChild(windowId);
      if (clearedWorkspace !== undefined) {
        const provider = windowProvider.get(window) ?? detachedProvider;
        if (provider) {
          await windowScope.run({ window }, () => request(provider, 'workspace-select', { id: clearedWorkspace }))
            .catch((error: unknown) => {
              // The failed open is already being thrown below; a failed rollback still leaves the window returned.
              console.error('Restore workspace selection:', error);
            });
        }
      }
      throw error;
    }
    return windowId;
  };
  const moveWindowFor = (window: string, input: { position?: unknown; windowId?: unknown; workspaceId?: unknown }) => {
    if (typeof input?.windowId === 'string' && typeof input.workspaceId === 'string') {
      throw new Error('Give either windowId or workspaceId, not both');
    }
    const position = positionOf(input?.position);
    let target = window;
    if (typeof input.windowId === 'string') {
      target = input.windowId;
    } else if (typeof input.workspaceId === 'string') {
      const existing = detachedByWorkspace.get(input.workspaceId);
      if (!existing) throw new Error(`Unknown workspace window: ${input.workspaceId}`);
      target = existing;
    }
    if (!childWindows.has(target)) throw new Error(`Not a child window: ${target}`);
    placeWindowById(target, position);
  };
  // A provider has one workspace in front; focusing a window selects that window's workspace in the provider, and a
  // selection made in another window is restored to the focused window's workspace.
  const queueFocusWorkspace = (window: string) => {
    const revision = ++focusRevision;
    focusQueue = focusQueue.then(async () => {
      if (revision !== focusRevision) return;
      const workspaceId = windowWorkspace.get(window);
      if (!workspaceId) return;
      const providerId = windowProvider.get(window) ?? providerOfWorkspace(workspaceId);
      if (!providerId) return;
      windowProvider.set(window, providerId);
      await windowScope.run({ window }, () => request(providerId, 'workspace-select', { id: workspaceId }))
        .catch((error: unknown) => {
          // Focus still moves; a provider that cannot select its workspace is reported and retried on the next focus.
          console.error('Focus workspace selection:', error);
        });
    }).catch((error: unknown) => {
      // One failed focus step must not stop later focus changes queued after it.
      console.error('Focus workspace:', error);
    });
    return focusQueue;
  };
  const focusWindow = async (window: string) => {
    if (window !== 'main' && !childWindows.has(window)) return;
    if (focusedWindow === window) return;
    focusedWindow = window;
    await queueFocusWorkspace(window);
  };
  restoreFocusAfterClose = () => { if (!closingMain) void queueFocusWorkspace('main'); };
  const restoreFocused = async (providerId: string, selected: string) => {
    await focusQueue;
    const front = focusedWindow;
    const frontWorkspace = windowWorkspace.get(front);
    if (!frontWorkspace || frontWorkspace === selected || windowProvider.get(front) !== providerId) return;
    await windowScope.run({ window: front }, () => request(providerId, 'workspace-select', { id: frontWorkspace }))
      .catch((error: unknown) => {
        // The selection request from another window still stands; report why restoring it failed.
        console.error('Restore focused workspace:', error);
      });
  };
  const publishFrom = async (window: string, event: string, data?: unknown, channel: 'global' | 'window' = 'global') => {
    if (channel === 'window') {
      await publishEvent(event, data, 'window');
      return;
    }
    const before = activeSent.get(window) ?? 0;
    if (event === 'workspace:query') await windowScope.run({ window, query: true }, () => publishEvent(event, data, 'global'));
    else await publishEvent(event, data, 'global');
    if (event !== 'workspace:query' || (activeSent.get(window) ?? 0) !== before) return;
    const wanted = windowWorkspace.get(window);
    if (wanted) replayActive(window, wanted);
  };
  const requestFrom = async (window: string, id: string, method: string, params?: unknown) => {
    await focusQueue;
    const selectedParam = method === 'workspace-select' && typeof (params as { id?: unknown } | undefined)?.id === 'string'
      ? (params as { id: string }).id
      : undefined;
    const creating = method === 'workspace-create';
    const previous = windowWorkspace.get(window);
    const previousProvider = windowProvider.get(window);
    if (selectedParam !== undefined) {
      windowWorkspace.set(window, selectedParam);
      windowProvider.set(window, id);
    }
    const before = activeSent.get(window) ?? 0;
    try {
      const result = await request(id, method, params);
      if (method === 'workspaces') setWorkspaceRows(id, result);
      const selected = selectedParam ?? (creating && typeof (result as { id?: unknown } | undefined)?.id === 'string' ? (result as { id: string }).id : undefined);
      if (selected !== undefined) {
        if (creating) {
          windowWorkspace.set(window, selected);
          windowProvider.set(window, id);
          const after = (params as { after?: unknown } | undefined)?.after;
          if (typeof after === 'string' && after !== selected) deliver('core:workspace-after', { id: selected, after });
        }
        if ((activeSent.get(window) ?? 0) === before) replayActive(window, selected);
        await restoreFocused(id, selected);
      }
      return result;
    } catch (error) {
      if (selectedParam !== undefined) {
        if (previous === undefined) windowWorkspace.delete(window);
        else windowWorkspace.set(window, previous);
        if (previousProvider === undefined) windowProvider.delete(window);
        else windowProvider.set(window, previousProvider);
      }
      throw error;
    }
  };
  let asks = 0;
  const ask = (kind: 'input' | 'pick', options: object) => new Promise<string | undefined>((resolve) => {
    const id = ++asks;
    const window = windowScope.getStore()?.window;
    asking.set(id, { window, resolve: (value) => resolve(typeof value === 'string' ? value : undefined) });
    deliver('core:prompt', { id, kind, ...options }, window);
  });
  // The window and every plugin already mounted take the new colours from this one broadcast; a plugin mounted later
  // reads them out of the profile, which is why it is the profile the switch writes rather than a copy.
  const switchTheme = async () => {
    const name = await ask('pick', { title: '主题', items: Object.keys(themes) });
    if (!name || !themes[name]) return;
    profile.theme = themes[name];
    state.theme.write(name);
    deliver('theme', profile.theme);
  };
  // The keys Core binds by itself. Ctrl+h and Ctrl+l are what walks the window's three panes — the list of workspaces,
  // the page of the workspace in front, and the right sidebar's tab in front.
  const defaultKeys = {
    '<C-h>': { event: 'core:focus-left', desc: '焦点左移' },
    '<C-l>': { event: 'core:focus-right', desc: '焦点右移' },
    '<leader>ut': { run: switchTheme, desc: ['界面', '主题'] },
  };
  const exec: KeyContext['exec'] = async (machine, program, args, options = {}) => {
    const node = await connect(machine ?? {});
    try {
      const { code, stdout, stderr } = await node.subprocess.exec(program, args, { cwd: options.cwd ?? '/', env: options.env });
      const text = new TextDecoder();
      return { code, stdout: text.decode(stdout), stderr: text.decode(stderr) };
    } finally {
      node.disconnect();
    }
  };
  const switchWindow = async (windowId: string) => {
    if (windowId !== 'main' && !childWindows.has(windowId)) return;
    focusWindowById(windowId);
    await focusWindow(windowId);
  };
  const publishWindow = (window: string, topic: string, data?: unknown) =>
    windowScope.run({ window }, () => publishEvent(topic, data, 'window'));
  const sendWindow = (window: string, topic: string, data?: unknown) => {
    if (window !== 'main' && !childWindows.has(window)) return Promise.resolve();
    if (window === 'main' || readyWindows.has(window)) return publishWindow(window, topic, data);
    const queue = pendingEvents.get(window) ?? [];
    queue.push({ topic, data });
    pendingEvents.set(window, queue);
    return Promise.resolve();
  };
  const flushWindowReady = (window: string) => {
    const queued = pendingEvents.get(window);
    if (!queued?.length) return;
    pendingEvents.delete(window);
    for (const entry of queued) void publishWindow(window, entry.topic, entry.data).catch((error: unknown) => {
      console.error(`Window event ${entry.topic}:`, error);
    });
  };
  const keymap = keymapOf(host.config.keymap, {
    profile,
    publish: (event, data, windowId) => windowId === undefined
      ? publishEvent(event, data, 'window')
      : sendWindow(windowId, event, data),
    request: (id, method, params) => {
      const window = windowScope.getStore()?.window;
      return window ? requestFrom(window, id, method, params) : request(id, method, params);
    },
    open: host.openExternal,
    machine: () => {
      const window = windowScope.getStore()?.window;
      const active = window && windowWorkspace.get(window);
      return active ? activeByWorkspace.get(active)?.machine ?? workspace.machine : workspace.machine;
    }, exec, notify: (message) => logs.notify('core', 'info', message),
    input: (options) => ask('input', options), pick: (options) => ask('pick', options),
    workspaces: listWorkspaces,
    tabs: async () => {
      const window = windowScope.getStore()?.window ?? focusedWindow;
      const workspaceId = windowWorkspace.get(window);
      const plugin = workspaceId ? state.selectedTabs.read()[workspaceId] : undefined;
      return { ...(workspaceId ? { workspaceId } : {}), ...(plugin ? { plugin } : {}) };
    },
    createWindow: (options) => createChildWindow(windowScope.getStore()?.window ?? focusedWindow, options, 'center'),
    moveWindow: async (position, options) => moveWindowFor(windowScope.getStore()?.window ?? focusedWindow, { ...options, position }),
    toggleMain: () => deliver(windowTopic('core:toggle-main'), undefined, windowScope.getStore()?.window ?? focusedWindow),
    toggleSidebar: () => deliver(windowTopic('core:toggle-sidebar'), undefined, windowScope.getStore()?.window ?? focusedWindow),
    closeWindow: () => closeWindowById(windowScope.getStore()?.window ?? focusedWindow),
  }, defaultKeys);
  syncWindowKeys = () => {
    const bindings: Record<string, unknown> = {
      '<leader>w0': { desc: ['窗口', '主窗口'], run: () => switchWindow('main') },
    };
    for (const [number, windowId] of [...windowIdByNumber].sort(([left], [right]) => left - right)) {
      if (number > 9) continue;
      bindings[`<leader>w${number}`] = {
        desc: ['窗口', windowLabelById.get(windowId) ?? `窗口 ${number}`],
        run: () => switchWindow(windowId),
      };
    }
    keymap.bind('core:window', bindings);
  };
  syncWindowKeys();
  keymap.subscribe(() => deliver('core:keymap'));
  const methods: Record<string, (window: string, ...args: any[]) => unknown> = {
    publish: (window, event: string, data?: unknown, channel?: unknown) => publishFrom(window, event, data, channel === 'window' ? 'window' : 'global'),
    plugins: async () => (await loaded()).plugins,
    request: (window, id: string, method: string, params?: unknown) => requestFrom(window, id, method, params),
    log: (_window, ...args: Parameters<typeof logs.write>) => logs.write(...args),
    notify: (_window, ...args: Parameters<typeof logs.notify>) => logs.notify(...args),
    config: () => font ? { ...profile, font } : profile,
    keymap: keymap.payload,
    key: (_window, id: string) => keymap.run(id),
    'window-ready': (window) => {
      readyWindows.add(window);
      flushWindowReady(window);
    },
    'window-number': (window) => windowNumberById.get(window) ?? (window === 'main' ? 0 : undefined),
    // Shared test sessions reload the window between cases and clear duplicate-notification tracking.
    ...(process.env.NODE_TEST_CONTEXT ? { 'notify-reset': () => logs.resetNotifications() } : {}),
    'prompt-answer': (_window, id: number, value: unknown) => {
      const pending = asking.get(id);
      if (!pending) return;
      asking.delete(id);
      pending.resolve(value);
    },
    statuses: host.statuses,
    fullscreen: (window) => fullscreenOf(window),
    'agent-retry': async () => {
      await agents.local();
      reloadAll();
    },
    install: async (_window, ids: string[]) => {
      if (!(await host.install(ids))) return;
      await unload();
      reloadAll();
    },
    tabs: () => state.tabs.read(),
    'save-tabs': (_window, records) => state.tabs.write(records),
    'selected-tabs': () => state.selectedTabs.read(),
    'save-selected-tab': (_window, workspaceId: unknown, plugin: unknown) => {
      if (typeof workspaceId !== 'string' || !workspaceId) return;
      const selected = state.selectedTabs.read();
      if (typeof plugin === 'string' && plugin) selected[workspaceId] = plugin;
      else delete selected[workspaceId];
      state.selectedTabs.write(selected);
      deliver('selected-tabs', selected);
    },
    groups: () => state.groups.read(),
    'save-groups': (_window, groups) => state.groups.write(groups),
    open: (_window, url: string) => host.openExternal(url),
    detached: () => [...detachedByWorkspace.keys()],
    'window-detach': async (window, input: { workspaceId?: unknown; title?: unknown }) => {
      const workspaceId = input?.workspaceId;
      if (typeof workspaceId !== 'string') throw new Error('Unknown workspace');
      await createChildWindow(window, { workspaceId, title: input.title });
      return [...detachedByWorkspace.keys()];
    },
    'window-focus': async (_window, request: { workspaceId?: unknown }) => {
      const existing = typeof request?.workspaceId === 'string' ? detachedByWorkspace.get(request.workspaceId) : undefined;
      if (!existing) return;
      focusWindowById(existing);
      await focusWindow(existing);
    },
    'focus-workspace-sidebar': async () => {
      focusWindowById('main');
      await focusWindow('main');
      deliver(windowTopic('core:focus-sidebar'), undefined, 'main');
    },
    'window-focused': (window: string) => focusWindow(window),
    'window-close': (_window, request: { workspaceId?: unknown }) => {
      const existing = typeof request?.workspaceId === 'string' ? detachedByWorkspace.get(request.workspaceId) : undefined;
      if (!existing) return;
      closeWindowById(existing);
      closeChild(existing);
    },
  };
  const dispatchFrom = (window: string, method: string, ...args: unknown[]) => {
    const answer = methods[method];
    if (!answer) throw new Error(`Unknown method: ${method}`);
    return windowScope.run({ window }, () => answer(window, ...args));
  };
  const handleWindowClosed = (window: string) => {
    if (window === 'main') {
      focusedWindow = 'main';
      for (const windowId of [...windowNumberById.keys()]) releaseWindowNumber(windowId);
      childWindows.clear();
      detachedByWindow.clear();
      detachedByWorkspace.clear();
      windowWorkspace.clear();
      windowProvider.clear();
      settleAsks();
      syncWindowKeys();
      return;
    }
    closeChild(window);
    const waiters = closeWaiters.get(window);
    closeWaiters.delete(window);
    for (const resolve of waiters ?? []) resolve();
  };
  const closeMainWindows = async () => {
    closingMain = true;
    await closeChildWindows();
  };
  if (host.browser) {
    windowManager = createWindowManager({
      host: { paths: host.paths, openExternal: host.openExternal, browser: host.browser },
      background: profile.theme.background,
      dispatch: dispatchFrom,
      closed: handleWindowClosed,
      beforeCloseMain: closeMainWindows,
    });
    await windowManager.createMain();
  }
  return {
    contract: contractVersion,
    dispatch: (method: string, ...args: unknown[]) => dispatchFrom('main', method, ...args),
    dispatchFrom,
    send: deliver,
    focusWindow: focusWindowById,
    windowClosing: async (window: string) => {
      if (window === 'main') await closeMainWindows();
    },
    windowClosed: handleWindowClosed,
    dispose: async () => {
      settleAsks();
      await unload();
    },
  };
}
