import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { edgeIdentity } from '@issuegraph/core';

import type { ViewerDocument } from '../document.ts';
import { renderMarkup } from '../element.ts';
import type { LegendSwitch } from '../parts.ts';
import { renderViewer } from '../render.ts';
import { fixtureDocument } from '../testing/fixtures.ts';
import { defaultTheme } from '../theme.ts';

/**
 * Where the graph draws its columns, its cards and its key, read off the
 * markup a page gets and nothing else (issuegraph #373).
 */

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type RenderOptions = Parameters<typeof renderViewer>[1];

const graph = (input: ViewerDocument, options: RenderOptions = {}): string =>
  renderViewer(input, { projection: 'graph', ...options }).markup;

/** Every card's box, by key, from the coordinates its row carries. */
function cardsOf(markup: string): ReadonlyMap<string, Box> {
  const rows = markup.matchAll(
    /<li class="ig-rail-row" data-ig-key="([^"]+)"[^>]*--ig-row-x:([\d.]+)px;--ig-row-y:([\d.]+)px;--ig-row-w:([\d.]+)px;--ig-row-h:([\d.]+)px/g,
  );
  return new Map(
    [...rows].map((row) => [
      row[1] ?? '',
      { x: Number(row[2]), y: Number(row[3]), width: Number(row[4]), height: Number(row[5]) },
    ]),
  );
}

function card(markup: string, key: string): Box {
  return cardsOf(markup).get(key) ?? assert.fail(`${key} has no card`);
}

const stageWidth = (markup: string): number => Number(/--ig-stage-w:(\d+)px/.exec(markup)?.[1] ?? Number.NaN);

/** The first and the last point of one relationship's line. */
function lineOf(markup: string, identity: string): { readonly start: { x: number; y: number }; readonly end: { x: number; y: number } } {
  const tag = [...markup.matchAll(/<path class="ig-edge"[^>]*>/g)].map(([found]) => found).find((found) => found.includes(`data-ig-group="${identity}"`));
  assert.ok(tag !== undefined, `no line for ${identity}`);
  const numbers = (/ d="([^"]*)"/.exec(tag)?.[1] ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const [x1 = Number.NaN, y1 = Number.NaN] = numbers;
  const [x2 = Number.NaN, y2 = Number.NaN] = numbers.slice(-2);
  return { start: { x: x1, y: y1 }, end: { x: x2, y: y2 } };
}

/** The words of the key, in its order, or null when there is no key. */
function keyOf(markup: string): readonly string[] | null {
  const key = /<(fieldset|div) class="ig-legend"[^>]*>([\s\S]*?)<\/\1>/.exec(markup)?.[2];
  return key === undefined ? null : [...key.matchAll(/<span>([^<]+)<\/span>/g)].map((match) => match[1] ?? '');
}

const READINESS = ['Ready now', 'Ready after its blockers', 'Held', 'Being worked'];

const issue = (key: string, title = `Issue ${key}`) => ({ key, title, open: true, priority: 2 as const });
const slot = (rank: number, key: string) => ({ rank, lead: key, members: [key], ready: true, holds: [] });

/** Two issues in the order, the first of them blocking the second, and nothing outside. */
const ordered: ViewerDocument = {
  issues: [issue('1'), issue('2')],
  edges: [{ field: 'blocked-by', from: '2', to: '1' }],
  order: { slots: [slot(1, '1'), slot(2, '2')], excluded: [] },
  cycles: [],
};

/** The same order with an open blocker, a duplicate and a parked issue outside it. */
const withOutside: ViewerDocument = {
  issues: [...ordered.issues, issue('80'), issue('81'), issue('82')],
  edges: [
    ...ordered.edges,
    { field: 'blocked-by', from: '2', to: '80' },
    { field: 'duplicate-of', from: '81', to: '1' },
    { field: 'blocked-by', from: '1', to: '82' },
  ],
  order: {
    slots: [
      ...ordered.order.slots,
      { rank: null, lead: '82', members: ['82'], ready: false, holds: [{ family: 'tracker', reason: 'parked', label: 'Parked' }] },
    ],
    excluded: [{ key: '81', canonical: '1', reason: 'duplicate-of' }],
  },
  cycles: [],
};

describe('the order stands at the left edge of the graph, and one column holds what is outside it (#373)', () => {
  it('starts the order at the left edge, whatever stands outside it', () => {
    const { metrics } = defaultTheme;
    // The focus ring's room, the station and its gap: nothing else is left of a card.
    const left =
      metrics['--ig-space-tight'] + metrics['--ig-focus-ring'] + metrics['--ig-station-box'] + metrics['--ig-space'];
    for (const [name, input] of [['no outside issue', ordered], ['outside issues', withOutside]] as const) {
      const markup = graph(input);
      assert.equal(card(markup, '1').x, left, `${name}: the order is not at the left edge`);
      assert.equal(card(markup, '2').x, left, `${name}: the order is not one column`);
    }
  });

  it('keeps no room for an outside column that is empty', () => {
    const outside = card(graph(withOutside), '80');
    assert.equal(stageWidth(graph(withOutside)) - stageWidth(graph(ordered)), outside.width);
  });

  it('sets every outside issue in one column, 48 right of the order, with no card over another', () => {
    const markup = graph(withOutside);
    const boxes = cardsOf(markup);
    const inOrder = card(markup, '1');
    const outside = ['80', '81', '82'].map((key) => card(markup, key));
    for (const box of outside) assert.equal(box.x, inOrder.x + inOrder.width + 48);
    assert.equal(boxes.size, 5);
    const down = [...outside].sort((a, b) => a.y - b.y);
    down.slice(1).forEach((box, index) => {
      const above = down[index];
      assert.ok(above !== undefined && box.y >= above.y + above.height, 'two outside cards overlap');
    });
  });

  it('points an outside blocker’s arrow left: from its card’s left side to the right side of the issue it blocks', () => {
    const identity = edgeIdentity('blocked-by', '2', '80');
    const blocked = card(graph(withOutside), '2');
    const blocker = card(graph(withOutside), '80');
    for (const [name, options] of [['nothing selected', {}], ['the blocked issue selected', { selected: '2' }]] as const) {
      const markup = graph(withOutside, options);
      const { start, end } = lineOf(markup, identity);
      // Selected, the path is written from the selection outward; the arrowhead below says which way it points.
      assert.deepEqual([start.x, end.x].sort((a, b) => a - b), [blocked.x + blocked.width, blocker.x], name);
      // Selected, the lines that come in share one arrowhead, drawn by the first of them.
      const arrows = [...markup.matchAll(/<path class="ig-terminal"[^>]*>/g)].map(([tag]) => tag);
      const own = arrows.find((tag) => tag.includes(`data-ig-group="${identity}"`));
      const arrow = own ?? arrows.find((tag) => tag.includes(`data-ig-group="${edgeIdentity('blocked-by', '2', '1')}"`));
      assert.ok(arrow !== undefined, `${name}: no arrowhead`);
      assert.match(arrow, new RegExp(`translate\\(${(blocked.x + blocked.width).toFixed(2)} `), name);
      const turned = Number(/rotate\((-?[\d.]+)\)/.exec(arrow)?.[1] ?? Number.NaN);
      assert.ok(Math.abs(turned) > 90, `${name}: the arrowhead does not point left`);
    }
  });

  it('draws the lines of the order on its right side, clear of the stations', () => {
    const markup = graph(ordered);
    const { start, end } = lineOf(markup, edgeIdentity('blocked-by', '2', '1'));
    const right = card(markup, '1').x + card(markup, '1').width;
    assert.deepEqual([start.x, end.x], [right, right]);
  });
});

describe('each end mark has its own place on a card (#373)', () => {
  // Three kinds end on issue 1, two of them from the outside column and one from the order; a fourth line leaves it.
  const crowded: ViewerDocument = {
    ...withOutside,
    edges: [...withOutside.edges, { field: 'decomposed-from', from: '2', to: '1' }],
  };
  const markup = graph(crowded);
  const endsOnOne = [
    edgeIdentity('blocked-by', '1', '82'),
    edgeIdentity('duplicate-of', '81', '1'),
    edgeIdentity('decomposed-from', '2', '1'),
  ].map((identity) => lineOf(markup, identity).end);

  it('keeps two marks on one card apart, whichever column their lines come from', () => {
    const [first, ...others] = endsOnOne;
    for (const end of others) assert.equal(end.x, first?.x, 'the lines end on different sides');
    const down = endsOnOne.map(({ y }) => y).sort((a, b) => a - b);
    down.slice(1).forEach((y, index) => {
      const gap = y - (down[index] ?? Number.NaN);
      assert.ok(gap > defaultTheme.metrics['--ig-terminal-width'], `two end marks stand ${String(gap)} apart`);
    });
  });

  it('starts a line where no end mark stands', () => {
    const { start } = lineOf(markup, edgeIdentity('blocked-by', '2', '1'));
    for (const end of endsOnOne) {
      assert.ok(Math.abs(end.y - start.y) > defaultTheme.metrics['--ig-terminal-width'], 'a line starts on an end mark');
    }
  });
});

describe('a graph card is 200 by 56 with two lines (#373)', () => {
  const long = 'Retype the call sites of the rate table so that no caller reads a price before the ledger is filled';

  it('gives every card of one issue the same size, however long its title is', () => {
    const markup = graph({ ...withOutside, issues: [issue('1', long), ...withOutside.issues.slice(1)] });
    for (const [key, box] of cardsOf(markup)) {
      assert.deepEqual([box.width, box.height], [200, 56], `card ${key}`);
    }
  });

  it('keeps a cut title readable in full on hover and in the card’s name', () => {
    const markup = graph({ ...withOutside, issues: [issue('1', long), ...withOutside.issues.slice(1)] });
    for (const [key, title] of [['1', long], ['80', 'Issue 80']] as const) {
      const row = new RegExp(`<li class="ig-rail-row" data-ig-key="${key}"[^>]*>`).exec(markup)?.[0] ?? '';
      for (const attribute of ['title', 'aria-label']) {
        const text = new RegExp(` ${attribute}="([^"]*)"`).exec(row)?.[1] ?? '';
        assert.ok(text.includes(title), `the ${attribute} of ${key} leaves out its title`);
        assert.ok(text.includes(`#${key}`), `the ${attribute} of ${key} leaves out its number`);
      }
    }
  });
});

/** What the graph says when it draws no card and no line, each true of one state only. */
const EMPTY_WORDS = {
  turnedOff: 'All lines are turned off. Turn on a kind below to see its lines.',
  noRelationships: 'No relationships yet, so there is nothing to draw.',
  noOrder: 'Nothing is in the order yet, so there is nothing to draw.',
  isolated: 'has no relationships, so it is not drawn',
} as const;

/** The empty words a graph says, by name. */
function emptyWordsOf(markup: string): readonly string[] {
  return Object.entries(EMPTY_WORDS).flatMap(([name, words]) => (markup.includes(words) ? [name] : []));
}

describe('the key stands at the foot of the graph and names only what the graph draws (#373)', () => {
  it('names the drawn kinds and no other, with the four readiness marks', () => {
    assert.deepEqual(keyOf(graph(ordered)), ['is blocked by', ...READINESS]);
    assert.deepEqual(keyOf(graph(withOutside)), ['is blocked by', 'is a duplicate of', ...READINESS]);
    // With one issue selected, only its own lines draw.
    assert.deepEqual(keyOf(graph(withOutside, { selected: '2' })), ['is blocked by', ...READINESS]);
  });

  it('keeps the four readiness marks, and them alone, when the graph draws no line', () => {
    assert.deepEqual(keyOf(graph({ ...ordered, edges: [] })), READINESS, 'an order with no relationship');
    assert.deepEqual(keyOf(graph(ordered, { compact: true })), READINESS, 'the preview in a column draws no line');
  });

  it('draws no key in the list or the tree, which draw no line', () => {
    for (const projection of ['linear', 'tree'] as const) {
      const { markup, scene } = renderViewer(fixtureDocument, { projection, detachLegend: true });
      assert.equal(markup.includes('ig-legend'), false, `${projection} draws a key`);
      assert.equal(scene.legend, null, `${projection} hands out a key it does not draw`);
    }
  });

  it('hands the key to a container that asks for it, and draws it in the root for every other', () => {
    const inline = renderViewer(ordered, { projection: 'graph' });
    const detached = renderViewer(ordered, { projection: 'graph', detachLegend: true });
    assert.equal(inline.scene.legend, null);
    assert.ok(detached.scene.legend !== null, 'no key was handed out');
    const key = renderMarkup(detached.scene.legend);
    assert.deepEqual(keyOf(key), ['is blocked by', ...READINESS]);
    assert.equal(inline.markup.replace(key, ''), detached.markup, 'more than the key left the root');
  });

  it('keeps the switch when every kind is switched off, and says so where no card is left (#378)', () => {
    const legendSwitch = {
      kind: 'switch' as const,
      label: 'kinds to draw',
      command: 'legend-kind',
      drawn: '0 of 1 drawn',
      kinds: [{ field: 'blocked-by' as const, count: 1, on: false, switchable: true }],
    };
    // The picked issue in the order, outside it, and parked: the last two leave the canvas with no card at all.
    const alone = { issues: [issue('80')], edges: [], cycles: [] };
    const parked = { rank: null, lead: '80', members: ['80'], ready: false, holds: [{ family: 'tracker', reason: 'parked', label: 'Parked' }] } as const;
    // With the switch, and without it: only then may the graph say that there are no relationships.
    const cases: readonly (readonly [string, ViewerDocument, readonly string[], readonly string[]])[] = [
      ['in the order', ordered, [], []],
      ['outside the order', { ...alone, order: { slots: [], excluded: [] } }, ['turnedOff'], ['noRelationships', 'isolated']],
      ['parked', { ...alone, order: { slots: [parked], excluded: [] } }, ['turnedOff'], ['noOrder']],
    ];
    for (const [name, input, switched, plain] of cases) {
      const markup = graph(input, { legendSwitch });
      assert.match(markup, /<div class="ig-legend" data-switch="true"/, name);
      assert.deepEqual(emptyWordsOf(markup), switched, name);
      assert.deepEqual(emptyWordsOf(graph(input)), plain, `${name}, with no switch`);
      const column = graph(input, { legendSwitch, compact: true });
      assert.deepEqual(keyOf(column), READINESS, `${name}, in a column`);
      assert.equal(emptyWordsOf(column).includes('turnedOff'), false, `${name}: a column has no switch to point at`);
    }
  });

  it('says so under a host’s notice too, which does not explain it (#378)', () => {
    const condition = { kind: 'error', headline: 'The last read failed', assurance: 'The order is the last one read' } as const;
    const input: ViewerDocument = {
      issues: [issue('80')],
      edges: [],
      cycles: [],
      order: { slots: [], excluded: [] },
      host: { condition },
    };
    const kinds = [{ field: 'blocked-by', count: 1, on: false, switchable: true }] as const;
    const legendSwitch = { kind: 'switch', label: 'kinds to draw', command: 'legend-kind', drawn: '', kinds } as const;
    assert.deepEqual(emptyWordsOf(graph(input, { legendSwitch })), ['turnedOff']);
    assert.equal(emptyWordsOf(graph(input)).includes('noRelationships'), false, 'the notice is the one cause with no switch');
  });

  it('says all lines are turned off only when each kind that can be is (#378)', () => {
    const empty: ViewerDocument = { issues: [issue('80')], edges: [], cycles: [], order: { slots: [], excluded: [] } };
    const blocked = { field: 'blocked-by', count: 1 } as const;
    const together = { field: 'together-with', count: 1, on: true, switchable: false } as const;
    const said = (kinds: Extract<LegendSwitch, { kind: 'switch' }>['kinds']): boolean =>
      emptyWordsOf(
        graph(empty, { legendSwitch: { kind: 'switch', label: 'kinds to draw', command: 'legend-kind', drawn: '', kinds } }),
      ).includes('turnedOff');
    assert.equal(said([{ ...blocked, on: false, switchable: true }, together]), true, 'a kind with no switch counted as one to turn off');
    assert.equal(said([{ ...blocked, on: true, switchable: true }]), false, 'a kind is on');
    assert.equal(said([together]), false, 'there is no switch to turn on');
  });
});
