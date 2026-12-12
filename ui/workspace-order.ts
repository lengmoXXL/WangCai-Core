import type { WorkspaceRow } from '@lengmoxxl/sdk';
import type { WorkspaceGroup } from '@lengmoxxl/sdk/bridge';

export type WorkspaceGroupEntry = {
  kind: 'group';
  group: WorkspaceGroup;
  members: WorkspaceRow[];
};

type WorkspaceEntry = { kind: 'workspace'; row: WorkspaceRow } | WorkspaceGroupEntry;
export type WorkspaceTarget = { kind: WorkspaceEntry['kind']; id: string };

type ListDrop = { groups: WorkspaceGroup[]; move?: { id: string; before?: string } };

export function workspaceOrder(rowsByProvider: ReadonlyMap<string, WorkspaceRow[]>, groups: WorkspaceGroup[]) {
  const groupEntries = groups.map<WorkspaceGroupEntry>((group) => ({ kind: 'group', group, members: [] }));
  const membership = new Map<string, WorkspaceGroupEntry>();
  for (const entry of groupEntries) {
    for (const id of entry.group.workspaces) {
      if (!membership.has(id)) membership.set(id, entry);
    }
  }

  const positions = new Map<string, { rank: number; next?: string }>();
  const topRows: WorkspaceRow[] = [];
  for (const [rank, rows] of [...rowsByProvider.values()].entries()) {
    for (const [index, row] of rows.entries()) {
      positions.set(row.id, { rank, next: rows[index + 1]?.id });
      const group = membership.get(row.id);
      if (group) group.members.push(row);
      else topRows.push(row);
    }
  }

  const groupsBySlot = new Map<number, WorkspaceGroupEntry[]>();
  for (const entry of groupEntries) {
    const slot = Math.min(entry.group.after ?? topRows.length, topRows.length);
    const atSlot = groupsBySlot.get(slot);
    if (atSlot) atSlot.push(entry);
    else groupsBySlot.set(slot, [entry]);
  }
  const entries: WorkspaceEntry[] = [];
  for (const [slot, row] of topRows.entries()) entries.push(...(groupsBySlot.get(slot) ?? []), { kind: 'workspace', row });
  entries.push(...(groupsBySlot.get(topRows.length) ?? []));

  function moveGroup(from: number, index: number): ListDrop {
    const after = entries.slice(0, index).filter((entry) => entry.kind === 'workspace').length;
    const updated = [...groups];
    const group = { ...groups[from], after };
    const below = entries[index];
    if (below?.kind === 'group' && below.group === groups[from]) {
      updated[from] = group;
    } else {
      updated.splice(from, 1);
      updated.splice(below?.kind === 'group' ? updated.indexOf(below.group) : updated.length, 0, group);
    }
    return { groups: updated };
  }

  function insertRow(id: string, index: number, before?: string): ListDrop {
    const updated = new Map<WorkspaceGroup, WorkspaceGroup>();
    // Count top-level rows with the moved row at the drop line, then record each group's new count.
    let after = 0;
    for (const [at, entry] of entries.entries()) {
      if (at === index) after += 1;
      if (entry.kind === 'group') updated.set(entry.group, { ...entry.group, after });
      else if (entry.row.id !== id) after += 1;
    }
    const undisplayed = groups.filter((group) => !updated.has(group));
    return { groups: [...updated.values(), ...undisplayed], move: { id, before } };
  }

  // Dragover needs only a valid target. Rebuild the group order when the user drops.
  const planDrop = (source: WorkspaceTarget, index: number, within?: WorkspaceGroupEntry): (() => ListDrop) | undefined => {
    if (source.kind === 'group') {
      if (within) return;
      const from = groups.findIndex((group) => group.id === source.id);
      if (from < 0) return;
      return () => moveGroup(from, index);
    }

    const rank = positions.get(source.id)?.rank;
    if (rank === undefined) return;
    const adjacentRow = (start: number, step: -1 | 1) => {
      for (let at = start; entries[at]; at += step) {
        const entry = entries[at];
        if (entry.kind === 'workspace' && entry.row.id !== source.id) return entry.row.id;
      }
    };
    const above = within ? within.members[index - 1]?.id : adjacentRow(index - 1, -1);
    const below = within ? within.members[index]?.id : adjacentRow(index, 1);
    const previous = above === undefined ? undefined : positions.get(above);
    const next = below === undefined ? undefined : positions.get(below);
    // Rows are displayed in provider order, both inside groups and outside them.
    if ((previous && rank < previous.rank) || (next && rank > next.rank)) return;
    const before = rank === next?.rank ? below : undefined;
    if (!within) return () => insertRow(source.id, index, before);
    // If this is the only member from its provider, filing it already puts it between the other providers.
    if (within.members.length && rank !== previous?.rank && rank !== next?.rank) return () => ({ groups });
    // At the end of this provider's part of the group, insert before the next row in its full list.
    return () => ({ groups, move: { id: source.id, before: before ?? previous?.next } });
  };

  return { entries, planDrop };
}
