/**
 * The page itself: `index.html` and `styles.css`, against what the workspace
 * inside it draws.
 *
 * The workspace has its own Related groups / Sub-issues switch and its own log
 * for a save that failed, so the page carries neither. The page's one layout
 * claim is that each guide label sits over the zone it names, which holds only
 * while the page's tracks are the editor's: they are read from the editor's own
 * stylesheet here, so a zone that moves there fails here.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { workspaceStylesheet } from '@issuegraph/editor';
import { createStore } from '@issuegraph/store';
import { JSDOM } from 'jsdom';

import { createDeriver } from './order.ts';
import type { Scenario } from './seed.ts';
import { createDemoSource } from './source.ts';
import { type Live, mountSandbox } from './workspace.ts';

const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const page = read('../index.html');
const stylesheet = read('../styles.css');

function boot(scenario: Scenario, onChange: () => void): Live {
  const source = createDemoSource(scenario.document(), { onArmedChange: onChange });
  return { store: createStore({ source, derive: createDeriver(scenario.holds, scenario.ranking) }), source };
}

describe('the page leaves to the workspace what the workspace draws', () => {
  it('has no control of its own for the middle zone', () => {
    const { document } = new JSDOM(page).window;
    assert.equal(document.querySelector('[data-chrome="canvas"]'), null);
    assert.deepEqual(
      [...document.querySelectorAll('.control-label')].map((label) => label.textContent),
      ['Backlog', 'Simulate loading', 'Simulate next save'],
    );
  });

  it('has no panel of its own for saves', () => {
    const { document } = new JSDOM(page).window;
    assert.equal(document.getElementById('writes'), null);
    assert.equal(document.querySelector('[aria-label="Saves in progress"]'), null);
  });

  it('sums up the backlog and the load, and not what the middle zone shows', async () => {
    const win = new JSDOM(page).window;
    const previous = { document: globalThis.document, window: globalThis.window, Element: globalThis.Element };
    Object.assign(globalThis, { document: win.document, window: win, Element: win.Element });
    let teardown: (() => void) | undefined;
    try {
      const byId = <T extends HTMLElement>(id: string, kind: new () => T): T => {
        const found = win.document.getElementById(id);
        if (!(found instanceof kind)) throw new Error(`missing #${id}`);
        return found;
      };
      const handle = mountSandbox(
        {
          root: byId('sandbox', win.HTMLElement),
          workspace: byId('workspace', win.HTMLElement),
          writes: win.document.getElementById('writes') ?? win.document.createElement('div'),
          versions: byId('versions', win.HTMLElement),
          outcome: byId('next-outcome', win.HTMLSelectElement),
        },
        boot,
      );
      teardown = () => handle.destroy();
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
      const summary = (): string | null | undefined => win.document.querySelector('[data-chrome="summary"]')?.textContent;
      await settle();
      await settle();
      assert.equal(summary(), 'Sample backlog · load: fine');

      const subIssues = win.document.querySelector('#workspace .ig-canvas-switch [data-ig-value="sub-issues"]');
      assert.ok(subIssues !== null, 'the workspace drew no Sub-issues switch');
      subIssues.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
      await settle();
      await settle();
      assert.equal(handle.state().canvas, 'tree', 'the press did not reach the workspace');
      assert.equal(summary(), 'Sample backlog · load: fine');
    } finally {
      teardown?.();
      Object.assign(globalThis, previous);
      win.close();
    }
  });
});

describe('each guide label sits over the zone it names', () => {
  /** The frame's edge at each side, which the stage holds and the workspace inside it does not. */
  const FRAME_EDGES = 2;

  const token = (name: string): string | undefined =>
    new RegExp(`^\\s*${name}:\\s*([^;]+);`, 'm').exec(stylesheet)?.[1];

  it("takes the editor's three tracks, from the width at which the editor shows all three", () => {
    const zones =
      /@container ig-workspace \(width >= (\d+)px\) \{\s*\.ig-workspace \{\s*grid-template-columns:\s*(\S+)\s+1fr\s+([^\s;]+);/.exec(
        workspaceStylesheet,
      );
    assert.ok(zones !== null, "the editor's three-zone rule was not found");
    const [, from, order, inspector] = zones;

    const guide =
      /@container stage \(width >= (\d+)px\) \{\s*\.guide \{\s*display: grid;\s*grid-template-columns: var\((--[\w-]+)\) 1fr var\((--[\w-]+)\);/.exec(
        stylesheet,
      );
    assert.ok(guide !== null, "the guide does not take two lengths and the rest");
    const [, stage, left, right] = guide;

    assert.deepEqual(
      { from: Number(stage), order: token(left ?? ''), inspector: token(right ?? '') },
      { from: Number(from) + FRAME_EDGES, order, inspector },
    );
    assert.equal(token('--border-w'), '1px', 'the frame edge changed, so FRAME_EDGES has to follow');
  });
});
