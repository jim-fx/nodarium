import type { GraphManager } from '@nodarium/graph-interface';
import type { GroupDefinition } from '@nodarium/types';
import { describe, expect, it } from 'vitest';
import UnusedGroupsPanel from './UnusedGroupsPanel.svelte';

const call = (groupId: number) => ({ type: '__internal/group/instance', props: { groupId } });
const group = (id: number, name: string, nodes: object[]) =>
  ({ id, name, nodes }) as unknown as GroupDefinition;

// The panel only exists in a browser, `vitest --browser=false` has no document for it
describe.skipIf(import.meta.env.SSR)('UnusedGroupsPanel', () => {
  it('lists a group once below one that calls it several times', async () => {
    const { render } = await import('vitest-browser-svelte');
    const unused = [group(1, 'Disc', []), group(2, 'Discs', [call(1), call(1), call(1)])];
    const manager = { getUnusedGroups: () => unused } as unknown as GraphManager;

    const { container } = await render(UnusedGroupsPanel, { manager });

    expect([...container.querySelectorAll('.group-name')].map((e) => e.textContent)).toEqual([
      'Discs',
      'Disc'
    ]);
  });
});
