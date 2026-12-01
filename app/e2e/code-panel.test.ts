import { expect, type Page, test } from '@playwright/test';

test.use({ viewport: { width: 1600, height: 1000 } });

// building the fern twice in software WebGL takes a while on CI
test.setTimeout(120_000);

const LENGTH = 'random(76.4cm, 105.05cm)';

async function open(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('app-settings', JSON.stringify({ debug: { advancedMode: true } }));
  });
  await page.goto('http://localhost:4173/?template=fern&tutorial=0&panel=graph-source');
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

test('an edit of the text is applied as one undo step that keeps the nodes', async ({ page }) => {
  await open(page);
  const code = page.locator('.cm-content');
  await expect(code).toContainText(LENGTH);
  const before = await build(page);

  // select the length in the text and type over it
  await page.evaluate((length) => {
    const line = [...document.querySelectorAll('.cm-line')].find((l) =>
      l.textContent?.includes(length)
    )!;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const start = line.textContent!.indexOf(length);
    const end = start + length.length;
    const range = document.createRange();
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const size = node.textContent!.length;
      if (offset <= start && start <= offset + size) range.setStart(node, start - offset);
      if (offset <= end && end <= offset + size) range.setEnd(node, end - offset);
      offset += size;
    }
    (document.querySelector('.cm-content') as HTMLElement).focus();
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }, LENGTH);
  await page.waitForTimeout(100);
  await page.keyboard.insertText('random(38.2cm, 52.5cm)');

  await expect.poll(async () => (await build(page)).height, { timeout: 60_000 }).toBeLessThan(
    before.height * 0.8
  );
  const after = await build(page);
  // every node keeps its id and position, but the alphas a curve reads anyway, which the text
  // leaves out; a `time` and a `path_info` read twice are written twice and become two nodes
  const kept = before.nodes.filter(([, type]) => type !== 'max/core/alpha');
  expect(after.nodes).toEqual(expect.arrayContaining(kept));
  expect(after.nodes.length).toBe(kept.length + 2);
  await expect(code).toContainText('random(38.2cm, 52.5cm)');

  await page.evaluate(() => window.nodarium!.graph.undo());
  await expect.poll(async () => (await build(page)).height, { timeout: 60_000 }).toBeCloseTo(
    before.height,
    5
  );
  await expect(code).toContainText(LENGTH);
  expect((await build(page)).nodes).toEqual(before.nodes);
});
