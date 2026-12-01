import { CURRENT_GRAPH_VERSION, sourceLink } from '@nodarium/runtime';
import { expect, type Locator, type Page, test } from '@playwright/test';

test.use({ viewport: { width: 1600, height: 1000 } });

test.setTimeout(120_000);

// a stem two meters high, with noise
const graph = {
  version: 14,
  nodes: [
    { id: 1, type: 'max/plantarium/stem', props: { length: 2 }, position: [0, 0] },
    { id: 2, type: 'max/plantarium/noise', position: [150, 0] },
    { id: 3, type: 'max/plantarium/output', position: [300, 0] }
  ],
  edges: [[1, 0, 2, 'plant'], [2, 0, 3, 'input']]
};

const text = `nodarium ${CURRENT_GRAPH_VERSION}

let stems = stem(length: 120cm)
  |> gravity(strength: 0.2)
output(to_geometry(stems))
`;

async function open(page: Page, url = 'http://localhost:4173/?tutorial=0&panel=graph-source') {
  await page.addInitScript(() => {
    localStorage.setItem('app-settings', JSON.stringify({ debug: { advancedMode: true } }));
  });
  await page.goto(url);
  await page.waitForFunction(() => window.nodarium, null, { polling: 100 });
  await page.evaluate(async () => {
    await window.nodarium!.ready;
    await window.nodarium!.idle();
  });
}

function build(page: Page) {
  return page.evaluate(async () => {
    await window.nodarium!.idle();
    const graph = window.nodarium!.graph.get();
    return {
      height: window.nodarium!.lastResult()!.bounds!.max[1],
      nodes: graph.nodes.map((n) => [n.id, n.type, n.position]).sort()
    };
  });
}

/**
 * Moves the cursor of the panel to the start of `part` as a user does, with a click into its
 * line and the arrow keys: the narrow panel may hide the end of a line. `select` selects it.
 */
async function placeCursor(page: Page, part: string, select: boolean) {
  const line = page.locator('.cm-line', { hasText: part }).first();
  const start = (await line.textContent())!.indexOf(part);
  const box = (await line.boundingBox())!;
  // the padding of the line puts the cursor before its first character
  await page.mouse.click(box.x + 2, box.y + box.height / 2);
  for (let i = 0; i < start; i++) await page.keyboard.press('ArrowRight');
  if (select) {
    for (let i = 0; i < part.length; i++) await page.keyboard.press('Shift+ArrowRight');
  }
}

/** Clicks the head of a node once the camera that glides to it has stopped */
async function clickNode(page: Page, node: Locator) {
  let last = '';
  let still = 0;
  await expect.poll(async () => {
    const box = await node.boundingBox();
    const at = JSON.stringify(box);
    still = box && at === last ? still + 1 : 0;
    last = at;
    return still;
  }, { intervals: [100], timeout: 10_000 }).toBeGreaterThanOrEqual(3);
  const box = (await node.boundingBox())!;
  await page.mouse.click(box.x + 10, box.y + 5);
}

test('an edit of the text is applied as one undo step that keeps the nodes', async ({ page }) => {
  await open(page);
  await page.evaluate((g) => window.nodarium!.graph.load(g, { title: 'code panel' }), graph);
  const code = page.locator('.cm-content');
  await expect(code).toContainText('length: 200cm');
  const before = await build(page);

  await placeCursor(page, '200cm', true);
  await page.keyboard.insertText('100cm');

  await expect.poll(async () => (await build(page)).height, { timeout: 60_000 }).toBeLessThan(
    before.height * 0.7
  );
  // every node keeps its id and its position
  expect((await build(page)).nodes).toEqual(before.nodes);
  await expect(code).toContainText('length: 100cm');

  await page.evaluate(() => window.nodarium!.graph.undo());
  await expect.poll(async () => (await build(page)).height, { timeout: 60_000 }).toBeCloseTo(
    before.height,
    5
  );
  await expect(code).toContainText('length: 200cm');
  expect((await build(page)).nodes).toEqual(before.nodes);
});

test('a #source= link opens a text, the cursor and the editor select the same node', async ({ page }) => {
  const link = await sourceLink(text, 'http://localhost:4173/');
  await open(page, link.replace('/#', '/?tutorial=0&panel=graph-source#'));
  const loaded = await page.evaluate(() => window.nodarium!.graph.source());
  expect(loaded).toContain('let stems = stem(length: 120cm)');
  const ids = await page.evaluate(() =>
    Object.fromEntries(window.nodarium!.graph.get().nodes.map((n) => [n.type.split('/')[2], n.id]))
  );
  const node = (type: string) => page.locator(`.node[data-node-id="${ids[type]}"]`);
  // the link leaves the address bar
  expect(await page.evaluate(() => location.hash)).toBe('');

  // a node selected in the editor marks its call in the text
  await page.locator('.graph-wrapper').focus();
  await page.keyboard.press('.');
  await clickNode(page, node('gravity'));
  await expect(node('gravity')).toHaveClass(/active/);
  await expect(page.locator('.cm-node-span')).toHaveText('gravity(strength: 0.2)');

  // the cursor on a call or a binding selects its node
  await placeCursor(page, 'stem(', false);
  await expect(node('stem')).toHaveClass(/active/);
  await expect(page.locator('.cm-node-span')).toHaveText('stem(length: 120cm)');
  await placeCursor(page, 'stems))', false);
  await expect(node('gravity')).toHaveClass(/active/);

  const before = await build(page);
  await placeCursor(page, '120cm', true);
  await page.keyboard.insertText('60cm');
  await expect.poll(async () => (await build(page)).height, { timeout: 60_000 }).toBeLessThan(
    before.height * 0.7
  );
  expect((await build(page)).nodes).toEqual(before.nodes);
  expect(await page.evaluate(() => window.nodarium!.graph.source())).toContain('length: 60cm');
});
