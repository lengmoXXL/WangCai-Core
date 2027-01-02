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
// A tab is shared by every workspace; each workspace has its own content inside it.
type Variant = {
  workspaceId: string;
  mount: TabOptions['mount'];
  onClose?: TabOptions['onClose'];
  scopeRoot: HTMLElement;
  panel: HTMLElement;
  content?: TabContent;
  attemptToken?: symbol;
};
type Tab = {
  plugin: string;
  element: HTMLElement;
  button: HTMLButtonElement;
  variants: Map<string, Variant>;
};

export async function sidebarTabs(root: HTMLElement, mainPage: () => HTMLElement | undefined) {
  const right = document.createElement('aside');
  right.className = 'desktop-sidebar sidebar-right';
  right.setAttribute('aria-label', '右侧边栏');
  right.hidden = true;
  const header = document.createElement('header');
  header.className = 'sidebar-tabs';
  header.setAttribute('data-wc-scrollbar-hidden', '');
  const gap = document.createElement('div');
  gap.className = 'sidebar-tabs-gap';
  const tabsList = document.createElement('div');
  tabsList.className = 'sidebar-tabs-list';
  tabsList.setAttribute('data-wc-scrollbar-hidden', '');
  tabsList.setAttribute('role', 'tablist');
  tabsList.setAttribute('aria-label', '侧栏标签页');
  const dragArea = document.createElement('div');
  dragArea.className = 'sidebar-tabs-drag';
  header.append(gap, tabsList, dragArea);
  const content = document.createElement('div');
  content.className = 'sidebar-content';
  right.append(header, content);
  let active: string | undefined;
  let confirmed: string | undefined;
  const parseSelected = (value: unknown) => {
    const selected = new Map<string, string>();
    if (!value || typeof value !== 'object') return selected;
    for (const [workspaceId, plugin] of Object.entries(value as Record<string, unknown>)) {
      if (typeof plugin === 'string' && plugin) selected.set(workspaceId, plugin);
    }
    return selected;
  };
  let selectedByWorkspace = parseSelected(await call<Record<string, unknown>>('selected-tabs'));
  const setSelected = (workspaceId: string, plugin: string | undefined) => {
    if (selectedByWorkspace.get(workspaceId) === plugin) return;
    if (plugin === undefined) selectedByWorkspace.delete(workspaceId);
    else selectedByWorkspace.set(workspaceId, plugin);
    void call('save-selected-tab', workspaceId, plugin ?? null).catch(console.error);
  };
  let collapsed = false;
  const tabs = new Map<string, Tab>();
  const plugins = new Map<string, TabPlugin>();
  // In-flight and declined default opens carry a token so an old attempt can never clear a newer one.
  const deferred: Array<{ plugin: string; options: TabOptions }> = [];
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
  let servedIds = new Set<string>();
  let liveWorkspaceIds = new Set<string>();
  let hasWorkspaceList = false;
  // Open attempts and their retries are tracked per plugin and workspace.
  const scopeKey = (plugin: string, workspaceId: string) => JSON.stringify([plugin, workspaceId]);
  for (const record of await call<TabRecord[]>('tabs')) {
    if (!record || typeof record.plugin !== 'string' || records.has(record.plugin)) continue;
    records.set(record.plugin, { plugin: record.plugin, id: record.id });
    pluginOrder.push(record.plugin);
  }
  const rankOf = (plugin: string) => {
    const at = pluginOrder.indexOf(plugin);
    return at < 0 ? pluginOrder.length : at;
  };
  // The saved record order is how the global tab order survives a restart, so write it in pluginOrder.
  const save = () => {
    const entries = [...records.values()].sort((a, b) => rankOf(a.plugin) - rankOf(b.plugin));
    void call('save-tabs', entries).catch(console.error);
  };
  const syncOrder = () => {
    const sorted = [...tabs.values()].sort((a, b) => rankOf(a.plugin) - rankOf(b.plugin));
    const drawn = [...tabsList.children];
    if (sorted.some((tab, index) => drawn[index] !== tab.element) || drawn.length !== sorted.length) {
      tabsList.append(...sorted.map((tab) => tab.element));
    }
  };
  const variantOf = (plugin: string, workspaceId: string) => tabs.get(plugin)?.variants.get(workspaceId);
  const selectedOf = (workspaceId: string | undefined) => workspaceId === undefined ? '' : selectedByWorkspace.get(workspaceId) ?? '';
  const displayedOf = (workspaceId: string | undefined) => {
    if (workspaceId === undefined) return '';
    const selected = selectedOf(workspaceId);
    if (selected && variantOf(selected, workspaceId)) return selected;
    return pluginOrder.find((plugin) => variantOf(plugin, workspaceId)) ?? '';
  };

  const toggle = document.createElement('button');
  toggle.className = 'sidebar-toggle';
  toggle.textContent = '◨';
  toggle.setAttribute('aria-label', '切换右侧栏');
  toggle.setAttribute('aria-expanded', 'false');
  root.append(toggle);
  const setSidebarHidden = (hidden = collapsed || active === undefined || displayedOf(active) === '') => {
    right.hidden = hidden;
    toggle.setAttribute('aria-expanded', String(!hidden));
  };

  const drawTabs = () => {
    const current = displayedOf(active);
    const shown = current !== '';
    for (const tab of tabs.values()) {
      const isCurrent = tab.plugin === current;
      tab.element.hidden = !shown || active === undefined || !tab.variants.has(active);
      tab.button.setAttribute('aria-selected', String(isCurrent));
      for (const [workspaceId, variant] of tab.variants) {
        variant.panel.hidden = !shown || !isCurrent || workspaceId !== active;
      }
    }
  };
  const frontVariant = () => {
    if (right.hidden || active === undefined) return;
    return variantOf(displayedOf(active), active);
  };
  const mount = (variant: Variant, showing = false): TabContent => {
    try {
      const mounted = variant.content ??= variant.mount(variant.panel);
      if (showing) mounted.onSelect?.();
      return mounted;
    } catch (error) {
      console.error(`Mount ${variant.panel.dataset.plugin}:`, error);
      const message = document.createElement('div');
      message.className = 'plugin-error';
      message.textContent = `${variant.panel.dataset.plugin}: ${error instanceof Error ? error.message : String(error)}`;
      variant.panel.prepend(message);
      const mounted = variant.content;
      return variant.content = { dispose: () => mounted?.dispose() };
    }
  };
  const showSelected = () => {
    setSidebarHidden();
    drawTabs();
    const variant = frontVariant();
    if (variant) mount(variant, true);
  };
  const takeKeys = (page?: HTMLElement) => handKeysTo(page ?? frontVariant()?.panel ?? mainPage());
  // Whether the sidebar has a tab in front to hand the keys to: without one it is not a pane that can take them.
  const takesKeys = () => frontVariant() !== undefined;
  const showTab = (plugin: string, restoring = false) => {
    if (!restoring) collapsed = false;
    // The plugin's mount and onSelect can focus controls while the user is typing elsewhere.
    const panel = restoring && document.activeElement !== document.body ? variantOf(plugin, active ?? '')?.panel : undefined;
    if (panel) panel.inert = true;
    try {
      showSelected();
    } finally {
      if (panel) panel.inert = false;
    }
    if (!restoring || document.activeElement === document.body) takeKeys();
    tabs.get(plugin)?.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  const select = (plugin: string, restoring = false, workspaceId = active) => {
    const tab = tabs.get(plugin);
    if (workspaceId === undefined) return;
    setSelected(workspaceId, tab ? plugin : undefined);
    if (workspaceId !== active) {
      drawTabs();
      return;
    }
    showTab(plugin, restoring);
  };
  const offSelected = window.wangcai.subscribe('selected-tabs', (value) => {
    const next = parseSelected(value);
    const before = selectedOf(active);
    if (next.size === selectedByWorkspace.size && [...next].every(([id, plugin]) => selectedByWorkspace.get(id) === plugin)) return;
    selectedByWorkspace = next;
    if (active === undefined || selectedOf(active) === before) return;
    const displayed = displayedOf(active);
    if (displayed) showTab(displayed, true);
    else drawTabs();
  });
  const toggleSidebar = () => {
    const hadKeys = right.contains(document.activeElement);
    collapsed = !right.hidden;
    const displayed = displayedOf(active);
    setSidebarHidden(collapsed);
    // Showing a hidden sidebar mounts the displayed tab and hands it the keys without selecting it, which would overwrite
    // a saved choice whose plugin is still unavailable.
    if (!right.hidden && displayed) showTab(displayed);
    else {
      takeKeys();
      if (right.hidden && hadKeys && mainPage() === undefined) toggle.focus();
    }
  };
  toggle.onclick = toggleSidebar;

  // A rejected open still has to release what mount() set up, as closing a tab does. A superseded attempt is not a
  // tab closing, so it only disposes its mount and leaves the plugin's own resource to the attempt that won.
  const discard = (options: TabOptions, closing = true) => {
    let content: TabContent | undefined;
    try { content = options.mount(document.createElement('div')); } catch (error) { console.error(error); }
    if (closing) try { options.onClose?.(); } catch (error) { console.error(error); }
    if (content) void disposeSafely(() => content!.dispose());
  };
  const removeTab = (tab: Tab) => {
    tab.element.remove();
    tabs.delete(tab.plugin);
    records.delete(tab.plugin);
  };
  const removeVariant = (tab: Tab, variant: Variant) => {
    // Plugins can keep state from open() in the disposer returned by mount().
    const content = mount(variant);
    try { variant.onClose?.(); } catch (error) { console.error(error); }
    void disposeSafely(() => content.dispose());
    variant.scopeRoot.remove();
    tab.variants.delete(variant.workspaceId);
    if (!tab.variants.size) removeTab(tab);
  };
  const updateRecord = (plugin: string, id: string) => {
    const existing = records.get(plugin);
    if (existing?.id === id) return false;
    records.set(plugin, { plugin, id });
    return true;
  };

  const add = (plugin: string, options: TabOptions, placement?: Placement) => {
    const automatic = placement !== undefined;
    const focus = placement?.focus ?? false;
    const token = placement?.token;
    const workspaceId = automatic ? placement.workspaceId : options.workspaceId ?? active;
    if (workspaceId === undefined) {
      if (!automatic) deferred.push({ plugin, options });
      else discard(options);
      return;
    }
    if (hasWorkspaceList && !servedIds.has(workspaceId)) {
      discard(options);
      return;
    }
    const key = scopeKey(plugin, workspaceId);
    let tab = tabs.get(plugin);
    const existing = tab?.variants.get(workspaceId);
    if (automatic) {
      const stale = (opening.has(key) && opening.get(key) !== token)
        || (attempted.has(key) && attempted.get(key) !== token)
        || (existing?.attemptToken !== undefined && existing.attemptToken !== token);
      if (stale) {
        discard(options, false);
        return;
      }
    }
    replay.delete(key);
    if (existing) {
      if (options.title && tab!.button.textContent !== options.title) {
        tab!.button.textContent = options.title;
        existing.panel.setAttribute('aria-label', options.title);
      }
      tab!.button.title = options.tooltip ?? options.title;
      if (focus) {
        focusWhenOpen.delete(key);
        select(plugin, false, workspaceId);
      } else if (!automatic) select(plugin, false, workspaceId);
      if (updateRecord(plugin, options.id)) save();
      return;
    }
    const title = options.title || plugins.get(plugin)?.title || plugin;
    if (!tab) {
      const element = document.createElement('div');
      element.className = 'sidebar-tab';
      element.hidden = true;
      const button = document.createElement('button');
      button.setAttribute('role', 'tab');
      button.textContent = title;
      button.title = options.tooltip ?? title;
      tab = { plugin, element, button, variants: new Map() };
      button.onclick = () => select(plugin);
      element.append(button);
      element.draggable = true;
      // A native drag swallows the click that would have chosen the tab, so the drag chooses it.
      dragSource(element, () => {
        dragging = plugin;
        select(plugin);
      }, () => { dragging = undefined; }, tabsList);
      element.ondragover = (event) => {
        if (dragging === undefined || dragging === plugin) return;
        event.preventDefault();
        const box = element.getBoundingClientRect();
        element.dataset.drop = event.clientX < box.left + box.width / 2 ? 'before' : 'after';
      };
      onDragLeave(element);
      element.ondrop = (event) => {
        event.preventDefault();
        const sourcePlugin = dragging;
        if (sourcePlugin === undefined || sourcePlugin === plugin) return;
        const from = pluginOrder.indexOf(sourcePlugin);
        let target = pluginOrder.indexOf(plugin);
        if (from < 0 || target < 0) return;
        pluginOrder.splice(from, 1);
        if (from < target) target -= 1;
        pluginOrder.splice(target + (element.dataset.drop === 'after' ? 1 : 0), 0, sourcePlugin);
        syncOrder();
        save();
      };
      tabs.set(plugin, tab);
      syncOrder();
    }
    const { scopeRoot, page: panel } = pluginPage(plugin, 'sidebar-panel');
    panel.hidden = true;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-label', title);
    const variant: Variant = { workspaceId, mount: options.mount, onClose: options.onClose, scopeRoot, panel, attemptToken: token };
    tab.variants.set(workspaceId, variant);
    content.append(scopeRoot);
    attempted.delete(key);
    opening.delete(key);
    if (!automatic) {
      select(plugin, false, workspaceId);
    } else {
      const wanted = focus || focusWhenOpen.has(key);
      focusWhenOpen.delete(key);
      if (workspaceId !== active) {
        if (wanted || selectedOf(workspaceId) === '') setSelected(workspaceId, plugin);
        drawTabs();
      } else if (wanted) select(plugin);
      // First tab or the saved tab's content: select records the first choice or restores the saved one without stealing
      // focus while typing; an unavailable saved tab is only shown via showTab so its preference is not overwritten.
      else if (selectedOf(active) === '' || selectedOf(active) === plugin) select(plugin, true);
      else if (displayedOf(active) === plugin) showTab(plugin, true);
      else drawTabs();
    }
    if (updateRecord(plugin, options.id)) save();
  };

  const openMissing = (source: TabPlugin, workspaceId: string, request: OpenRequest = {}) => {
    const focus = request.focus === true;
    const rememberFocus = request.rememberFocus !== false;
    const key = scopeKey(source.id, workspaceId);
    const exists = () => variantOf(source.id, workspaceId) !== undefined;
    if (focus && rememberFocus) focusWhenOpen.add(key);
    if (exists()) {
      if (focus) {
        focusWhenOpen.delete(key);
        select(source.id, false, workspaceId);
      }
      return;
    }
    if (opening.has(key)) {
      replay.add(key);
      return;
    }
    if (attempted.has(key) && !focus) return;
    if (focus) attempted.delete(key);
    if (hasWorkspaceList && !servedIds.has(workspaceId)) return;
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
      if (!exists() && focusWhenOpen.has(key)) {
        focusWhenOpen.delete(key);
        if (again) {
          attempted.delete(key);
          if (active === workspaceId && confirmed === active) openMissing(source, workspaceId, { focus: true, rememberFocus: false });
          return;
        }
      }
      if (failed) {
        if (attempted.get(key) === token) attempted.delete(key);
        if (again && !exists() && active === workspaceId && confirmed === active) openMissing(source, workspaceId);
        return;
      }
      if (again && attempted.get(key) === token) attempted.delete(key);
      if (!exists() && !attempted.has(key) && active === workspaceId && confirmed === active) openMissing(source, workspaceId);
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
    if (typeof id !== 'string' || (hasWorkspaceList && !servedIds.has(id))) return;
    // A fresh report can make a plugin that declined earlier able to open now.
    for (const source of plugins.values()) {
      source.seen.add(id);
      attempted.delete(scopeKey(source.id, id));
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
    if (id !== undefined) {
      for (const pending of deferred.splice(0)) add(pending.plugin, pending.options);
    }
    showSelected();
    if (same && active !== undefined && confirmed === active) scheduleEnsure(active);
  };
  const forgetWorkspace = (id: string, removeSelection: boolean) => {
    epochs.set(id, epochOf(id) + 1);
    if (removeSelection) setSelected(id, undefined);
    for (const source of plugins.values()) {
      source.seen.delete(id);
      const key = scopeKey(source.id, id);
      attempted.delete(key);
      opening.delete(key);
      replay.delete(key);
      focusWhenOpen.delete(key);
    }
    clearTimeout(fallbackTimers.get(id));
    fallbackTimers.delete(id);
  };
  // Content whose workspace this window no longer serves is released; only workspaces absent from the live list are gone.
  const closeGoneTabs = (contentIds: string[], liveIds: string[]) => {
    const present = new Set(contentIds);
    const live = new Set(liveIds);
    let changed = false;
    const released = new Set<string>();
    const gone = new Set<string>();
    for (const id of liveWorkspaceIds) if (!live.has(id)) gone.add(id);
    for (const id of servedIds) {
      if (present.has(id)) continue;
      if (live.has(id)) released.add(id);
      else gone.add(id);
    }
    for (const tab of [...tabs.values()]) {
      for (const variant of [...tab.variants.values()]) {
        if (present.has(variant.workspaceId)) continue;
        if (live.has(variant.workspaceId)) released.add(variant.workspaceId);
        else gone.add(variant.workspaceId);
        removeVariant(tab, variant);
        changed = true;
      }
    }
    for (const id of released) forgetWorkspace(id, false);
    for (const id of gone) forgetWorkspace(id, true);
    servedIds = present;
    liveWorkspaceIds = live;
    hasWorkspaceList = true;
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
    toggleSidebar,
    open(plugin: string, options: TabOptions) {
      add(plugin, options);
    },
    /** Brings this plugin's tab to the front, opening its default state in the workspace in front when needed. */
    reveal(plugin: string) {
      const source = plugins.get(plugin);
      if (active === undefined) return source !== undefined;
      if (variantOf(plugin, active)) {
        select(plugin);
        return true;
      }
      if (!source && !tabs.has(plugin)) return false;
      if (tabs.has(plugin)) select(plugin);
      if (source) openMissing(source, active, { focus: true });
      return true;
    },
    dispose() {
      offActive();
      offSelected();
      for (const timer of fallbackTimers.values()) clearTimeout(timer);
      fallbackTimers.clear();
      for (const tab of tabs.values()) {
        for (const variant of tab.variants.values()) {
          const content = variant.content;
          if (content) void disposeSafely(() => content.dispose());
        }
      }
      for (const pending of deferred.splice(0)) discard(pending.options);
      tabs.clear();
      plugins.clear();
      selectedByWorkspace.clear();
      attempted.clear();
      opening.clear();
      replay.clear();
      focusWhenOpen.clear();
    },
  };
}
