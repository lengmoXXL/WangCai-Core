import { openMachine, type MachineConnection } from '@lengmoxxl/sdk';
import type { MainContext } from '@lengmoxxl/sdk/channel';
import type { Agents } from './agent';
import { withEnvironment } from './environment';

// The empty host denotes the local agent. Environments belong to commands, so different profiles can share a node.
export function connectorOf(agents: Agents): MainContext['connect'] {
  const connected = new Map<string, MachineConnection>();
  const opening = new Map<string, { ready: Promise<MachineConnection>; controller: AbortController; waiting: number }>();

  async function open(host: string, signal: AbortSignal) {
    const node = await openMachine(host
      ? { type: 'ssh', host, agent: agents.ssh, signal }
      : { type: 'local', binary: await agents.local(), signal });
    // The last caller can leave between SDK readiness and this continuation.
    if (signal.aborted) {
      node.disconnect();
      throw signal.reason;
    }
    connected.set(host, node);
    node.onState(({ status }) => {
      if (status === 'disconnected' && connected.get(host) === node) connected.delete(host);
    });
    return node;
  }

  return async ({ host = '', env }, signal) => {
    signal?.throwIfAborted();
    const retain = (node: MachineConnection) => {
      node.retain();
      return env ? withEnvironment(node, env) : node;
    };
    const held = connected.get(host);
    if (held) return retain(held);

    let pending = opening.get(host);
    if (!pending) {
      const controller = new AbortController();
      pending = { controller, ready: open(host, controller.signal), waiting: 0 };
      opening.set(host, pending);
    }
    pending.waiting++;
    let cancel: (() => void) | undefined;
    try {
      let ready = pending.ready;
      if (signal) {
        const cancelled = new Promise<never>((_, reject) => {
          cancel = () => reject(new Error('Connection cancelled'));
          signal.addEventListener('abort', cancel, { once: true });
        });
        ready = Promise.race([ready, cancelled]);
      }
      const node = await ready;
      signal?.throwIfAborted();
      return retain(node);
    } finally {
      if (cancel) signal?.removeEventListener('abort', cancel);
      // The pool owns the opening reference until each caller has taken its own or cancelled.
      if (--pending.waiting === 0) {
        opening.delete(host);
        const node = connected.get(host);
        if (node) node.disconnect();
        else pending.controller.abort();
      }
    }
  };
}
