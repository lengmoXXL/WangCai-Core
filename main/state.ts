import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TabRecord } from '@lengmoxxl/sdk/channel';
import type { WorkspaceGroup } from '@lengmoxxl/sdk/bridge';

export function stateOf(storage: string) {
  const directory = join(storage, 'data/core');
  mkdirSync(directory, { recursive: true });
  // Older versions kept these two files directly under the storage root.
  for (const name of ['groups.json', 'tabs.json']) {
    const legacy = join(storage, name);
    const current = join(directory, name);
    if (!existsSync(current) && existsSync(legacy)) renameSync(legacy, current);
  }

  function file<T>(name: string, initial: () => T) {
    const path = join(directory, name);
    return {
      read: (): T => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : initial(),
      write(value: T) {
        writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2));
        renameSync(`${path}.tmp`, path);
      },
    };
  }
  return {
    tabs: file<TabRecord[]>('tabs.json', () => []),
    selectedTabs: file<Record<string, string>>('selected-tabs.json', () => ({})),
    groups: file<WorkspaceGroup[]>('groups.json', () => []),
    theme: file('theme.json', () => ''),
  };
}
