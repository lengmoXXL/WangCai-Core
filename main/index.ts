import type { Profile } from '@lengmoxxl/sdk';
import { contractVersion, type Network, type PluginEntry } from '@lengmoxxl/sdk/bridge';
import { agentInstaller } from './agent';
import { fontOf, loadConfig, type CoreConfig } from './config';
import type { Core, CoreHost } from './host';
import { keymapOf, type KeyContext } from './keymap';
import { logsOf } from './log';
import { connectorOf } from './machines';
import { loadPlugins, type ActiveWorkspace } from './plugins';
import { registerProtocols } from './protocols';
import { syncSources } from './resources';
import { stateOf } from './state';
import { themesOf } from './theme';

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
  const logs = logsOf(storage, host.send);
  const state = stateOf(storage);
  syncSources(host.sources, storage, host.version);
  const agents = agentInstaller(storage, host.config.network, (state) => host.send('core:agent', state));
  const connect = connectorOf(agents);
  const themes = themesOf(host.config.theme);
  const profile: Profile = { theme: themes[state.theme.read()] ?? Object.values(themes)[0] };

  // The window, the protocol handlers and key bindings share a single load. An update must finish
  // disposing the previous plugins (including their keys) before any of them can activate again.
  const workspace: ActiveWorkspace = {};
  let loading: ReturnType<typeof loadPlugins> | undefined;
  let unloading = Promise.resolve();
  const loaded = () => loading ??= unloading.then(() => host.plugins()).then((plugins) => loadPlugins({
    storageDirectory: storage, connect, logs, profile, font, plugins, broadcast: host.send, keymap, workspace,
  }));
  const unload = () => {
    if (loading) {
      unloading = loading.then((plugins) => plugins.dispose());
      loading = undefined;
    }
    return unloading;
  };
  registerProtocols(host, async (id) => (await loaded()).directory(id), font);
  const publish = async (event: string, data?: unknown) => (await loaded()).publish(event, data);
  const request = async (id: string, method: string, params?: unknown) => (await loaded()).request(id, method, params);
  // An ask a binding makes is a dialog in the window: the call waits here for the answer the window sends back, and one
  // dismissed there comes back as nothing.
  const asking = new Map<number, (value: unknown) => void>();
  let asks = 0;
  const ask = (kind: 'input' | 'pick', options: object) => new Promise<string | undefined>((resolve) => {
    const id = ++asks;
    asking.set(id, (value) => resolve(typeof value === 'string' ? value : undefined));
    host.send('core:prompt', { id, kind, ...options });
  });
  // The window and every plugin already mounted take the new colours from this one broadcast; a plugin mounted later
  // reads them out of the profile, which is why it is the profile the switch writes rather than a copy.
  const switchTheme = async () => {
    const name = await ask('pick', { title: '主题', items: Object.keys(themes) });
    if (!name || !themes[name]) return;
    profile.theme = themes[name];
    state.theme.write(name);
    host.send('theme', profile.theme);
  };
  // The keys Core binds by itself. Ctrl+h and Ctrl+l are what walks the window's three panes — the list of workspaces,
  // the page of the workspace in front, and the right sidebar's tab in front.
  const defaultKeys = {
    '<leader>w': { event: 'core:close-tab', desc: '关标签页' },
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
  const keymap = keymapOf(host.config.keymap, {
    profile, publish, request, send: host.send, open: host.openExternal,
    machine: () => workspace.machine, exec, notify: (message) => logs.notify('core', 'info', message),
    input: (options) => ask('input', options), pick: (options) => ask('pick', options),
  }, defaultKeys);
  const methods: Record<string, (...args: any[]) => unknown> = {
    publish,
    plugins: async () => (await loaded()).plugins,
    request,
    log: logs.write,
    notify: logs.notify,
    config: () => font ? { ...profile, font } : profile,
    keymap: keymap.payload,
    key: keymap.run,
    'prompt-answer': (id: number, value: unknown) => { asking.get(id)?.(value); asking.delete(id); },
    statuses: host.statuses,
    fullscreen: host.fullscreen,
    'agent-retry': async () => {
      await agents.local();
      host.reload();
    },
    install: async (ids: string[]) => {
      if (!(await host.install(ids))) return;
      await unload();
      host.reload();
    },
    tabs: state.tabs.read,
    'save-tabs': state.tabs.write,
    groups: state.groups.read,
    'save-groups': state.groups.write,
    open: host.openExternal,
  };
  return {
    contract: contractVersion,
    dispatch: (method: string, ...args: unknown[]) => {
      const answer = methods[method];
      if (!answer) throw new Error(`Unknown method: ${method}`);
      return answer(...args);
    },
    dispose: unload,
  };
}
