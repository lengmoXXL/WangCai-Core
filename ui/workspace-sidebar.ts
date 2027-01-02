import type { WorkspaceActive, WorkspaceMenuItem, WorkspaceRow, WorkspaceStatus } from '@lengmoxxl/sdk';
import type { Dispose } from '@lengmoxxl/sdk/channel';
import type { WorkspaceGroup } from '@lengmoxxl/sdk/bridge';
import { call } from './bridge';
import { clampMenu, clearDrop, dragSource, onDragLeave } from './layout';
import { workspaceOrder, type WorkspaceTarget, type WorkspaceGroupEntry } from './workspace-order';

// A div with a role is not a button, so it answers a click and the keys a button would.
const onActivate = (element: HTMLElement, action: () => void) => {
  element.onclick = action;
  element.onkeydown = (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    action();
  };
};


/** What a provider reports in the `git` of a `workspace-git` payload, as the `@lengmoxxl/sdk` README describes it. */
type WorkspaceGit = { branch: string; ahead: number; behind: number; dirty: boolean };

/** What the list asks of the tab strip, which is the one that holds every tab. */
interface WorkspaceTabs {
  /** Releases tab content for workspaces absent from `contentIds`; only workspaces absent from `liveIds` are forgotten, so a detached workspace keeps its saved selection. */
  closeGone(contentIds: string[], liveIds: string[]): void;
  settle(id: string | undefined): void;
  /** The provider has selected this workspace, so its plugins can open their default content for it. */
  ready(id: string): void;
  /** The keys go to this page, else to the tab in front, else to the page in the main pane. */
  takeKeys(page?: HTMLElement): void;
}

/** The left sidebar: one row per workspace a provider serves, gathered under the groups the window holds. */
export async function workspaceSidebar(options: {
  root: HTMLElement;
  providers: string[];
  tabs: WorkspaceTabs;
  closing: () => boolean;
  disposers: Dispose[];
  /** The workspace this window is pinned to when it was torn off the main window. */
  pinned?: string;
  /** Where a detached window draws the pinned row's status in its titlebar. */
  titlebar?: HTMLElement;
}) {
  const { root, providers, tabs, closing, disposers, pinned, titlebar } = options;
  const element = document.createElement('aside');
  element.className = 'desktop-sidebar sidebar-left';
  const rowsByProvider = new Map(providers.map((id) => [id, [] as WorkspaceRow[]]));
  const allRows = () => [...rowsByProvider.values()].flat();
  const servedRows = () => pinned === undefined ? allRows() : allRows().filter((row) => row.id === pinned);
  let detached = new Set<string>(await call<string[]>('detached').catch((error: unknown) => {
    // A failed lookup leaves all rows selectable; the next detached event corrects them.
    console.error(error);
    return [];
  }));
  // A detached workspace is greyed in its parent and only usable in its own window.
  const isDetached = (id: string) => detached.has(id) && id !== pinned;
  const selectable = (row: WorkspaceRow) => !isDetached(row.id);
  const workspaceOf = (id: string | undefined) => {
    if (id === undefined || (pinned !== undefined && id !== pinned)) return;
    for (const [provider, rows] of rowsByProvider) {
      const row = rows.find((row) => row.id === id);
      if (row) return { provider, row };
    }
  };
  let groups = pinned === undefined ? await call<WorkspaceGroup[]>('groups') : [];
  // The workspace in front.
  let active: string | undefined;
  let resolveReady: (() => void) | undefined;
  const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
  let selecting = 0;
  const markReady = () => {
    if (selecting > 0) return;
    resolveReady?.();
    resolveReady = undefined;
  };
  let titleRow: HTMLElement | undefined;
  // The front the provider last reported, which can arrive before the rows that hold it do.
  let reported: string | undefined;
  // Ids that disappeared from the served rows; late reports for them must not come back.
  const closedWorkspaces = new Set<string>();
  const groupById = (id: string | undefined) => groups.find((group) => group.id === id);
  // What the list is made of, with what an agent reports left out: a status flip changes a row, not the list.
  const shapeOf = (rows: WorkspaceRow[]) => JSON.stringify(rows.map(({ status, ...rest }) => rest));
  let drawnShape = '';
  let drawnIds: string[] = [];
  let dragging: WorkspaceTarget | undefined;
  const heading = document.createElement('h2');
  heading.id = 'workspace-heading';
  heading.className = 'workspace-heading';
  heading.textContent = '工作区';
  const workspaceList = document.createElement('nav');
  workspaceList.className = 'workspaces';
  workspaceList.setAttribute('data-wc-scrollbar-hidden', '');
  workspaceList.setAttribute('role', 'tablist');
  workspaceList.setAttribute('aria-labelledby', heading.id);
  workspaceList.setAttribute('aria-orientation', 'vertical');
  element.append(heading, workspaceList);

  // A workspace row is a draggable tab and a group bar folds where it stands, so renaming either asks in a
  // dialog rather than in place.
  const renameScrim = document.createElement('div');
  renameScrim.className = 'menu-scrim rename-scrim';
  renameScrim.hidden = true;
  const renameDialog = document.createElement('form');
  renameDialog.className = 'rename-dialog';
  renameDialog.setAttribute('role', 'dialog');
  const renameInput = document.createElement('input');
  renameInput.className = 'rename-input';
  const renameNote = document.createElement('p');
  renameNote.className = 'rename-note';
  renameNote.setAttribute('role', 'alert');
  const renameCancel = document.createElement('button');
  renameCancel.type = 'button';
  renameCancel.textContent = '取消';
  const renameSubmit = document.createElement('button');
  renameSubmit.type = 'submit';
  renameSubmit.textContent = '重命名';
  const renameActions = document.createElement('div');
  renameActions.className = 'rename-actions';
  renameActions.append(renameCancel, renameSubmit);
  renameDialog.append(renameInput, renameNote, renameActions);
  renameScrim.append(renameDialog);
  root.append(renameScrim);
  let renameTarget: WorkspaceTarget | undefined;
  const hideRename = () => { renameScrim.hidden = true; renameTarget = undefined; };
  const openRename = (target: WorkspaceTarget) => {
    renameTarget = target;
    const forGroup = target.kind === 'group';
    renameDialog.setAttribute('aria-label', forGroup ? '重命名分组' : '重命名工作区');
    renameInput.setAttribute('aria-label', forGroup ? '分组名称' : '工作区名字');
    renameInput.placeholder = forGroup ? '' : '留空则恢复默认名字';
    renameInput.value = forGroup
      ? groupById(target.id)!.name
      : workspaceOf(target.id)?.row.label ?? '';
    renameNote.textContent = '';
    renameScrim.hidden = false;
    renameInput.focus();
    renameInput.select();
  };
  renameScrim.onclick = (event) => { if (!renameDialog.contains(event.target as Node)) hideRename(); };
  renameCancel.onclick = hideRename;
  renameDialog.onsubmit = async (event) => {
    event.preventDefault();
    const target = renameTarget;
    if (!target) return;
    renameSubmit.disabled = true;
    try {
      if (target.kind === 'group') {
        const name = renameInput.value.trim();
        if (!name) {
          renameNote.textContent = '分组名称不能为空';
          return;
        }
        renameGroup(target.id, name);
      } else {
        const provider = workspaceOf(target.id)?.provider;
        if (!provider) return;
        await call('request', provider, 'workspace-rename', { id: target.id, name: renameInput.value });
        await refreshRows();
      }
      hideRename();
    } catch (error) {
      renameNote.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      renameSubmit.disabled = false;
    }
  };

  const rowMenu = document.createElement('div');
  rowMenu.id = 'workspace-row-menu';
  rowMenu.className = 'view-menu';
  rowMenu.setAttribute('role', 'menu');
  rowMenu.setAttribute('aria-label', '工作区');
  const rowBackdrop = document.createElement('div');
  rowBackdrop.className = 'menu-scrim';
  rowBackdrop.hidden = true;
  rowBackdrop.append(rowMenu);
  root.append(rowBackdrop);
  const hideRowMenu = () => { rowBackdrop.hidden = true; };
  // A click on an entry belongs to the entry, which decides for itself when the menu goes away.
  rowBackdrop.onclick = (event) => { if (!rowMenu.contains(event.target as Node)) hideRowMenu(); };

  const openRowMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const at = { left: event.clientX, top: event.clientY };
    const target = event.target as Element;
    const menuRow = target.closest<HTMLElement>('.workspace')?.dataset.workspace;
    if (pinned !== undefined && menuRow === undefined) return;
    const menuGroup = target.closest<HTMLElement>('.workspace-group')?.dataset.group;
    rowMenu.replaceChildren();
    rowMenu.style.left = `${at.left}px`;
    rowMenu.style.top = `${at.top}px`;
    rowBackdrop.hidden = false;
    const items: HTMLElement[] = [];
    const entry = (label: string, action: () => void) => {
      const button = document.createElement('button');
      button.setAttribute('role', 'menuitem');
      button.textContent = label;
      button.onclick = action;
      return button;
    };
    if (menuRow !== undefined) {
      items.push(entry('重命名', () => { hideRowMenu(); openRename({ kind: 'workspace', id: menuRow }); }));
      if (!detached.has(menuRow)) {
        items.push(entry('拆出窗口', () => {
          hideRowMenu();
          const title = workspaceOf(menuRow)?.row.label;
          void call<string[]>('window-detach', { workspaceId: menuRow, title }).then(applyDetached).catch(console.error);
        }));
      }
      if (menuGroup !== undefined) items.push(entry('移出分组', () => { hideRowMenu(); fileRow(menuRow); }));
      for (const other of groups) {
        if (other.id !== menuGroup) items.push(entry(`移入 ${other.name}`, () => { hideRowMenu(); fileRow(menuRow, other.id); }));
      }
      items.push(entry('关闭工作区', () => {
        const provider = workspaceOf(menuRow)?.provider;
        hideRowMenu();
        if (!provider) return;
        const closingWindow = isDetached(menuRow) ? call('window-close', { workspaceId: menuRow }).catch(console.error) : Promise.resolve();
        void closingWindow.then(() => call('request', provider, 'workspace-close', { id: menuRow })).then(refreshRows).catch(console.error);
      }));
    } else if (menuGroup !== undefined) {
      items.push(
        entry('重命名分组', () => { hideRowMenu(); openRename({ kind: 'group', id: menuGroup }); }),
        entry('删除分组', () => { hideRowMenu(); removeGroup(menuGroup); }),
      );
    } else {
      for (const provider of providers) {
        let menuItems: WorkspaceMenuItem[];
        try {
          menuItems = await call<WorkspaceMenuItem[]>('request', provider, 'workspace-menu');
        } catch (error) {
          if (!closing()) console.error(error);
          continue;
        }
        for (const item of menuItems) {
          const hint = document.createElement('span');
          hint.textContent = item.hint ?? '';
          const button = entry(`新建 ${item.label}`, async () => {
            button.disabled = true;
            hint.textContent = '连接中…';
            try {
              const created = await call<{ id: string }>('request', provider, 'workspace-create', { key: item.key });
              hideRowMenu();
              await refreshRows();
              selectWorkspace(created.id);
            } catch (error) {
              hint.textContent = error instanceof Error ? error.message : String(error);
              button.title = hint.textContent;
              button.disabled = false;
            }
          });
          button.append(hint);
          if (item.error) button.title = item.error;
          items.push(button);
        }
      }
      if (servedRows().length > 0) items.push(entry('新建分组', () => { hideRowMenu(); createGroup(); }));
      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'menu-empty';
        empty.textContent = '没有可用的工作区';
        items.push(empty);
      }
    }
    rowMenu.replaceChildren(...items);
    clampMenu(rowMenu, at);
  };
  workspaceList.oncontextmenu = openRowMenu;

  const escapeOverlays = (event: KeyboardEvent) => { if (event.key === 'Escape') { hideRename(); hideRowMenu(); } };
  document.addEventListener('keydown', escapeOverlays);
  disposers.push(() => document.removeEventListener('keydown', escapeOverlays));

  /** A plugin whose views are sidebar tabs has no page in the main pane: Core keeps it hidden. */
  const pageOf = (provider: string) => document.querySelector<HTMLElement>(`.desktop-main:not([hidden]) [data-plugin="${CSS.escape(provider)}"]:not([hidden])`) ?? undefined;
  const showWorkspacePage = (provider: string | undefined) => {
    for (const page of document.querySelectorAll<HTMLElement>('.desktop-main [data-workspace-page]')) {
      // With no active workspace each provider still draws its own empty state.
      page.hidden = provider !== undefined && page.dataset.plugin !== provider;
    }
  };

  // Selecting a workspace hands focus to its page. Redrawing the same list must leave focus alone.
  const bringForward = ({ provider, row }: { provider: string; row: WorkspaceRow }, pendingSelect = false) => {
    active = row.id;
    // Looking at a workspace is what clears the completion it reported, and only that one.
    if (row.status === 'finished') acknowledged.add(row.id);
    showWorkspacePage(provider);
    showRows();
    tabs.settle(row.id);
    tabs.takeKeys(pageOf(provider));
    // The provider reports a switch after its listeners have seen it; a click waits for the provider's reply.
    if (!pendingSelect) queueMicrotask(() => { tabs.ready(row.id); markReady(); });
  };
  const selectWorkspace = (id: string) => {
    const workspace = workspaceOf(id);
    if (!workspace || isDetached(id)) return Promise.resolve();
    reported = id;
    bringForward(workspace, true);
    selecting += 1;
    const settle = () => { selecting -= 1; markReady(); };
    return call('request', workspace.provider, 'workspace-select', { id }).then(() => {
      tabs.ready(id);
      settle();
    }).catch((error: unknown) => {
      console.error(error);
      settle();
    });
  };
  const activateWorkspace = (id: string) => {
    if (isDetached(id)) {
      void call('window-focus', { workspaceId: id }).catch(console.error);
      return;
    }
    selectWorkspace(id);
  };

  let refreshRevision = 0;
  const refreshWaiters: { resolve(): void; reject(error: unknown): void }[] = [];
  // Status events can arrive while a provider list request is in flight; the newer event must win over a stale reply.
  const statusUpdates = new Map<string, { status: WorkspaceStatus; revision: number }>();
  let statusRevision = 0;
  const pullRows = async (revision: number) => {
    const previous = new Map(servedRows().map((row) => [row.id, row]));
    const statusAtStart = statusRevision;
    const replies = new Map<string, WorkspaceRow[]>();
    for (const provider of providers) {
      try {
        replies.set(provider, await call<WorkspaceRow[]>('request', provider, 'workspaces'));
      } catch (error) {
        // A provider that cannot answer keeps the rows it had: a lost reply must not close its workspaces.
        if (!closing()) console.error(error);
      }
      if (revision !== refreshRevision || closing()) return;
    }
    for (const [provider, rows] of replies) {
      for (const row of rows) {
        const live = statusUpdates.get(row.id);
        if (live && live.revision > statusAtStart) row.status = live.status;
      }
      rowsByProvider.set(provider, rows);
    }
    const rows = servedRows();
    const ids = rows.map((row) => row.id);
    const presentIds = new Set(ids);
    for (const id of previous.keys()) if (!presentIds.has(id)) closedWorkspaces.add(id);
    for (const id of presentIds) closedWorkspaces.delete(id);
    for (const id of statusUpdates.keys()) if (!presentIds.has(id)) statusUpdates.delete(id);
    if (reported !== undefined && closedWorkspaces.has(reported)) reported = undefined;
    const contentIds = rows.filter(selectable).map((row) => row.id);
    tabs.closeGone(contentIds, ids);
    const reportedWorkspace = workspaceOf(reported);
    const activeWorkspace = workspaceOf(active);
    const front = reportedWorkspace && selectable(reportedWorkspace.row) ? reportedWorkspace
      : activeWorkspace && selectable(activeWorkspace.row) ? activeWorkspace
        : undefined;
    if (!front) {
      // The old sidebar still holds the closed row and its neighbors in display order.
      const previousRows = listLines('.workspace');
      const at = previousRows.findIndex((row) => row.dataset.workspace === active);
      const canSelect = (row: HTMLElement) => isVisibleLine(row) && presentIds.has(row.dataset.workspace!) && !isDetached(row.dataset.workspace!);
      const neighbor = at < 0 ? undefined
        : previousRows.slice(at + 1).find(canSelect) ?? previousRows.slice(0, at).reverse().find(canSelect);
      const next = neighbor?.dataset.workspace ?? contentIds[0];
      if (next !== undefined) {
        await selectWorkspace(next);
        return;
      }
      const hadActive = active !== undefined;
      active = undefined;
      showWorkspacePage(undefined);
      if (hadActive) {
        tabs.settle(undefined);
        showRows(rows, shapeOf(rows));
        markReady();
        return;
      }
    } else if (front.row.id !== active) {
      bringForward(front);
      return;
    }
    // Nothing but a reported status moved: its row is patched in place.
    const shape = shapeOf(rows);
    if (shape === drawnShape) {
      for (const row of rows) if ((row.status ?? 'idle') !== (previous.get(row.id)?.status ?? 'idle')) patchState(row);
      markReady();
      return;
    }
    // Renames and status updates must not reselect the active tab.
    const sameOrder = ids.length === drawnIds.length && ids.every((id, at) => id === drawnIds[at]);
    showRows(rows, shape);
    if (!sameOrder) tabs.settle(active);
    markReady();
  };

  const refreshRows = () => {
    if (closing()) return Promise.resolve();
    const revision = ++refreshRevision;
    const completed = new Promise<void>((resolve, reject) => refreshWaiters.push({ resolve, reject }));
    // Menu actions can depend on the latest rows even if the pull they started gets superseded.
    const takeWaiters = () => revision === refreshRevision ? refreshWaiters.splice(0) : [];
    void pullRows(revision).then(
      () => { for (const waiter of takeWaiters()) waiter.resolve(); },
      (error) => { for (const waiter of takeWaiters()) waiter.reject(error); },
    );
    return completed;
  };

  const saveGroupsAndDraw = () => {
    if (pinned !== undefined) return;
    void call('save-groups', groups).catch(console.error);
    showRows();
  };
  // A row joins the group it was filed into, if any, and leaves the one it was in. The write at the end also carries
  // any slot the caller changed just before.
  const fileRow = (id: string, groupId?: string) => {
    for (const group of groups) {
      const at = group.workspaces.indexOf(id);
      if (group.id === groupId) {
        if (at < 0) group.workspaces.push(id);
        // A row filed into a folded group would otherwise leave no trace of where it went.
        group.collapsed = false;
      } else if (at >= 0) group.workspaces.splice(at, 1);
    }
    saveGroupsAndDraw();
  };
  const removeGroup = (id: string) => {
    groups.splice(groups.findIndex((group) => group.id === id), 1);
    saveGroupsAndDraw();
  };
  const renameGroup = (id: string, name: string) => {
    groupById(id)!.name = name;
    saveGroupsAndDraw();
  };
  const createGroup = () => {
    let number = groups.length + 1;
    while (groups.some((group) => group.id === `g${number}`)) number += 1;
    const group: WorkspaceGroup = { id: `g${number}`, name: '新分组', collapsed: false, workspaces: [] };
    groups.push(group);
    saveGroupsAndDraw();
    openRename({ kind: 'group', id: group.id });
  };

  const moveRow = (id: string, before?: string) => {
    const provider = workspaceOf(id)?.provider;
    if (!provider || before === id) return;
    void call('request', provider, 'workspace-move', before === undefined ? { id } : { id, before }).then(refreshRows).catch(console.error);
  };

  const gitStates = new Map<string, WorkspaceGit | null>();
  const acknowledged = new Set<string>();
  const agentStateLabels: Record<WorkspaceStatus, string> = { idle: '空闲', working: '工作中', blocked: '等待确认', error: '出错', finished: '已完成' };

  // The circle a working workspace turns.
  const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
  let frame = 0;
  let timer = 0;
  const spinning = () => !closing() && workspaceList.querySelector('.workspace[data-state="working"]') !== null;
  const markOf = (state: WorkspaceStatus) =>
    state === 'working' ? FRAMES[frame] : state === 'finished' ? '✓' : state === 'blocked' ? '!' : state === 'error' ? '✗' : '';
  const turn = () => {
    frame = (frame + 1) % FRAMES.length;
    for (const mark of workspaceList.querySelectorAll<HTMLElement>('.workspace[data-state="working"] .state')) mark.textContent = markOf('working');
    if (titleRow?.dataset.state === 'working') titleRow.querySelector<HTMLElement>('.state')!.textContent = markOf('working');
    timer = spinning() ? window.setTimeout(turn, 80) : 0;
  };
  const turnIfWorking = () => { if (!timer && spinning()) turn(); };
  disposers.push(() => clearTimeout(timer));

  const paint = (element: HTMLElement, row: WorkspaceRow) => {
    const status = row.status ?? 'idle';
    // A remembered finish would hide the next one, so any other state drops it.
    if (status !== 'finished') acknowledged.delete(row.id);
    const drawn: WorkspaceStatus = acknowledged.has(row.id) ? 'idle' : status;
    element.dataset.state = drawn;
    element.setAttribute('aria-label', `${row.label} · ${row.machine} · ${agentStateLabels[drawn]}`);
    element.querySelector<HTMLElement>('.state')!.textContent = markOf(drawn);
    turnIfWorking();
  };
  const paintGit = (element: HTMLElement, git: WorkspaceGit | null) => {
    const cell = element.querySelector<HTMLElement>('.git')!;
    const mark = element.querySelector<HTMLElement>('.changes')!;
    const counts = git && (git.ahead || git.behind) ? git : null;
    // Hidden, neither takes room: no commits either side leaves the row's end bare, no changes leaves the name bare.
    cell.hidden = !counts;
    mark.hidden = !git?.dirty;
    cell.replaceChildren();
    if (counts) {
      const part = (text: string, className: string) => {
        const span = document.createElement('span');
        span.className = className;
        span.textContent = text;
        cell.append(span);
      };
      if (counts.behind) part(`↓${counts.behind}`, 'behind');
      if (counts.ahead) part(`↑${counts.ahead}`, 'ahead');
    }
    cell.title = git ? [git.branch, git.behind && `${git.behind} 个提交待拉取`, git.ahead && `${git.ahead} 个提交待推送`, git.dirty && '有未提交的修改']
      .filter(Boolean).join(' · ') : '';
  };
  const fillRow = (element: HTMLElement, label: string, machine: string) => {
    const state = document.createElement('span');
    state.className = 'state';
    state.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = label;
    const changes = document.createElement('span');
    changes.className = 'changes';
    changes.textContent = '*';
    changes.setAttribute('aria-hidden', 'true');
    const gitCell = document.createElement('span');
    gitCell.className = 'git';
    gitCell.setAttribute('aria-hidden', 'true');
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = machine;
    element.append(state, name, changes, gitCell, meta);
  };
  if (titlebar && pinned !== undefined) {
    titleRow = document.createElement('div');
    titleRow.className = 'workspace titlebar-workspace';
    titleRow.setAttribute('role', 'status');
    titleRow.hidden = true;
    fillRow(titleRow, '', '');
    titlebar.append(titleRow);
  }
  const syncTitlebar = (rows = servedRows()) => {
    if (!titleRow) return;
    const row = rows.find((item) => item.id === pinned);
    if (!row) {
      titleRow.hidden = true;
      return;
    }
    titleRow.hidden = false;
    titleRow.dataset.workspace = row.id;
    titleRow.querySelector<HTMLElement>('.name')!.textContent = row.label;
    titleRow.querySelector<HTMLElement>('.meta')!.textContent = row.machine;
    paint(titleRow, row);
    paintGit(titleRow, gitStates.get(row.id) ?? null);
  };
  const rowOf = (id: string) => workspaceList.querySelector<HTMLElement>(`[data-workspace="${CSS.escape(id)}"]`);
  const markDetached = (element: HTMLElement, id: string) => {
    const off = isDetached(id);
    element.toggleAttribute('data-detached', off);
    element.title = off ? '在独立窗口中打开' : '';
  };
  const patchState = (row: WorkspaceRow) => {
    const element = rowOf(row.id);
    if (element) paint(element, row);
    if (row.id === pinned) syncTitlebar();
  };

  // The keys walk the list where the eye is: j and k move the cursor a line at a time and leave the workspace in front
  // alone, l switches to the line under the cursor — which is where the keys go —, h folds the group it sits in, and
  // gg and G are the two ends of the list.
  const LINES = '.workspace, .workspace-group-bar';
  const listLines = (selector = LINES) => [...workspaceList.querySelectorAll<HTMLElement>(selector)];
  const isVisibleLine = (line: HTMLElement) => line.offsetParent !== null;
  const visibleLines = (selector?: string) => listLines(selector).filter(isVisibleLine);
  const cursorLine = () => document.activeElement?.closest<HTMLElement>(LINES);
  // A fold is the bar's own click, which writes it down and draws it where it stands. Folding under the keys takes them
  // to the bar, since the row they were on is the one that went.
  const foldFocusedGroup = (open: boolean) => {
    const block = cursorLine()?.closest<HTMLElement>('.workspace-group');
    const group = groupById(block?.dataset.group);
    if (!group || group.collapsed === !open) return;
    const bar = block?.querySelector<HTMLElement>('.workspace-group-bar');
    bar?.click();
    if (!open) bar?.focus();
  };
  const stepCursor = (step: number) => {
    const lines = visibleLines();
    if (!lines.length) return;
    const cursor = cursorLine();
    const at = cursor ? lines.indexOf(cursor) : -1;
    lines[at < 0 ? 0 : Math.min(lines.length - 1, Math.max(0, at + step))].focus();
  };
  const jumpCursor = (to: 'first' | 'last') => {
    const lines = visibleLines();
    (to === 'first' ? lines[0] : lines[lines.length - 1])?.focus();
  };
  // A row is entered as a switch; a group's bar only opens the rows under it.
  const openFocused = () => {
    const id = cursorLine()?.dataset.workspace;
    if (id !== undefined) activateWorkspace(id);
    else foldFocusedGroup(true);
  };
  // A g waits for the press after it: a second g is gg, anything else cancels it.
  let afterG = false;
  const clearAfterG = () => { afterG = false; };
  const onListKeys = (event: KeyboardEvent) => {
    const second = afterG;
    afterG = false;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    // A shifted press belongs to the window, but for G: a driven keyboard sends it as a shifted g rather than as a
    // capital, so both are read as G here.
    const key = event.shiftKey ? event.key.toUpperCase() : event.key;
    if (event.shiftKey && key !== 'G') return;
    if (key === 'j' || key === 'k') stepCursor(key === 'j' ? 1 : -1);
    else if (key === 'h') foldFocusedGroup(false);
    else if (key === 'l') openFocused();
    else if (key === 'G') jumpCursor('last');
    else if (key === 'g') {
      if (second) jumpCursor('first');
      else afterG = true;
    } else return;
    event.preventDefault();
  };
  // Focusable without a tab stop, so a list with no row to stand on still takes the keys.
  workspaceList.tabIndex = -1;
  workspaceList.addEventListener('keydown', onListKeys);
  workspaceList.addEventListener('pointerdown', clearAfterG);
  workspaceList.addEventListener('focusout', clearAfterG);
  disposers.push(() => {
    workspaceList.removeEventListener('keydown', onListKeys);
    workspaceList.removeEventListener('pointerdown', clearAfterG);
    workspaceList.removeEventListener('focusout', clearAfterG);
  });

  const dragEntry = (element: HTMLElement, source: WorkspaceTarget) => {
    if (pinned !== undefined) return;
    dragSource(element, () => { dragging = source; }, () => { dragging = undefined; }, workspaceList);
  };

  const workspaceRow = (row: WorkspaceRow) => {
    const element = document.createElement('div');
    element.className = `workspace${row.id === active ? ' selected' : ''}`;
    element.setAttribute('role', 'tab');
    element.setAttribute('aria-selected', String(row.id === active));
    element.dataset.workspace = row.id;
    element.tabIndex = 0;
    element.draggable = pinned === undefined;
    // The machine comes last, so a long name eats into the middle of the line rather than into the address of the machine.
    fillRow(element, row.label, row.machine);
    paint(element, row);
    paintGit(element, gitStates.get(row.id) ?? null);
    markDetached(element, row.id);
    onActivate(element, () => activateWorkspace(row.id));
    dragEntry(element, { kind: 'workspace', id: row.id });
    return element;
  };

  const groupBlock = ({ group, members }: WorkspaceGroupEntry, groupLine: (index: number) => HTMLElement) => {
    const block = document.createElement('div');
    block.className = 'workspace-group';
    block.setAttribute('role', 'presentation');
    block.dataset.group = group.id;
    const bar = document.createElement('div');
    bar.className = 'workspace-group-bar';
    bar.setAttribute('role', 'button');
    bar.setAttribute('aria-label', `分组 ${group.name}`);
    bar.setAttribute('aria-expanded', String(!group.collapsed));
    bar.tabIndex = 0;
    bar.draggable = true;
    bar.innerHTML = '<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.1 5.9 8 10.8l4.9-4.9Z"/></svg>';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = group.name;
    bar.append(name);
    const list = document.createElement('div');
    list.className = 'workspace-group-rows';
    list.hidden = group.collapsed;
    list.append(...members.flatMap((row, index) => [groupLine(index), workspaceRow(row)]), groupLine(members.length));
    block.append(bar, list);
    // Folding is the bar's own business: it is written down here and the list it folds is redrawn in place, where the
    // focus is.
    const fold = () => {
      group.collapsed = !group.collapsed;
      if (pinned === undefined) void call('save-groups', groups).catch(console.error);
      list.hidden = group.collapsed;
      bar.setAttribute('aria-expanded', String(!group.collapsed));
    };
    onActivate(bar, fold);
    dragEntry(bar, { kind: 'group', id: group.id });
    return block;
  };

  const showRows = (rows = servedRows(), shape = shapeOf(rows)) => {
    drawnShape = shape;
    drawnIds = rows.map((row) => row.id);
    const present = new Set(drawnIds);
    // What was said about a workspace no provider serves any more goes before the rows are drawn: an id used again starts
    // out unsaid.
    for (const id of gitStates.keys()) if (!present.has(id)) gitStates.delete(id);
    for (const id of acknowledged) if (!present.has(id)) acknowledged.delete(id);
    const focused = workspaceList.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    const focusedRow = focused?.closest<HTMLElement>('.workspace')?.dataset.workspace;
    const focusedGroup = focusedRow === undefined ? focused?.closest<HTMLElement>('.workspace-group')?.dataset.group : undefined;
    const source = pinned === undefined
      ? rowsByProvider
      : new Map([...rowsByProvider].map(([id, list]) => [id, list.filter((row) => row.id === pinned)]));
    const order = workspaceOrder(source, groups);
    const listLine = (index: number, within?: WorkspaceGroupEntry) => {
      const line = document.createElement('div');
      line.className = within ? 'workspace-line inside' : 'workspace-line';
      line.setAttribute('role', 'presentation');
      line.ondragover = (event) => {
        if (!dragging || !order.planDrop(dragging, index, within)) return;
        event.preventDefault();
        line.dataset.drop = 'line';
      };
      onDragLeave(line);
      line.ondrop = (event) => {
        const dragged = dragging;
        if (!dragged) return;
        const apply = order.planDrop(dragged, index, within);
        if (!apply) return;
        const change = apply();
        event.preventDefault();
        dragging = undefined;
        clearDrop(workspaceList);
        groups = change.groups;
        if (dragged.kind === 'workspace') fileRow(dragged.id, within?.group.id);
        else saveGroupsAndDraw();
        if (change.move) moveRow(change.move.id, change.move.before);
      };
      return line;
    };
    const children = order.entries.flatMap((entry, index) =>
      [listLine(index), entry.kind === 'group' ? groupBlock(entry, at => listLine(at, entry)) : workspaceRow(entry.row)]);
    workspaceList.replaceChildren(...children, listLine(order.entries.length));
    if (focusedRow !== undefined) workspaceList.querySelector<HTMLElement>(`.workspace[data-workspace="${CSS.escape(focusedRow)}"]`)?.focus({ preventScroll: true });
    else if (focusedGroup !== undefined) workspaceList.querySelector<HTMLElement>(`.workspace-group[data-group="${CSS.escape(focusedGroup)}"] .workspace-group-bar`)?.focus({ preventScroll: true });
    syncTitlebar(rows);
    turnIfWorking();
  };

  const applyDetached = (ids: string[]) => {
    const next = new Set(ids.filter((id): id is string => typeof id === 'string'));
    const changed = next.size !== detached.size || [...next].some((id) => !detached.has(id));
    detached = next;
    for (const row of allRows()) {
      const element = rowOf(row.id);
      if (element) markDetached(element, row.id);
    }
    if (changed && pinned === undefined) void refreshRows().catch(console.error);
  };

  disposers.push(window.wangcai.subscribe('workspaces', () => void refreshRows().catch(console.error)));
  // A workspace created right after another joins that row's group, so it stays beside it in the list. An ungrouped
  // row pushes the groups below it down, keeping them between the same rows.
  disposers.push(window.wangcai.subscribe('core:workspace-after', (value) => {
    const { id, after } = value as { id?: unknown; after?: unknown };
    if (pinned !== undefined || typeof id !== 'string' || typeof after !== 'string') return;
    const group = groups.find((item) => item.workspaces.includes(after));
    if (group) {
      if (group.workspaces.includes(id)) return;
      const at = group.workspaces.indexOf(after);
      group.workspaces.splice(at + 1, 0, id);
      group.collapsed = false;
      saveGroupsAndDraw();
      return;
    }
    const grouped = new Set(groups.flatMap((item) => item.workspaces));
    const topRows = [...rowsByProvider.values()].flat().filter((row) => !grouped.has(row.id));
    const index = topRows.findIndex((row) => row.id === after) + 1;
    if (index === 0) return;
    for (const item of groups) {
      if (item.after !== undefined && item.after >= index) item.after += 1;
    }
    saveGroupsAndDraw();
  }));
  disposers.push(window.wangcai.subscribe('core:detached', (value) => {
    if (Array.isArray(value)) applyDetached(value as string[]);
  }));
  // A command opens a workspace, or a plugin switches one, without the list being clicked.
  disposers.push(window.wangcai.subscribe('workspace:active', (value) => {
    const id = (value as WorkspaceActive | null)?.workspaceId;
    if (typeof id === 'string' && (closedWorkspaces.has(id) || isDetached(id))) return;
    reported = id;
    if (!reported || reported === active) return;
    const workspace = workspaceOf(reported);
    if (workspace && selectable(workspace.row)) bringForward(workspace);
  }));
  disposers.push(window.wangcai.subscribe('workspace-status', (value) => {
    const { id, status } = value as { id: string; status: WorkspaceStatus };
    const row = workspaceOf(id)?.row;
    if (!row) return;
    statusUpdates.set(id, { status, revision: ++statusRevision });
    if ((row.status ?? 'idle') === status) return;
    row.status = status;
    patchState(row);
  }));
  disposers.push(window.wangcai.subscribe('workspace-git', (value) => {
    const { id, git } = value as { id: string; git: WorkspaceGit | null };
    if (!workspaceOf(id)) return;
    gitStates.set(id, git);
    const element = rowOf(id);
    if (element) paintGit(element, git);
    if (id === pinned) syncTitlebar();
  }));
  void refreshRows().catch(console.error);

  const pageInFront = () => {
    const provider = workspaceOf(active)?.provider;
    return provider ? pageOf(provider) : undefined;
  };
  /** Brings the workspace this provider serves in front, with the keys in the page it draws there when it draws one; false
   * when it serves none. */
  const reveal = (provider: string) => {
    if (workspaceOf(active)?.provider === provider) {
      tabs.takeKeys(pageOf(provider));
      return true;
    }
    const row = rowsByProvider.get(provider)?.find((item) => selectable(item) && (pinned === undefined || item.id === pinned));
    if (!row) return false;
    selectWorkspace(row.id);
    return true;
  };

  /** Puts the keys in the list, on the workspace in front or on the first row drawn; the list itself when it is empty. */
  const takeKeys = () => {
    const rows = visibleLines('.workspace');
    const row = rows.find((element) => element.dataset.workspace === active) ?? rows[0];
    (row ?? workspaceList).focus();
  };
  const syncPages = () => showWorkspacePage(workspaceOf(active)?.provider);

  return { element, reveal, pageInFront, takeKeys, ready, syncPages };
}
