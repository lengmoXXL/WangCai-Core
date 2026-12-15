import type { TabContent, TabOptions, TabRecord, UiContext } from '@lengmoxxl/sdk/channel';
import { call } from './bridge';
import { handKeysTo } from './keymap';
import { dragSource, onDragLeave } from './layout';
import { disposeSafely, pluginPage } from './plugins';

type TabPlugin = {
  id: string;
  title: string;
  open: (register?: UiContext['host']['tabs']) => Promise<void>;
  // Workspace ids whose `workspace:active` report arrived after this plugin registered.
  seen: Set<string>;
};
type OpenRequest = { focus?: boolean; rememberFocus?: boolean };
type Placement = { workspaceId: string; focus: boolean; token: symbol };

export async function sidebarTabs(root: HTMLElement, mainPage: () => HTMLElement | undefined) {
  // Scroll events do not bubble, so only a capture-phase listener can see the sidebar panels scroll.
  const SCROLLBAR_IDLE = 700;
  const idleTimers = new WeakMap<Element, number>();
  const onScroll = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.closest('.sidebar-right')) return;
    target.dataset.scrolling = '';
    clearTimeout(idleTimers.get(target));
    idleTimers.set(target, window.setTimeout(() => delete target.dataset.scrolling, SCROLLBAR_IDLE));
  };
  document.addEventListener('scroll', onScroll, true);

  const right = document.createElement('aside');
  right.className = 'desktop-sidebar sidebar-right';
  right.setAttribute('aria-label', '右侧边栏');
  right.hidden = true;
  const header = document.createElement('header');
  header.className = 'sidebar-tabs';
  header.setAttribute('role', 'tablist');
  header.setAttribute('aria-label', '侧栏标签页');
  const content = document.createElement('div');
  content.className = 'sidebar-content';
  right.append(header, content);
  type Tab = {
    key: string; plugin: string; element: HTMLElement; button: HTMLButtonElement; panel: HTMLElement; scopeRoot: HTMLElement;
    mount: TabOptions['mount']; onClose?: TabOptions['onClose'];
    content?: TabContent; workspaceId: string; attemptToken?: symbol;
  };
  let active: string | undefined;
  let confirmed: string | undefined;
  let current = '';
  let collapsed = false;
  const selected = new Map<string, string>();
  const tabs = new Map<string, Tab>();
  const plugins = new Map<string, TabPlugin>();
  // In-flight and declined default opens carry a token so an old attempt can never clear a newer one.
  const attempted = new Map<string, symbol>();
  const opening = new Map<string, symbol>();
  // A default open requested while the last one was running is replayed once when it settles.
  const replay = new Set<string>();
  const focusWhenOpen = new Set<string>();
  // Closing a workspace raises its epoch, so a late result for a reused id can be discarded.
  const epochs = new Map<string, number>();
  const epochOf = (id: string) => epochs.get(id) ?? 0;
  // Plugins learn which workspace is in front from `workspace:active`; a default open waits for it briefly so the
  // workspace a provider never reports still opens its tabs.
  const ACTIVE_FALLBACK = 400;
  const fallbackTimers = new Map<string, number>();
  const records = new Map<string, TabRecord>();
  const pluginOrder: string[] = [];
  let dragging: string | undefined;
  let knownWorkspaces = new Set<string>();
  let workspacesKnown = false;
  // One permanent tab per plugin in each workspace, known by the pair.
  const keyOf = (plugin: string, workspaceId: string) => JSON.stringify([plugin, workspaceId]);
  for (const record of await call<TabRecord[]>('tabs')) {
    if (record.workspaceId === undefined) continue;
    const key = keyOf(record.plugin, record.workspaceId);
    if (!records.has(key)) records.set(key, record);
    if (!pluginOrder.includes(record.plugin)) pluginOrder.push(record.plugin);
  }
  const rankOf = (plugin: string) => {
    const at = pluginOrder.indexOf(plugin);
    return at < 0 ? pluginOrder.length : at;
  };
  const inFront = (tab: Tab) => tab.workspaceId === active;
  const visibleTabs = () => [...tabs.values()].filter(inFront);
  // The saved record order is how the global tab order survives a restart, so write it in pluginOrder.
  const save = () => {
    const entries = [...records.values()].sort((a, b) => rankOf(a.plugin) - rankOf(b.plugin));
    void call('save-tabs', entries);
  };
  const syncOrder = () => {
    const sorted = [...tabs.values()].sort((a, b) => rankOf(a.plugin) - rankOf(b.plugin));
    if (sorted.some((tab, index) => header.children[index] !== tab.element) || header.children.length !== sorted.length) {
      header.append(...sorted.map((tab) => tab.element));
    }
  };

  const toggle = document.createElement('button');
  toggle.className = 'sidebar-toggle';
  toggle.textContent = '◧';
  toggle.setAttribute('aria-label', '切换右侧栏');
  toggle.setAttribute('aria-expanded', 'false');
  root.append(toggle);
  const setSidebarHidden = (hidden = collapsed || !visibleTabs().length) => {
    right.hidden = hidden;
    toggle.setAttribute('aria-expanded', String(!hidden));
  };

  const drawTab = (tab: Tab) => {
    const visible = inFront(tab);
    const isCurrent = tab.key === current;
    tab.element.hidden = !visible;
    tab.button.setAttribute('aria-selected', String(isCurrent));
    tab.panel.hidden = !visible || !isCurrent;
  };
  const drawTabs = () => { for (const tab of tabs.values()) drawTab(tab); };
  const frontTab = () => {
    const tab = right.hidden ? undefined : tabs.get(current);
    return tab && inFront(tab) ? tab : undefined;
  };
  const mount = (tab: Tab, showing = false): TabContent => {
    try {
      const mounted = tab.content ??= tab.mount(tab.panel);
      if (showing) mounted.onSelect?.();
      return mounted;
    } catch (error) {
      const message = document.createElement('div');
      message.className = 'plugin-error';
      message.textContent = `${tab.panel.dataset.plugin}: ${error instanceof Error ? error.message : String(error)}`;
      tab.panel.prepend(message);
      const mounted = tab.content;
      return tab.content = { dispose: () => mounted?.dispose() };
    }
  };
  const showSelected = () => {
    setSidebarHidden();
    drawTabs();
    const tab = frontTab();
    if (tab) mount(tab, true);
  };
  const selectedKey = () => active === undefined ? '' : selected.get(active) ?? '';
  const takeKeys = (page?: HTMLElement) => handKeysTo(page ?? frontTab()?.panel ?? mainPage());
  // Whether the sidebar has a tab in front to hand the keys to: without one it is not a pane that can take them.
  const takesKeys = () => frontTab() !== undefined;
  const select = (key: string, restoring = false) => {
    const tab = tabs.get(key);
    if (tab) selected.set(tab.workspaceId, key);
    if (!restoring) collapsed = false;
    if (tab && !inFront(tab)) {
      setSidebarHidden();
      drawTab(tab);
      return;
    }
    current = tab ? key : '';
    // The plugin's mount and onSelect can focus controls while the user is typing elsewhere.
    const panel = restoring && document.activeElement !== document.body ? tab?.panel : undefined;
    if (panel) panel.inert = true;
    try {
      showSelected();
    } finally {
      if (panel) panel.inert = false;
    }
    if (!restoring || document.activeElement === document.body) takeKeys();
    tab?.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  toggle.onclick = () => {
    collapsed = !right.hidden;
    setSidebarHidden(collapsed);
    // Hiding the sidebar, and showing it with no tab in front, hand the keys over here: `select` goes through `showSelected`,
    // which sets the sidebar's visibility from the tab count, so it would undo the hide or hide an empty sidebar again.
    if (frontTab()) select(current);
    else takeKeys();
  };

  const disposeContent = (content: TabContent) => {
    void disposeSafely(() => content.dispose());
  };
  // A rejected open still has to release what mount() set up, as closing a tab does.
  const discard = (options: TabOptions) => {
    let content: TabContent | undefined;
    try { content = options.mount(document.createElement('div')); } catch (error) { console.error(error); }
    try { options.onClose?.(); } catch (error) { console.error(error); }
    if (content) disposeContent(content);
  };
  const removeTab = (tab: Tab) => {
    const { key } = tab;
    // Plugins can keep state from open() in the disposer returned by mount().
    const content = mount(tab);
    try { tab.onClose?.(); } catch (error) { console.error(error); }
    disposeContent(content);
    tab.element.remove();
    tab.scopeRoot.remove();
    tabs.delete(key);
    records.delete(key);
    if (selected.get(tab.workspaceId) === key) selected.delete(tab.workspaceId);
    attempted.delete(key);
    opening.delete(key);
    replay.delete(key);
    focusWhenOpen.delete(key);
  };
  const recordOf = (plugin: string, workspaceId: string, id: string) => {
    const key = keyOf(plugin, workspaceId);
    const existing = records.get(key);
    if (existing && existing.plugin === plugin && existing.id === id && existing.workspaceId === workspaceId) return existing;
    const record = { ...(existing ?? {}), plugin, id, workspaceId };
    records.set(key, record);
    return record;
  };

  const add = (plugin: string, options: TabOptions, placement?: Placement) => {
    const automatic = placement !== undefined;
    const focus = placement?.focus ?? false;
    const token = placement?.token;
    const workspaceId = automatic ? placement.workspaceId : options.workspaceId ?? active;
    if (workspaceId === undefined) {
      discard(options);
      return;
    }
    if (workspacesKnown && !knownWorkspaces.has(workspaceId)) {
      discard(options);
      return;
    }
    const key = keyOf(plugin, workspaceId);
    const existing = tabs.get(key);
    if (automatic) {
      const stale = (opening.has(key) && opening.get(key) !== token)
        || (attempted.has(key) && attempted.get(key) !== token)
        || (existing?.attemptToken !== undefined && existing.attemptToken !== token);
      if (stale) {
        discard(options);
        return;
      }
    }
    replay.delete(key);
    if (existing) {
      if (options.title && existing.button.textContent !== options.title) {
        existing.button.textContent = options.title;
        existing.panel.setAttribute('aria-label', options.title);
      }
      existing.button.title = options.tooltip ?? options.title;
      if (focus) {
        focusWhenOpen.delete(key);
        select(key);
      } else if (!automatic) select(key);
      return;
    }
    const element = document.createElement('div');
    element.className = 'sidebar-tab';
    element.hidden = true;
    const button = document.createElement('button');
    button.setAttribute('role', 'tab');
    const title = options.title || plugins.get(plugin)?.title || plugin;
    button.textContent = title;
    button.title = options.tooltip ?? title;
    const { scopeRoot, page: panel } = pluginPage(plugin, 'sidebar-panel');
    panel.hidden = true;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-label', title);
    const tab: Tab = { key, plugin, element, button, panel, scopeRoot, workspaceId, mount: options.mount, onClose: options.onClose, attemptToken: token };
    button.onclick = () => select(tab.key);
    element.append(button);
    element.draggable = true;
    // A native drag swallows the click that would have chosen the tab, so the drag chooses it.
    dragSource(element, () => {
      dragging = tab.key;
      select(tab.key);
    }, () => { dragging = undefined; }, header);
    element.ondragover = (event) => {
      if (dragging === undefined || dragging === tab.key) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      element.dataset.drop = event.clientX < box.left + box.width / 2 ? 'before' : 'after';
    };
    onDragLeave(element);
    element.ondrop = (event) => {
      event.preventDefault();
      const source = dragging;
      const sourcePlugin = source === undefined ? undefined : tabs.get(source)?.plugin;
      if (sourcePlugin === undefined || sourcePlugin === tab.plugin) return;
      const from = pluginOrder.indexOf(sourcePlugin);
      let target = pluginOrder.indexOf(tab.plugin);
      if (from < 0 || target < 0) return;
      pluginOrder.splice(from, 1);
      if (from < target) target -= 1;
      pluginOrder.splice(target + (element.dataset.drop === 'after' ? 1 : 0), 0, sourcePlugin);
      syncOrder();
      save();
    };
    tabs.set(key, tab);
    recordOf(plugin, workspaceId, options.id);
    syncOrder();
    content.append(scopeRoot);
    attempted.delete(key);
    opening.delete(key);
    if (automatic) {
      const picked = selected.get(workspaceId);
      const hasPicked = picked !== undefined && tabs.has(picked);
      if (focus || focusWhenOpen.has(key)) {
        focusWhenOpen.delete(key);
        if (workspaceId === active) select(key);
        else selected.set(workspaceId, key);
      } else if (workspaceId === active && !hasPicked) {
        select(key, true);
      } else if (!hasPicked) {
        selected.set(workspaceId, key);
      }
      drawTabs();
    } else {
      select(key);
    }
    save();
  };

  const openMissing = (source: TabPlugin, workspaceId: string, request: OpenRequest = {}) => {
    const focus = request.focus === true;
    const rememberFocus = request.rememberFocus !== false;
    const key = keyOf(source.id, workspaceId);
    if (focus && rememberFocus) focusWhenOpen.add(key);
    if (tabs.has(key)) {
      if (focus) {
        focusWhenOpen.delete(key);
        select(key);
      }
      return;
    }
    if (opening.has(key)) {
      replay.add(key);
      return;
    }
    if (attempted.has(key) && !focus) return;
    if (focus) attempted.delete(key);
    if (workspacesKnown && !knownWorkspaces.has(workspaceId)) return;
    const token = Symbol();
    attempted.set(key, token);
    opening.set(key, token);
    const epoch = epochOf(workspaceId);
    const register: UiContext['host']['tabs'] = (options) => {
      if (epoch !== epochOf(workspaceId)) {
        discard(options);
        return;
      }
      add(source.id, options, { workspaceId, focus, token });
    };
    const finish = (failed: boolean) => {
      if (opening.get(key) !== token) return;
      opening.delete(key);
      const again = replay.delete(key);
      if (!tabs.has(key) && focusWhenOpen.has(key)) {
        focusWhenOpen.delete(key);
        if (again) {
          attempted.delete(key);
          if (active === workspaceId && confirmed === active) openMissing(source, workspaceId, { focus: true, rememberFocus: false });
          return;
        }
      }
      if (failed) {
        if (attempted.get(key) === token) attempted.delete(key);
        if (again && !tabs.has(key) && active === workspaceId && confirmed === active) openMissing(source, workspaceId);
        return;
      }
      if (again && attempted.get(key) === token) attempted.delete(key);
      if (!tabs.has(key) && !attempted.has(key) && active === workspaceId && confirmed === active) openMissing(source, workspaceId);
    };
    void source.open(register).then(() => finish(false), () => finish(true));
  };

  const ensure = (workspaceId: string) => {
    for (const source of plugins.values()) openMissing(source, workspaceId);
  };
  const scheduleEnsure = (id: string) => {
    if (!plugins.size) return;
    if ([...plugins.values()].every((source) => source.seen.has(id))) {
      clearTimeout(fallbackTimers.get(id));
      fallbackTimers.delete(id);
      ensure(id);
      return;
    }
    if (fallbackTimers.has(id)) return;
    const timer = window.setTimeout(() => {
      fallbackTimers.delete(id);
      if (active === id && confirmed === id) ensure(id);
    }, ACTIVE_FALLBACK);
    fallbackTimers.set(id, timer);
  };
  const offActive = window.wangcai.subscribe('workspace:active', (value) => {
    const id = (value as { workspaceId?: unknown } | null)?.workspaceId;
    if (typeof id !== 'string' || (workspacesKnown && !knownWorkspaces.has(id))) return;
    // A fresh report can make a plugin that declined earlier able to open now.
    for (const source of plugins.values()) {
      source.seen.add(id);
      attempted.delete(keyOf(source.id, id));
    }
    if (id !== active || confirmed !== id) return;
    clearTimeout(fallbackTimers.get(id));
    fallbackTimers.delete(id);
    // Plugin listeners on the same event update their own front before the tab opens.
    queueMicrotask(() => { if (active === id && confirmed === id) ensure(id); });
  });
  const register = (plugin: string, title: string, open: TabPlugin['open']) => {
    if (!pluginOrder.includes(plugin)) pluginOrder.push(plugin);
    plugins.set(plugin, { id: plugin, title, open, seen: new Set() });
    if (active !== undefined && confirmed === active) scheduleEnsure(active);
  };
  const ready = (id: string) => {
    if (id !== active) return;
    confirmed = id;
    scheduleEnsure(id);
  };

  const settle = (id: string | undefined) => {
    const same = id === active;
    active = id;
    if (!same) {
      confirmed = undefined;
      for (const timer of fallbackTimers.values()) clearTimeout(timer);
      fallbackTimers.clear();
    }
    collapsed = false;
    const wanted = selectedKey();
    const wantedTab = tabs.get(wanted);
    current = wantedTab && inFront(wantedTab) ? wanted : '';
    showSelected();
    if (same && active !== undefined && confirmed === active) scheduleEnsure(active);
  };
  const forgetWorkspace = (id: string) => {
    epochs.set(id, epochOf(id) + 1);
    for (const source of plugins.values()) {
      source.seen.delete(id);
      const key = keyOf(source.id, id);
      attempted.delete(key);
      opening.delete(key);
      replay.delete(key);
      focusWhenOpen.delete(key);
    }
    const timer = fallbackTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      fallbackTimers.delete(id);
    }
    selected.delete(id);
  };
  // A tab whose workspace a provider stopped serving goes with it.
  const closeGoneTabs = (ids: string[]) => {
    const present = new Set(ids);
    let changed = false;
    const gone = new Set<string>();
    for (const id of knownWorkspaces) if (!present.has(id)) gone.add(id);
    for (const [key, record] of [...records]) {
      const workspaceId = record.workspaceId;
      if (workspaceId === undefined || present.has(workspaceId)) continue;
      const tab = tabs.get(key);
      if (tab) {
        removeTab(tab);
        gone.add(workspaceId);
        changed = true;
      } else if (!knownWorkspaces.has(workspaceId) || !records.delete(key)) continue;
      else {
        gone.add(workspaceId);
        changed = true;
      }
    }
    for (const id of gone) forgetWorkspace(id);
    knownWorkspaces = present;
    workspacesKnown = true;
    if (current !== '' && !tabs.has(current)) current = '';
    if (changed) save();
  };

  return {
    element: right,
    closeGone: closeGoneTabs,
    settle,
    ready,
    register,
    takeKeys,
    takesKeys,
    open(plugin: string, options: TabOptions) {
      add(plugin, options);
    },
    /** Brings this plugin's tab in the workspace in front to the front, opening its default state when needed. */
    reveal(plugin: string) {
      const source = plugins.get(plugin);
      if (active === undefined) return source !== undefined;
      const key = keyOf(plugin, active);
      const tab = tabs.get(key);
      if (tab) {
        select(key);
        return true;
      }
      if (source) {
        openMissing(source, active, { focus: true });
        return true;
      }
      return false;
    },
    dispose() {
      offActive();
      for (const timer of fallbackTimers.values()) clearTimeout(timer);
      fallbackTimers.clear();
      document.removeEventListener('scroll', onScroll, true);
      for (const tab of tabs.values()) if (tab.content) disposeContent(tab.content);
      tabs.clear();
      plugins.clear();
      attempted.clear();
      opening.clear();
      replay.clear();
      focusWhenOpen.clear();
    },
  };
}
