import type { Machine, Profile, WorkspaceRow } from '@lengmoxxl/sdk';
import type { WindowPosition } from './host';

export type { WindowPosition } from './host';

/** What init.ts holds under `leader`, `timeout`, `keys` and `commands`.
 * The values are the user's own code, so nothing here is trusted beyond its shape. */
export interface KeymapInput { leader?: unknown; timeout?: unknown; keys?: unknown; commands?: unknown }

export interface WindowCreateOptions {
  /** The workspace the child window shows pinned; omitted for a second full window. */
  workspaceId?: string;
  title?: string;
  /** Where the child window opens; centered with the default size when omitted. */
  position?: WindowPosition;
}

export interface WindowMoveOptions {
  /** The child window to move; omitted uses the window that ran the binding. */
  windowId?: string;
  /** The workspace whose detached window to move. */
  workspaceId?: string;
}

/** What a binding's script reaches: publish, request, open, send and notify, the machine in front and the command run
 * on it, the two asks the window draws, the profile, the binding's own args, and the child-window controls. */
export interface KeyContext {
  args?: unknown;
  profile: Profile;
  /** Sends a window event to the calling window, or to a child window when `windowId` is given. */
  publish(event: string, data?: unknown, windowId?: string): Promise<unknown>;
  request(id: string, method: string, params?: unknown): Promise<unknown>;
  send(topic: string, data?: unknown): void;
  open(url: string): Promise<unknown>;
  /** The machine of the workspace in front, falling back to the machine last reported by `workspace:active`. */
  machine(): Machine | undefined;
  /** Runs one program on a machine and waits for it to end: `machine()`, a `{ host }` written here, or nothing for the
   * machine Core runs on. The directory it runs in is `/` unless the call names one. */
  exec(machine: Pick<Machine, 'host' | 'env'> | undefined, program: string, args: string[], options?: { cwd?: string; env?: Record<string, string> }): Promise<CommandResult>;
  /** Asks with a field in the window and waits for what was typed; nothing when the ask was dismissed. */
  input(options: { title: string; value?: string; placeholder?: string }): Promise<string | undefined>;
  /** Asks with a list in the window — typing filters it, the arrows move, Enter takes one — and waits for the item
   * taken; nothing when the ask was dismissed. */
  pick(options: { title: string; items: string[] }): Promise<string | undefined>;
  /** Says a message in the corner of the window, which goes away on its own or when it is clicked. */
  notify(message: string): void;
  /** Lists the workspaces every workspace provider serves. */
  workspaces(): Promise<WorkspaceRow[]>;
  /** Describes the sidebar tab in front of the calling window: its workspace and plugin when one is selected. */
  tabs(): Promise<{ workspaceId?: string; plugin?: string }>;
  /** Creates a child window and returns its id; `position` places it on the screen. */
  createWindow(options?: WindowCreateOptions): Promise<string>;
  /** Moves a child window to a screen position. */
  moveWindow(position: WindowPosition, options?: WindowMoveOptions): Promise<void>;
  /** Triggers the main pane collapse button of the calling window. */
  toggleMain(): void;
  /** Triggers the right sidebar button of the calling window. */
  toggleSidebar(): void;
  /** Closes the calling window. */
  closeWindow(): void;
}

/** What one command reports: how it ended, and what it wrote, decoded as UTF-8. */
export interface CommandResult { code: number; stdout: string; stderr: string }

/** Where a binding fires: `local` fires only while the focus sits inside a plugin's page, `global` fires wherever the
 * focus is. */
type KeyScope = 'local' | 'global';

/** One bound sequence as the window gets it: the id it is run by, the keys in Neovim notation, what to draw for it, and
 * where it is allowed to fire. */
export type KeyBinding = { id: string; keys: string; desc?: string | string[] } & ({ scope: 'global' } | {
  scope: 'local';
  /** The page it belongs to; with no plugin named it answers in any page, which is what init.ts writes. */
  plugin?: string;
});

/** What the window matches against: the leader, how long a prefix waits, and every bound sequence, with the layers in
 * the order they were written. */
export interface KeymapPayload { leader: string; timeout?: number; bindings: KeyBinding[] }

/** The keymap: what the window is given, how a binding is run by id, and where keys join and leave. */
export interface Keymap {
  payload(): KeymapPayload;
  run(id: string): Promise<void>;
  /** What one plugin brought with it, kept in a layer of its own. */
  add(owner: string, entries: unknown): void;
  /** Replaces the runtime keys one owner registered; omitting the entries removes them. */
  bind(owner: string, entries?: unknown): void;
  /** Forgets what every plugin brought, which is where loading them again starts. */
  clear(): void;
  /** Calls the listener whenever runtime keys change, so open windows can follow them. */
  subscribe(listener: () => void): () => void;
}

type Action = { event: string; data?: unknown } | { run(context: KeyContext): unknown; args?: unknown };
/** The parts one binding's fields give, whose `desc` is what a hint draws for it. */
type Written = { desc?: string | string[]; action: Action };
type Entry = { binding: KeyBinding; action: Action };

// A value written for a binding that is meant to be an object: anything else is read as no fields at all.
const fieldsOf = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

// A command is a name init.ts bound in `commands`: the plugin layer passes none, so a plugin's keys bring events and
// scripts of their own rather than name a command from the user's file.
function commandOf(name: string, commands: Record<string, unknown> | undefined) {
  const run = commands?.[name];
  return typeof run === 'function' ? run as (context: KeyContext) => unknown : undefined;
}

/**
 * The action one binding's fields name — an event, a command or a script — or nothing when they name none, including a
 * command that does not resolve; `layerOf` reports each such failure by name.
 */
function entryOf(fields: Record<string, unknown>, commands: Record<string, unknown> | undefined): Written | undefined {
  const run = typeof fields.run === 'function' ? fields.run as (context: KeyContext) => unknown
    : typeof fields.command === 'string' ? commandOf(fields.command, commands)
      : undefined;
  const action: Action | undefined = run ? { run, args: fields.args }
    : typeof fields.event === 'string' ? { event: fields.event, data: fields.data }
      : undefined;
  if (!action) return undefined;
  // An array is read whole or not at all: dropping one element would move every line to the wrong press.
  const desc = Array.isArray(fields.desc)
    ? (fields.desc.every((line) => typeof line === 'string') ? fields.desc as string[] : undefined)
    : typeof fields.desc === 'string' ? fields.desc : undefined;
  return { desc, action };
}

/**
 * One layer of the keymap as it was written. A binding it cannot read is reported under `owner`, which the caller
 * names: `core keymap …` or `<plugin> keymap …`.
 * `scope` is the scope a binding takes from its layer, and `global: true` can lift it to global; nothing lowers it
 * back to local.
 */
function layerOf(entries: unknown, commands: Record<string, unknown> | undefined, options: { owner?: string; scope: KeyScope }) {
  const layer = new Map<string, Entry>();
  const label = options.owner ? `${options.owner} keymap` : 'Keymap';
  for (const [sequence, value] of Object.entries(fieldsOf(entries))) {
    const fields = fieldsOf(value);
    const written = entryOf(fields, commands);
    if (!written) {
      const { command } = fields;
      const kinds = commands ? 'event, command or script' : 'event or script';
      if (typeof command !== 'string') console.error(`${label} ${sequence} names no ${kinds}`);
      else if (commands) console.error(`${label} ${sequence} names no command ${command}`);
      else console.error(`${label} ${sequence}: a plugin's keys name events and scripts, not commands`);
      continue;
    }
    const scope = fields.global === true ? 'global' : options.scope;
    const id = `${options.owner ?? 'init.ts'}/${sequence}`;
    const binding = { id, keys: sequence, desc: written.desc };
    layer.set(id, {
      binding: scope === 'local' ? { ...binding, scope, plugin: options.owner } : { ...binding, scope },
      action: written.action,
    });
  }
  return layer;
}

/**
 * The keymap in three layers — the keys Core binds itself, the ones plugins carry, and init.ts's — where a later
 * layer overrides the layers below it within the same scope, while a local binding wins over a global one.
 * Scripts and commands run here rather than in the window, in the process that holds the module they came from, so a
 * script can use anything that module can.
 */
export function keymapOf(input: KeymapInput | undefined, calls: Omit<KeyContext, 'args'>, defaults: unknown): Keymap {
  const { leader, timeout, keys, commands } = fieldsOf(input);
  const named = fieldsOf(commands);
  const built = layerOf(defaults, named, { owner: 'core', scope: 'global' });
  const own = layerOf(keys, named, { scope: 'local' });
  const runtime = new Map<string, Entry>();
  const runtimeOwners = new Map<string, Set<string>>();
  const borrowed = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  return {
    payload: () => ({
      leader: typeof leader === 'string' && leader ? leader : '<C-Space>',
      // Undefined when init.ts sets none, since the engine's own default is the only place the wait is decided.
      timeout: typeof timeout === 'number' && timeout > 0 ? timeout : undefined,
      bindings: [...built.values(), ...runtime.values(), ...borrowed.values(), ...own.values()].map(entry => entry.binding),
    }),
    async run(id) {
      const entry = built.get(id) ?? runtime.get(id) ?? borrowed.get(id) ?? own.get(id);
      if (!entry) return;
      const { action, binding } = entry;
      try {
        if ('event' in action) await calls.publish(action.event, action.data);
        else await action.run({ ...calls, args: action.args });
      } catch (error) {
        console.error(`Keymap ${binding.keys}:`, error);
      }
    },
    add(owner, entries) {
      for (const [id, entry] of layerOf(entries, undefined, { owner, scope: 'local' })) borrowed.set(id, entry);
    },
    bind(owner, entries) {
      const previous = runtimeOwners.get(owner);
      if (previous) for (const id of previous) runtime.delete(id);
      const layer = layerOf(entries, named, { owner, scope: 'global' });
      if (layer.size) {
        runtimeOwners.set(owner, new Set(layer.keys()));
        for (const [id, entry] of layer) runtime.set(id, entry);
      } else {
        runtimeOwners.delete(owner);
      }
      for (const listener of listeners) listener();
    },
    clear() {
      borrowed.clear();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
