import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { compileFunction } from 'node:vm';
import { workspaceAlias, type Machine, type Profile, type WorkspaceActive } from '@lengmoxxl/sdk';
import type { Dispose, MainContext } from '@lengmoxxl/sdk/channel';
import { pluginsUrl, type PluginEntry, type PluginInfo } from '@lengmoxxl/sdk/bridge';
import type { Keymap } from './keymap';
import type { logsOf } from './log';
import { uiTopic } from './topics';
import type { FontConfig } from './wangcai.api';

// The file a plugin's pages load their stylesheet from, which the handler that serves it scopes to those pages.
export const pluginStylesheet = 'ui.css';

// An 'array' leaf takes whatever list init.ts holds and leaves its entries to the plugin to check.
function resolveConfig(schema: unknown, values: unknown, defaults?: unknown): Record<string, unknown> {
  const settings: Record<string, unknown> = {};
  if (typeof schema !== 'object' || schema === null) return settings;
  const given = (typeof values === 'object' && values !== null ? values : {}) as Record<string, unknown>;
  const fallback = (typeof defaults === 'object' && defaults !== null ? defaults : {}) as Record<string, unknown>;
  for (const [key, entry] of Object.entries(schema as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const declared = entry as { type?: unknown; default?: unknown };
    const inherited = Object.hasOwn(fallback, key) ? fallback[key] : undefined;
    if (typeof declared.type === 'string') {
      const matches = (value: unknown) => declared.type === 'array' ? Array.isArray(value)
        : declared.type === 'object' ? typeof value === 'object' && value !== null && !Array.isArray(value)
        : typeof value === declared.type;
      let value = given[key];
      if (!matches(value)) value = inherited !== undefined && matches(inherited) ? inherited : declared.default;
      if (value !== undefined) settings[key] = value;
      continue;
    }
    const nested = resolveConfig(entry, given[key], inherited);
    if (Object.keys(nested).length) settings[key] = nested;
  }
  return settings;
}

export interface ActiveWorkspace {
  machine?: Machine;
  provider?: string;
}

interface Channel {
  directory: string;
  methods: Map<string, (params: any) => unknown>;
  subscriptions: Map<string, Set<(data: any) => void | Promise<void>>>;
  windowSubscriptions: Map<string, Set<(data: any) => void | Promise<void>>>;
  dispose?: Dispose;
}

type BroadcastChannel = 'global' | 'window' | 'ui';
type PublishChannel = 'global' | 'window';

export async function loadPlugins(options: {
  storageDirectory: string; connect: MainContext['connect']; logs: ReturnType<typeof logsOf>;
  profile: Profile; font?: FontConfig;
  plugins: PluginEntry[]; broadcast: (event: string, data: unknown, source?: string, channel?: BroadcastChannel) => boolean;
  keymap: Pick<Keymap, 'add' | 'clear'>;
  workspace: ActiveWorkspace;
}) {
  const { storageDirectory, connect, logs, profile, font, plugins: installed, broadcast, keymap, workspace } = options;
  const infos: PluginInfo[] = [];
  const channels = new Map<string, Channel>();

  // Key bindings and requests to @workspace must follow the same selection.
  function selectWorkspace(active?: WorkspaceActive | null, source?: string) {
    if (!active && source !== undefined && workspace.provider !== source) return;
    workspace.provider = active ? source : undefined;
    workspace.machine = active?.machine;
  }

  async function remove(id: string, channel: Channel) {
    try { await channel.dispose?.(); } catch (error) { console.error('Plugin cleanup:', error); }
    channels.delete(id);
    if (workspace.provider === id) selectWorkspace();
  }

  async function requestPlugin(id: string, method: string, params?: unknown) {
    if (id === workspaceAlias) {
      if (!workspace.provider) throw new Error('No active workspace');
      id = workspace.provider;
    }
    const handler = channels.get(id)?.methods.get(method);
    if (!handler) throw new Error(`Unknown plugin method: ${id}/${method}`);
    return handler(params);
  }

  async function publish(event: string, data: unknown, source?: string, channel: PublishChannel = 'global') {
    const accepted = broadcast(event, data, source, channel);
    if (!accepted) return;
    if (channel === 'global' && event === 'workspace:active') selectWorkspace(data as WorkspaceActive | null, source);
    await Promise.all([...channels.values()].flatMap((state) => [...(channel === 'window' ? state.windowSubscriptions : state.subscriptions).get(event) ?? []].map(async (callback) => {
      try { await callback(data); } catch (error) { console.error(`Plugin event ${event}:`, error); }
    })));
  }

  // Activation can publish events. Keep their order independent of init.ts.
  for (const entry of [...installed].sort((a, b) => a.id.localeCompare(b.id))) {
    const { id, directory } = entry;
    const info: PluginInfo = { id, config: {} };
    infos.push(info);
    const channel: Channel = { directory, methods: new Map(), subscriptions: new Map(), windowSubscriptions: new Map() };
    const { methods, subscriptions, windowSubscriptions } = channel;
    channels.set(id, channel);
    try {
      const filename = join(directory, 'main.cjs');
      if (!existsSync(filename)) throw new Error('Plugin is not installed');
      if (existsSync(join(directory, 'ui.js'))) {
        info.ui = `${pluginsUrl}${encodeURIComponent(id)}/ui.js`;
        if (existsSync(join(directory, pluginStylesheet))) info.css = `${pluginsUrl}${encodeURIComponent(id)}/${pluginStylesheet}`;
      }
      const module = { exports: {} as { activate(context: MainContext): void | Dispose | Promise<void | Dispose>; config?: unknown; keys?: unknown } };
      compileFunction(readFileSync(filename, 'utf8'), ['require', 'module', 'exports', '__filename', '__dirname'], { filename })
        .call(module.exports, createRequire(filename), module, module.exports, filename, dirname(filename));
      const settings = resolveConfig(module.exports.config, entry.config, font && { font: { ...font } });
      info.config = settings;
      info.workspaces = entry.workspaces;
      const dataDirectory = join(storageDirectory, 'data', id);
      mkdirSync(dataDirectory, { recursive: true });
      const context: MainContext = {
        connect,
        request: requestPlugin as MainContext['request'],
        global: {
          publish: async (topic, data) => { if (channels.has(id)) await publish(topic, data, id, 'global'); },
          subscribe(topic, callback) {
            let callbacks = subscriptions.get(topic);
            if (!callbacks) subscriptions.set(topic, callbacks = new Set());
            callbacks.add(callback);
            return () => { callbacks.delete(callback); };
          },
        },
        window: {
          publish: async (topic, data) => { if (channels.has(id)) await publish(topic, data, id, 'window'); },
          subscribe(topic, callback) {
            let callbacks = windowSubscriptions.get(topic);
            if (!callbacks) windowSubscriptions.set(topic, callbacks = new Set());
            callbacks.add(callback);
            return () => { callbacks.delete(callback); };
          },
        },
        ui: {
          publish: (topic, data) => { if (channels.has(id)) broadcast(uiTopic(id, topic), data, undefined, 'ui'); },
          handle(topic, handler) {
            if (topic.includes(':')) throw new Error(`Plugin method names cannot contain ":": ${topic}`);
            if (methods.has(topic)) throw new Error(`Duplicate plugin method: ${topic}`);
            methods.set(topic, handler);
            return () => { methods.delete(topic); };
          },
        },
        log: logs.log(id),
        notify: logs.notifyFor(id),
        host: { dataDirectory, config: { ...profile, ...settings } },
      };
      channel.dispose = await module.exports.activate(context) ?? undefined;
      // Read after `activate`, so keys it assigns there are seen.
      keymap.add(id, module.exports.keys);
    } catch (error) {
      info.error = error instanceof Error ? error.message : String(error);
      info.ui = undefined;
      info.css = undefined;
      await remove(id, channel);
      logs.notify(id, 'error', info.error);
    }
  }
  return {
    plugins: infos, publish,
    directory: (id: string) => channels.get(id)?.directory,
    request: requestPlugin,
    async dispose() {
      for (const [id, channel] of [...channels].reverse()) await remove(id, channel);
      selectWorkspace();
      keymap.clear();
    },
  };
}
