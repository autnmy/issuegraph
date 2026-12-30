import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { type ViewerDocument, type ViewerEdge, normalizeDocument } from './document.ts';
import { type TrunkRoute, edgeGeometry, layoutGraph, trunkRoutes } from './layout.ts';
import { fixtureDocument } from './testing/fixtures.ts';
import { defaultTheme, extendTheme } from './theme.ts';

const laidOut = (): ReturnType<typeof layoutGraph> =>
  layoutGraph(normalizeDocument(fixtureDocument).document, defaultTheme);

/** The key whose card stands for this one — its own, or its unit's lead. */
function stationOf(
  document: ReturnType<typeof normalizeDocument>['document'],
  key: string,
): string {
  return document.order.slots.find((slot) => slot.members.includes(key))?.lead ?? key;
}

/** Whether both ends of an edge are drawn on ONE card, so it needs no arc. */
function sameStation(
  document: ReturnType<typeof normalizeDocument>['document'],
  edge: { readonly from: string; readonly to: string },
): boolean {
  return stationOf(document, edge.from) === stationOf(document, edge.to);
}

/** Whether a point lies on one of a box's vertical bounds. */
function onVerticalBound(box: { x: number; width: number }, x: number): boolean {
  return Math.abs(x - box.x) < 0.001 || Math.abs(x - (box.x + box.width)) < 0.001;
}

describe('layoutGraph', () => {
  it('is deterministic — two runs produce identical coordinates', () => {
    const first = laidOut();
    const second = laidOut();

    assert.deepEqual([...first.nodes.entries()], [...second.nodes.entries()]);
    assert.equal(first.width, second.width);
    assert.equal(first.height, second.height);
  });

  it('puts one station on the spine per SLOT, in rank order, never one per member', () => {
    // §16b draws a together unit as ONE card with its members listed inside it.
    // A box per member gave the unit two rows of a column whose vertical
    // position IS the rank, so two boxes claimed two ranks for one — and `104`,
    // the fixture's partner, is exactly that case.
    const layout = laidOut();
    // `105` is tracker-held in the fixture, so it earns no rank and is not on
    // the spine at all — see the outside rule below.
    assert.deepEqual([...layout.spineOrder], ['102', '101', '103']);
    for (const key of layout.spineOrder) {
      assert.equal(layout.nodes.get(key)?.column, 'spine');
    }
    assert.equal(layout.nodes.has('104'), false, 'the unit partner took a box of its own');
    assert.deepEqual([...(layout.slotMembers.get('103') ?? [])], ['103', '104']);
  });

  it('gives every key touched by a kept edge a box, or the station that stands for it', () => {
    // Totality, restated for one-box-per-slot: an endpoint with no bounds has
    // undefined geometry, and an edge whose ends are BOTH inside one unit is
    // drawn on the card rather than as an arc, so it needs none.
    const { document } = normalizeDocument(fixtureDocument);
    const layout = layoutGraph(document, defaultTheme);
    const stationOf = (key: string): string =>
      document.order.slots.find((slot) => slot.members.includes(key))?.lead ?? key;

    for (const edge of document.edges) {
      assert.ok(layout.nodes.has(stationOf(edge.from)), `${edge.from} has no box`);
      assert.ok(layout.nodes.has(stationOf(edge.to)), `${edge.to} has no box`);
    }
  });

  it('sets the spine line where the stations are centred, spanning them and no further', () => {
    // §16c's whole argument turns on sequence having a channel of its own — one
    // vertical line to read down. A line running the full height of the canvas
    // would imply order beside the outside column; one absent entirely leaves the
    // picture a column of rectangles, which is what the alternatives were
    // rejected for.
    const layout = laidOut();
    const first = layout.nodes.get(layout.spineOrder[0] as string);
    const last = layout.nodes.get(layout.spineOrder[layout.spineOrder.length - 1] as string);
    assert.ok(first !== undefined && last !== undefined);

    assert.ok(layout.spineLineX < first.x, 'the spine runs through the cards, not beside them');
    assert.ok(
      layout.spineLineX > first.x - defaultTheme.metrics['--ig-station-box'] - defaultTheme.metrics['--ig-space'],
      'the spine is further from the cards than a station is wide',
    );
    assert.equal(layout.spineTop, first.y);
    assert.equal(layout.spineBottom, last.y + last.height);
  });

  it('gives a unit’s card one row more for each member it lists, and one issue the height of a row', () => {
    const layout = laidOut();
    const unit = layout.nodes.get('103');
    const plain = layout.nodes.get('101');
    assert.ok(unit !== undefined && plain !== undefined);
    assert.equal(plain.height, defaultTheme.metrics['--ig-row-height-dense']);
    assert.ok(unit.height > plain.height, 'a two-member unit is no taller than a single row');
  });

  it('aligns an outside card with the spine row it explains', () => {
    // Stacking the outside column from the top drew a blocker beside an
    // unrelated rank and its line down past every card in between.
    const layout = laidOut();
    // `105` is serialize-with `103`, and `103` is the fixture's rank 2.
    assert.equal(layout.nodes.get('105')?.column, 'outside');
    assert.equal(layout.nodes.get('105')?.y, layout.nodes.get('103')?.y);
    // `107` is the closed origin `103` was split from, so it is the next card down.
    const above = layout.nodes.get('105');
    assert.ok(above !== undefined);
    assert.equal(layout.nodes.get('107')?.column, 'outside');
    assert.equal(layout.nodes.get('107')?.y, above.y + above.height + defaultTheme.metrics['--ig-space-loose']);
  });

  it('sets a runner-held slot beside the order when it explains a rank, and in the footer otherwise', () => {
    // A parked issue that blocks a ranked one answers "why isn't my P1 running", so it is
    // drawn beside the spine; one that blocks nothing on the spine explains
    // nothing about it and belongs in the footer group with the duplicates.
    // Drawing either ON the spine gave it a position in a sequence it is not
    // part of, with a dash where its number should be.
    const layout = laidOut();
    assert.equal(layout.spineOrder.includes('105'), false);
    assert.equal(layout.nodes.get('105')?.column, 'outside');
    assert.deepEqual([...layout.footer], []);
  });

  it('gives a claimed-and-running job ONE box, and it is the NOW station', () => {
    // THE ORDINARY CASE, and it went wrong twice in opposite directions. A job
    // is usually running BECAUSE a runner claimed it, so its slot is
    // tracker-held and off the spine by construction: a spine-only test let it
    // take a NOW card AND keep its footer row — two elements for one key, which
    // is the rule `mount` indexes on — and skipping every job that held a slot
    // then left the one issue the panel exists to say is in flight drawn as a
    // generic footer row with no NOW state at all.
    const { document } = normalizeDocument({
      issues: [{ key: 'a', title: 'Claimed and running', open: true, priority: 2 }],
      edges: [],
      order: {
        slots: [
          {
            rank: null,
            lead: 'a',
            members: ['a'],
            ready: false,
            holds: [{ family: 'tracker', reason: 'claimed by this run', label: 'claimed' }],
          },
        ],
        excluded: [],
      },
      cycles: [],
      host: { running: [{ key: 'a', phase: 'Review', elapsed: '3m' }] },
    });
    const layout = layoutGraph(document, defaultTheme);

    assert.deepEqual([...layout.spineOrder], ['a']);
    assert.equal(layout.nodes.get('a')?.now, true, 'the running job carries no NOW state');
    assert.equal(layout.nodes.get('a')?.column, 'spine');
    assert.deepEqual([...layout.footer], [], 'it kept a footer row as well as its station');
  });

  it('aligns an outside UNIT through the member that touches the spine', () => {
    // Three passes ask the same question about a unit — does it touch the
    // spine, where does it sit, what is beside it — and this one asked it of
    // the LEAD alone. A tracker-held unit stands outside precisely because
    // a NON-LEAD member blocks a ranked row, so the lookup found nothing,
    // dropped the card at the fallback top row, and drew the long cross-row arc
    // this placement pass exists to prevent.
    const { document } = normalizeDocument({
      issues: [
        { key: 'r1', title: 'First rank', open: true, priority: 2 },
        { key: 'r2', title: 'Second rank, blocked through the partner', open: true, priority: 2 },
        { key: 'u', title: 'Unit lead', open: true, priority: 2 },
        { key: 'p', title: 'Unit partner', open: true, priority: 2 },
      ],
      edges: [
        { field: 'together-with', from: 'u', to: 'p' },
        { field: 'blocked-by', from: 'r2', to: 'p' },
      ],
      order: {
        slots: [
          { rank: 1, lead: 'r1', members: ['r1'], ready: true, holds: [] },
          { rank: 2, lead: 'r2', members: ['r2'], ready: true, holds: [] },
          {
            rank: null,
            lead: 'u',
            members: ['u', 'p'],
            ready: false,
            holds: [{ family: 'tracker', reason: 'claimed by another run', label: 'claimed' }],
          },
        ],
        excluded: [],
      },
      cycles: [],
    });
    const layout = layoutGraph(document, defaultTheme);

    assert.equal(layout.nodes.get('u')?.column, 'outside');
    assert.equal(
      layout.nodes.get('u')?.y,
      layout.nodes.get('r2')?.y,
      'the unit lined up with the first rank instead of the one it explains',
    );
  });

  it('aligns an outside card with an unslotted NOW station, not just with a slot', () => {
    // `partnerY` searched `order.slots` alone, and an unslotted running job has
    // a spine box of its own — it IS the NOW station. So an outside card
    // explaining the SECOND of two running jobs could not resolve it, fell back
    // beside the first row, and drew exactly the cross-row arc this placement
    // pass exists to prevent.
    const { document } = normalizeDocument({
      issues: [
        { key: 'n1', title: 'Running first', open: true, priority: 2 },
        { key: 'n2', title: 'Running second', open: true, priority: 2 },
        { key: 'g', title: 'Explains the second one', open: true, priority: 2 },
      ],
      edges: [{ field: 'blocked-by', from: 'n2', to: 'g' }],
      order: { slots: [], excluded: [] },
      cycles: [],
      host: {
        running: [
          { key: 'n1', phase: 'Plan', elapsed: '1m' },
          { key: 'n2', phase: 'Review', elapsed: '2m' },
        ],
      },
    });
    const layout = layoutGraph(document, defaultTheme);

    assert.deepEqual([...layout.spineOrder], ['n1', 'n2']);
    assert.equal(layout.nodes.get('g')?.column, 'outside');
    assert.equal(
      layout.nodes.get('g')?.y,
      layout.nodes.get('n2')?.y,
      'the outside card lined up with the wrong running job',
    );
  });

  it('keeps an unslotted NOW node out of the outside column, however many edges touch it', () => {
    // A running job with no slot is placed as the NOW station and is therefore
    // absent from the slot membership the outside pass skips — so an edge
    // touching it gave it a second box there, which overwrote the spine one and
    // lost the NOW marker, or in compact mode a card AND a footer row. Both are
    // the same fault: one key, two boxes.
    const running: ViewerDocument = {
      issues: [
        { key: 'n', title: 'Running, in no slot', open: true, priority: 2 },
        { key: 'r', title: 'Ranked', open: true, priority: 2 },
      ],
      edges: [{ field: 'blocked-by', from: 'r', to: 'n' }],
      order: {
        slots: [{ rank: 1, lead: 'r', members: ['r'], ready: true, holds: [] }],
        excluded: [],
      },
      cycles: [],
      host: { running: [{ key: 'n', phase: 'Review', elapsed: '4m' }] },
    };
    const { document } = normalizeDocument(running);

    const wide = layoutGraph(document, defaultTheme);
    assert.equal(wide.nodes.get('n')?.column, 'spine', 'the NOW node was moved outside the order');
    assert.equal(wide.nodes.get('n')?.now, true, 'the outside pass overwrote the NOW marker');

    const column = layoutGraph(document, defaultTheme, true);
    assert.equal(column.nodes.get('n')?.now, true);
    assert.equal(column.footer.includes('n'), false, 'the NOW node is a card AND a footer row');
  });

  it('marks the UNIT when the running job is a partner, and sizes an outside unit whole', () => {
    // Two rules that both read a slot through its lead alone. A together unit
    // is ONE card, so a running partner marks that card rather than taking a
    // station the projection has no room for; and a tracker-held unit that
    // stands outside the order is drawn with its pill, its enclosure and every
    // member, so sizing it as a single issue put the next card on top of the
    // difference.
    const held = (members: readonly string[]): ViewerDocument => ({
      issues: [
        { key: 'r', title: 'Ranked', open: true, priority: 2 },
        { key: 'u', title: 'Unit lead', open: true, priority: 2 },
        { key: 'p', title: 'Unit partner, which blocks the ranked row', open: true, priority: 2 },
      ],
      edges: [
        { field: 'together-with', from: 'u', to: 'p' },
        { field: 'blocked-by', from: 'r', to: 'p' },
      ],
      order: {
        slots: [
          { rank: 1, lead: 'r', members: ['r'], ready: true, holds: [] },
          {
            rank: null,
            lead: 'u',
            members,
            ready: false,
            holds: [{ family: 'tracker', reason: 'claimed by another run', label: 'claimed' }],
          },
        ],
        excluded: [],
      },
      cycles: [],
    });
    const unit = layoutGraph(normalizeDocument(held(['u', 'p'])).document, defaultTheme).nodes.get('u');

    // It EXPLAINS the order — through its partner — so it is an outside card
    // rather than a footer row.
    assert.equal(unit?.column, 'outside', 'a unit that blocks through its partner went to the footer');
    // AND IT IS SIZED FOR WHAT `nodeCard` DRAWS THERE: the unit pill, and an
    // enclosure holding a title and an identity for each member. Asserted as the
    // floor the markup needs rather than against a sibling, because the only
    // sibling with the same height would be another unit.
    assert.ok(unit !== undefined);
    const { metrics } = defaultTheme;
    const member =
      metrics['--ig-space-snug'] * 2 + metrics['--ig-row-title-line'] + metrics['--ig-space-micro'] + metrics['--ig-row-meta-line'];
    const floor = metrics['--ig-space-snug'] * 2 + metrics['--ig-row-meta-line'] + metrics['--ig-space-tight'] + 2 * member;
    assert.ok(
      unit.height >= floor,
      `${String(unit.height)}px reserved for a two-member unit needing ${String(floor)}px`,
    );
  });

  it('drops the outside column and the arcs in the column preview, keeping the spine identical', () => {
    // §16b: at a settings column's width the arcs and the cards outside the
    // order cannot be drawn legibly, so in-column is a spine-only preview with an expand
    // affordance — NOT the same picture squeezed.
    const { document } = normalizeDocument(fixtureDocument);
    const wide = layoutGraph(document, defaultTheme);
    const column = layoutGraph(document, defaultTheme, true);

    assert.equal(column.compact, true);
    assert.ok(column.width < wide.width);
    for (const box of column.nodes.values()) assert.equal(box.column, 'spine');
    assert.deepEqual([...column.spineOrder], [...wide.spineOrder]);
    // Nothing is hidden: what the outside column would have held joins the footer
    // group, which the projection renders beneath the stage.
    for (const key of ['105', 'other/repo#7', '106', '107']) {
      assert.ok(column.footer.includes(key), `${key} vanished in the column`);
    }
  });

  it('sets an open blocker, a duplicate and a closed split origin in the one outside column', () => {
    const layout = laidOut();
    const [first, ...others] = ['other/repo#7', '106', '107'].map((key) => layout.nodes.get(key));
    assert.equal(first?.column, 'outside');
    for (const box of others) assert.deepEqual([box?.column, box?.x], ['outside', first?.x]);
  });

  it('leaves a free channel between the columns, 48 wide', () => {
    const layout = laidOut();
    const { from, width } = layout.channel;
    assert.equal(width, 48);
    for (const box of layout.nodes.values()) {
      assert.ok(box.x + box.width <= from || box.x >= from + width, `${box.key} stands in the channel`);
    }
  });

  it('reserves the room the focus ring reaches, not just the enclosure', () => {
    // `:focus-visible` sits `--ig-space-tight` clear of the element and is
    // `--ig-focus-ring` thick, so it extends their SUM outward. The stage hides
    // its vertical overflow, so a margin of `--ig-space-tight` alone clipped the
    // first row's top ring segment — and on a one-row graph the bottom one too.
    // Read from the theme rather than written as 8, so a retheme that moves
    // either token moves this assertion with the layout it is checking.
    const reach =
      defaultTheme.metrics['--ig-space-tight'] + defaultTheme.metrics['--ig-focus-ring'];
    const { document } = normalizeDocument({
      issues: [{ key: 'a', title: 'Only row', open: true, priority: 2 }],
      edges: [],
      order: {
        slots: [{ rank: 1, lead: 'a', members: ['a'], ready: true, holds: [] }],
        excluded: [],
      },
      cycles: [],
    });
    const layout = layoutGraph(document, defaultTheme);
    const box = layout.nodes.get('a');

    assert.ok(box !== undefined);
    assert.ok(box.y >= reach, `row starts at y=${String(box.y)}, inside the ring's ${String(reach)}px reach`);
    assert.ok(
      box.y + box.height + reach <= layout.height,
      'the ring below the last row falls outside the canvas',
    );
  });

  it('moves every coordinate when the theme changes its geometry', () => {
    // The single-sourcing claim: geometry is theme data, so retheming moves the
    // drawing and the stylesheet together rather than only one of them.
    const taller = extendTheme(defaultTheme, { metrics: { '--ig-row-height-dense': 72 } });
    const base = laidOut();
    const other = layoutGraph(normalizeDocument(fixtureDocument).document, taller);

    assert.notEqual(base.height, other.height);
    assert.notEqual(base.nodes.get('101')?.y, other.nodes.get('101')?.y);
  });
});

describe('edgeGeometry', () => {
  it('terminates on a node bound at both ends, never inside a box', () => {
    const { document } = normalizeDocument(fixtureDocument);
    const layout = layoutGraph(document, defaultTheme);

    for (const edge of document.edges) {
      // AN EDGE INSIDE ONE UNIT HAS NO ARC. Both ends are on the same card, so
      // the card lists them and the badge row names the relationship — the same
      // treatment the list projection gives it.
      if (sameStation(document, edge)) continue;
      const geometry = edgeGeometry(layout, edge);
      assert.ok(geometry !== null, `${edge.from} -> ${edge.to} has no geometry`);
      const from = layout.nodes.get(stationOf(document, edge.from));
      const to = layout.nodes.get(stationOf(document, edge.to));
      assert.ok(from !== undefined && to !== undefined);
      assert.ok(onVerticalBound(from, geometry.start.x), `${edge.from} start is not on a bound`);
      assert.ok(onVerticalBound(to, geometry.end.x), `${edge.to} end is not on a bound`);
    }
  });

  it('leaves and enters clear of the station band on the centre line', () => {
    const { document } = normalizeDocument(fixtureDocument);
    const layout = layoutGraph(document, defaultTheme);

    for (const edge of document.edges) {
      if (sameStation(document, edge)) continue;
      const geometry = edgeGeometry(layout, edge);
      assert.ok(geometry !== null);
      const from = layout.nodes.get(stationOf(document, edge.from));
      const to = layout.nodes.get(stationOf(document, edge.to));
      assert.ok(from !== undefined && to !== undefined);
      assert.notEqual(geometry.start.y, from.y + from.height / 2);
      assert.notEqual(geometry.end.y, to.y + to.height / 2);
    }
  });

  it('leaves and enters on the bound FACING the other node', () => {
    // An endpoint on the far bound makes its line cross the card to reach its own
    // terminal, occluding exactly the marker the colour-blind-safety claim
    // depends on.
    const { document } = normalizeDocument(fixtureDocument);
    const layout = layoutGraph(document, defaultTheme);

    for (const edge of document.edges) {
      if (sameStation(document, edge)) continue;
      const geometry = edgeGeometry(layout, edge);
      const from = layout.nodes.get(stationOf(document, edge.from));
      const to = layout.nodes.get(stationOf(document, edge.to));
      assert.ok(geometry !== null && from !== undefined && to !== undefined);
      if (from.x === to.x) continue; // same column: it faces the channel, tested below

      const fromFacesRight = to.x > from.x;
      assert.equal(
        Math.abs(geometry.start.x - (fromFacesRight ? from.x + from.width : from.x)) < 0.001,
        true,
        `${edge.from} -> ${edge.to} left from the wrong side`,
      );
      assert.equal(
        Math.abs(geometry.end.x - (fromFacesRight ? to.x : to.x + to.width)) < 0.001,
        true,
        `${edge.from} -> ${edge.to} entered from the wrong side`,
      );
    }
  });

  it('joins two cards of the order on their right side, clear of the stations', () => {
    const layout = laidOut();
    const geometry = edgeGeometry(layout, { field: 'blocked-by', from: '101', to: '102' });
    const from = layout.nodes.get('101');

    assert.ok(geometry !== null && from !== undefined);
    assert.equal(geometry.start.x, from.x + from.width);
    assert.equal(geometry.startSide, 'right');
    assert.equal(geometry.endSide, 'right');
  });

  it('bends every line inside the one channel', () => {
    const { document } = normalizeDocument(fixtureDocument);
    const layout = layoutGraph(document, defaultTheme);
    const { from, width } = layout.channel;

    for (const edge of document.edges) {
      const geometry = edgeGeometry(layout, edge);
      if (geometry === null) continue;
      const { x } = geometry.control;
      assert.ok(x > from && x < from + width, `${edge.from} -> ${edge.to} bends at ${String(x)}, outside the channel`);
      assert.match(geometry.d, new RegExp(`Q ${x.toFixed(2)} `));
    }
  });

  it('orients the terminal along the path tangent rather than a fixed angle', () => {
    const layout = laidOut();
    const up = edgeGeometry(layout, { field: 'blocked-by', from: '105', to: '102' });
    const down = edgeGeometry(layout, { field: 'blocked-by', from: '102', to: '105' });

    assert.ok(up !== null && down !== null);
    assert.notEqual(up.endAngle, down.endAngle);
  });

  it('faces the channel when two nodes share a column', () => {
    // Two outside cards stand right of the channel, so their line leaves and
    // enters on the left; on the right it would run out of the canvas.
    const { document } = normalizeDocument({
      issues: [
        { key: 'p', title: 'Outside one', open: true, priority: 2 },
        { key: 'q', title: 'Outside two', open: true, priority: 2 },
      ],
      edges: [{ field: 'blocked-by', from: 'p', to: 'q' }],
      order: { slots: [], excluded: [] },
      cycles: [],
    });
    const layout = layoutGraph(document, defaultTheme);
    const geometry = edgeGeometry(layout, { field: 'blocked-by', from: 'p', to: 'q' });
    const from = layout.nodes.get('p');
    const to = layout.nodes.get('q');

    assert.ok(geometry !== null && from !== undefined && to !== undefined);
    assert.equal(from.column, 'outside');
    assert.equal(to.column, 'outside');
    assert.equal(geometry.start.x, from.x, 'left it on the far side from the channel');
    assert.equal(geometry.end.x, to.x, 'entered it on the far side from the channel');
  });

  it('refuses rather than guesses when a node has no box', () => {
    const layout = laidOut();
    assert.equal(edgeGeometry(layout, { field: 'blocked-by', from: '101', to: 'nope' }), null);
  });
});

describe('trunkRoutes', () => {
  // h is ranked between a1 and a2; g is an open blocker off the order and d is a
  // duplicate of g the order excludes, so both stand in the outside column.
  const slot = (rank: number, key: string) => ({ rank, lead: key, members: [key], ready: true, holds: [] });
  const input: ViewerDocument = {
    issues: ['a1', 'h', 'a2', 'g', 'd'].map((key) => ({ key, title: `Issue ${key}`, open: true, priority: 2 })),
    edges: [
      { field: 'blocked-by', from: 'h', to: 'a1' },
      { field: 'blocked-by', from: 'a2', to: 'h' },
      { field: 'blocked-by', from: 'a2', to: 'g' },
      { field: 'duplicate-of', from: 'd', to: 'g' },
    ],
    order: {
      slots: ['a1', 'h', 'a2'].map((key, index) => slot(index + 1, key)),
      excluded: [{ key: 'd', canonical: 'g', reason: 'duplicate-of' }],
    },
    cycles: [],
  };
  const { document } = normalizeDocument(input);
  // As drawn: a blocked-by points at what is held up.
  const into: ViewerEdge = { field: 'blocked-by', from: 'a1', to: 'h' };
  const outOf: ViewerEdge = { field: 'blocked-by', from: 'h', to: 'a2' };

  it('closes trunks up evenly when the channel holds more than fit at --ig-space-wide', () => {
    // Two fit the 48 at 20 apart. A third at that step would run into the
    // outside column's cards, so the three take 12 each.
    const layout = layoutGraph(document, defaultTheme);
    const { from, width } = layout.channel;
    const across = (edges: readonly ViewerEdge[]): readonly (number | undefined)[] =>
      trunkRoutes(layout, 'h', edges, defaultTheme).map((route) => route?.geometry.control.x);
    assert.deepEqual(across([into, outOf]), [from + 20, from + 40]);
    assert.deepEqual(across([into, outOf, { field: 'serialize-with', from: 'h', to: 'a2' }]), [from + 12, from + 24, from + 36]);
    assert.equal(width, 48);
  });

  it('closes stubs up on a card too short for them, so each still meets its side', () => {
    const layout = layoutGraph(document, defaultTheme);
    const hub = layout.nodes.get('h');
    assert.ok(hub !== undefined);
    // Three kinds into h: at 10 apart the third would meet it 30 above its
    // centre, and a card is 56 tall.
    const routes = trunkRoutes(
      layout,
      'h',
      [into, { field: 'duplicate-of', from: 'd', to: 'h' }, { field: 'decomposed-from', from: 'a2', to: 'h' }],
      defaultTheme,
    );
    const stubs = routes.map((route) => route?.geometry.end.y ?? Number.NaN);
    assert.equal(new Set(stubs).size, 3, 'two kinds share a stub');
    for (const y of stubs) assert.ok(y > hub.y && y < hub.y + hub.height, `a stub at ${String(y)} misses the card`);
  });

  it('keeps the arc for an edge off the selection, and draws none in the column preview', () => {
    const layout = layoutGraph(document, defaultTheme);
    assert.deepEqual(trunkRoutes(layout, 'h', [{ field: 'blocked-by', from: 'g', to: 'a2' }], defaultTheme), [null]);
    assert.deepEqual(trunkRoutes(layoutGraph(document, defaultTheme, true), 'h', [into], defaultTheme), [null]);
  });

  it('routes two outside cards through the same channel, from their left sides', () => {
    const layout = layoutGraph(document, defaultTheme);
    const [route] = trunkRoutes(layout, 'g', [{ field: 'duplicate-of', from: 'd', to: 'g' }], defaultTheme);
    const outside = layout.nodes.get('g');
    assert.ok(route !== null && route !== undefined && outside !== undefined);
    assert.equal(route.geometry.start.x, outside.x);
    assert.equal(route.geometry.end.x, outside.x);
    assert.equal(route.geometry.control.x, layout.channel.from + 20);
  });

  it('orients each route as drawn, its terminal where the edge points', () => {
    const layout = layoutGraph(document, defaultTheme);
    const hub = layout.nodes.get('h');
    const below = layout.nodes.get('a2');
    assert.ok(hub !== undefined && below !== undefined);
    const [arriving, leaving] = trunkRoutes(layout, 'h', [into, outOf], defaultTheme);
    assert.ok(arriving !== null && arriving !== undefined && leaving !== null && leaving !== undefined);
    assert.equal(arriving.geometry.end.x, hub.x + hub.width, 'into the selection, the terminal is on the selection');
    assert.equal(leaving.geometry.end.x, below.x + below.width, 'out of it, the terminal is on the neighbour');
    // Pointing back at the card from the trunk, which sits to its right.
    assert.equal(arriving.geometry.endAngle, Math.PI);
    assert.equal(arriving.sharesEnd, false);
    assert.ok(arriving.geometry.d.startsWith(`M ${(hub.x + hub.width).toFixed(2)} `), 'a route is written from the selection');
  });

  it('meets the selection 10 above its centre coming in and 10 below going out, a neighbour at its centre', () => {
    const layout = layoutGraph(document, defaultTheme);
    const hub = layout.nodes.get('h');
    const above = layout.nodes.get('a1');
    const below = layout.nodes.get('a2');
    assert.ok(hub !== undefined && above !== undefined && below !== undefined);
    const centre = (box: { y: number; height: number }): number => box.y + box.height / 2;
    const [arriving, leaving] = trunkRoutes(layout, 'h', [into, outOf], defaultTheme);
    assert.ok(arriving !== null && arriving !== undefined && leaving !== null && leaving !== undefined);
    assert.equal(arriving.geometry.end.y, centre(hub) - 10);
    assert.equal(arriving.geometry.start.y, centre(above));
    assert.equal(leaving.geometry.start.y, centre(hub) + 10);
    assert.equal(leaving.geometry.end.y, centre(below));
  });

  it('#303 q355 steps a second kind in one direction a half step further out, and a second kind on a card 10 below its centre', () => {
    const layout = layoutGraph(document, defaultTheme);
    const hub = layout.nodes.get('h');
    const below = layout.nodes.get('a2');
    assert.ok(hub !== undefined && below !== undefined);
    const centre = (box: { y: number; height: number }): number => box.y + box.height / 2;
    // Two kinds in: blocked-by (first in the legend) and a duplicate pointing at h.
    const [blocked, duplicate] = trunkRoutes(layout, 'h', [into, { field: 'duplicate-of', from: 'd', to: 'h' }], defaultTheme);
    assert.ok(blocked && duplicate);
    assert.equal(blocked.geometry.end.y, centre(hub) - 10, 'the first kind in keeps the board\u2019s 10');
    assert.equal(duplicate.geometry.end.y, centre(hub) - 20, 'the second kind in shared the first\u2019s stub');
    // a2 carries two kinds: blocked-by at its centre, serializes-with 10 below.
    const [out, serial] = trunkRoutes(layout, 'h', [outOf, { field: 'serialize-with', from: 'h', to: 'a2' }], defaultTheme);
    assert.ok(out && serial);
    assert.equal(out.geometry.end.y, centre(below));
    assert.equal(serial.geometry.end.y, centre(below) + 10);
  });

  it('meets the selection at its centre for a kind that reads the same both ways', () => {
    const layout = layoutGraph(document, defaultTheme);
    const hub = layout.nodes.get('h');
    assert.ok(hub !== undefined);
    const [route] = trunkRoutes(layout, 'h', [{ field: 'serialize-with', from: 'h', to: 'a2' }], defaultTheme);
    assert.ok(route !== null && route !== undefined);
    assert.equal(route.geometry.start.y, hub.y + hub.height / 2);
  });

  it('rounds a turn at either end of its trunk with --ig-space-snug, and keeps a turn mid-trunk a square T', () => {
    // a1 and a2 both serialize with h: one trunk from a1 above to a2 below,
    // with h's stub meeting it midway.
    const layout = layoutGraph(document, defaultTheme);
    const routes = trunkRoutes(
      layout,
      'h',
      [
        { field: 'serialize-with', from: 'h', to: 'a1' },
        { field: 'serialize-with', from: 'h', to: 'a2' },
      ],
      defaultTheme,
    );
    const curves = (route: TrunkRoute | null | undefined): number => route?.geometry.d.split(' Q ').length ?? 0;
    // Each route turns twice: square at h (mid-trunk), rounded at its neighbour (an end).
    assert.deepEqual(routes.map(curves), [2, 2]);
    const [up] = routes;
    assert.ok(up !== null && up !== undefined);
    const x = up.geometry.control.x;
    const top = up.geometry.end.y;
    // Arriving along the trunk, the turn starts 8 short of the corner and ends 8 along the stub.
    assert.ok(up.geometry.d.includes(` L ${x.toFixed(2)} ${(top + 8).toFixed(2)} Q ${x.toFixed(2)} ${top.toFixed(2)} ${(x - 8).toFixed(2)} ${top.toFixed(2)}`), up.geometry.d);

    // A lone relationship's trunk ends at both turns, so both are rounded.
    const [lone] = trunkRoutes(layout, 'h', [into], defaultTheme);
    assert.equal(curves(lone), 3);
  });
});
