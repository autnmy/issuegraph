/**
 * The one shared fixture.
 *
 * Every projection is asserted against THIS document, because "all three
 * projections render from one fixture" is the acceptance criterion and three
 * bespoke fixtures would satisfy the letter of it while proving nothing about
 * the shared normalisation underneath.
 *
 * It carries one of everything the grammar has to draw: a ready slot, a
 * graph-held slot that keeps its position, a tracker-held slot that does not, a
 * together unit of two, a serialize pair, a duplicate, a three-deep
 * decomposition chain, an effective-priority promotion, and an isolated issue.
 */

import type { ViewerDocument } from '../document.ts';

export const fixtureDocument: ViewerDocument = {
  issues: [
    {
      key: '101',
      title: 'Ship the settlement reconciler',
      url: 'https://example.test/issues/101',
      open: true,
      priority: 1,
      provenance: { kind: 'matched-query', index: 1, label: 'label:P1' },
    },
    {
      key: '102',
      title: 'Backfill the ledger',
      url: 'https://example.test/issues/102',
      open: true,
      priority: 3,
      // Promoted because 101 depends on it: the one case where the rank and the
      // declared priority disagree, and the reader has to be told why.
      provenance: { kind: 'promotion', notation: 'P3 -> 0', promotedBy: ['101'] },
    },
    {
      key: '103',
      title: 'Split the invoice writer',
      open: true,
      priority: 2,
      provenance: { kind: 'declared-tier', priority: 2 },
    },
    {
      key: '104',
      title: 'Split the invoice reader',
      open: true,
      priority: 2,
      provenance: { kind: 'declared-tier', priority: 2 },
    },
    {
      key: '105',
      title: 'Rework the retry budget',
      open: true,
      priority: 2,
      provenance: { kind: 'declared-tier', priority: 2 },
    },
    {
      key: '106',
      title: 'Rework the retry budget, again',
      open: true,
      priority: 2,
    },
    {
      key: '107',
      title: 'Audit the invoice pipeline',
      open: false,
      priority: 1,
    },
    {
      key: 'other/repo#7',
      title: 'Publish the rate table',
      url: 'https://example.test/other/7',
      open: true,
      priority: 1,
    },
    {
      key: '110',
      title: 'Tidy the changelog',
      open: true,
      priority: 3,
      provenance: { kind: 'declared-tier', priority: 3 },
    },
  ],
  edges: [
    { field: 'blocked-by', from: '101', to: '102' },
    { field: 'blocked-by', from: '105', to: 'other/repo#7' },
    { field: 'together-with', from: '103', to: '104' },
    { field: 'serialize-with', from: '103', to: '105' },
    { field: 'duplicate-of', from: '106', to: '105' },
    { field: 'decomposed-from', from: '103', to: '107' },
    { field: 'decomposed-from', from: '104', to: '107' },
    { field: 'decomposed-from', from: '102', to: '101' },
  ],
  order: {
    slots: [
      { rank: 1, lead: '102', members: ['102'], ready: true, holds: [] },
      {
        rank: null,
        lead: '101',
        members: ['101'],
        ready: false,
        holds: [{ family: 'graph', reason: 'blocked by 102, which is open' }],
      },
      {
        rank: 2,
        lead: '103',
        members: ['103', '104'],
        ready: true,
        holds: [],
        readyAfterRank: 1,
      },
      {
        rank: null,
        lead: '105',
        members: ['105'],
        ready: false,
        holds: [{ family: 'tracker', reason: 'claimed by another run' }],
      },
    ],
    excluded: [{ key: '106', canonical: '105', reason: 'duplicate-of' }],
  },
  cycles: [],
};

/**
 * The fixture WITH every host fact the port carries.
 *
 * A second document rather than fields on the first, because the first is the
 * pin that a host supplying nothing renders exactly what shipped before the
 * port existed — and a fixture carrying a caveat could not prove an absence.
 * Everything the host-facts markup has to draw is reachable from here: the
 * summary line with a cap, a fresh stamp with its refresh control, one running
 * job, a labelled tracker hold, a preview-only row and a disagreement row.
 */
export const hostedFixtureDocument: ViewerDocument = {
  ...fixtureDocument,
  issues: fixtureDocument.issues.map((issue) => {
    if (issue.key === '103') {
      return {
        ...issue,
        previewOnly: { note: "query 5 (involves:@me) can't be evaluated locally yet — ranked by the unlabeled tail instead" },
      };
    }
    if (issue.key === '110') {
      return {
        ...issue,
        disagreement: { used: 'label:P3 (your mapping)', ignored: { carrier: 'frontmatter', value: 'priority: 1' } },
      };
    }
    return issue;
  }),
  order: {
    ...fixtureDocument.order,
    slots: fixtureDocument.order.slots.map((slot) =>
      slot.lead === '105'
        ? { ...slot, holds: [{ family: 'tracker' as const, reason: 'claimed by another run', label: 'claimed' }] }
        : slot,
    ),
  },
  host: {
    concurrencyCap: 2,
    counts: { ranked: 2, readyNow: 2, held: 2 },
    running: [{ key: '110', phase: 'Review', elapsed: '12m' }],
    freshness: { asOf: '14:32', age: '2m ago', stale: false, refresh: 'refresh' },
  },
};

/**
 * §16a, both of `RULINGS.md` §1's arms, in one document.
 *
 * `#3` is rank 1. The unit `{1, 2}` waits on it and is **held at rank 2** —
 * the arm where the blocker is inside the previewed order, which the model
 * could not express before #208. `#4` waits on something this order does not
 * carry, so it has no rank and names the position it WOULD have taken.
 *
 * ITS JOB IS THE ACCESSIBLE NAMES. Every surface that phrases "where does this
 * sit" used to read held from `rank === null`, which this document is the
 * counterexample to: slot two has a rank AND is held, and any label that
 * infers one from the other gets it wrong here and nowhere else.
 */
export const heldButRankedDocument: ViewerDocument = {
  issues: [
    { key: '1', title: 'Lead', open: true, priority: 2 },
    { key: '2', title: 'Partner', open: true, priority: 2 },
    { key: '3', title: 'Blocker', open: true, priority: 2 },
    { key: '4', title: 'Waiting on elsewhere', open: true, priority: 2 },
  ],
  edges: [
    { field: 'together-with', from: '1', to: '2' },
    { field: 'blocked-by', from: '2', to: '3' },
  ],
  order: {
    slots: [
      { rank: 1, lead: '3', members: ['3'], ready: true, holds: [] },
      {
        rank: 2,
        lead: '1',
        members: ['1', '2'],
        ready: false,
        holds: [{ family: 'graph', reason: 'blocked by 3, which is open' }],
      },
      {
        rank: null,
        wouldBeRank: 3,
        lead: '4',
        members: ['4'],
        ready: false,
        holds: [{ family: 'graph', reason: 'blocked by 99, which is not in this order' }],
      },
    ],
    excluded: [],
  },
  cycles: [],
};

/**
 * A together unit that the tracker holds — so its lead gets no rail row and the
 * canvas owns its tab stop, which is the one shape where the enclosure and the
 * node group compete for the same key.
 */
export const heldTogetherDocument: ViewerDocument = {
  issues: [
    { key: '1', title: 'Lead', open: true, priority: 2 },
    { key: '2', title: 'Partner', open: true, priority: 2 },
    { key: '3', title: 'Blocker', open: true, priority: 2 },
  ],
  edges: [
    { field: 'together-with', from: '1', to: '2' },
    { field: 'blocked-by', from: '2', to: '3' },
  ],
  order: {
    slots: [
      {
        rank: null,
        lead: '1',
        members: ['1', '2'],
        ready: false,
        // A GRAPH HOLD, because what holds this unit is its PARTNER's
        // `blocked-by` and that is the whole point of the fixture. As a tracker
        // hold the unit earned no rank at all, so it left the spine and the
        // footer drew it as one line — and the assertions about a unit's badges
        // and its enclosure had nothing to stand on.
        holds: [{ family: 'graph', reason: 'blocked by 3, which is open' }],
      },
    ],
    excluded: [],
  },
  cycles: [],
};

/**
 * ONE outside card related to TWO spine slots — the shape where a node's single
 * neighbour-per-side cannot point back to both, so only a pair whose reverse
 * survives may be published.
 */
export const sharedOutsideDocument: ViewerDocument = {
  issues: [
    { key: 'a', title: 'First', open: true, priority: 2 },
    { key: 'b', title: 'Second', open: true, priority: 2 },
    { key: 'g', title: 'Shared blocker', open: true, priority: 1 },
  ],
  edges: [
    { field: 'blocked-by', from: 'a', to: 'g' },
    { field: 'blocked-by', from: 'b', to: 'g' },
  ],
  order: {
    slots: [
      { rank: 1, lead: 'a', members: ['a'], ready: true, holds: [] },
      { rank: 2, lead: 'b', members: ['b'], ready: true, holds: [] },
    ],
    excluded: [],
  },
  cycles: [],
};

/**
 * A hand-built document that names one issue in TWO positions — a slot AND an
 * exclusion — and another twice in `excluded`. Both publish a key more than
 * once, which strands everything after the first occurrence.
 */
export const doublePlacedDocument: ViewerDocument = {
  issues: [
    { key: 'x', title: 'Placed and excluded', open: true, priority: 2 },
    { key: 'y', title: 'Excluded twice', open: true, priority: 2 },
    { key: 'z', title: 'Canonical', open: true, priority: 1 },
  ],
  edges: [{ field: 'duplicate-of', from: 'y', to: 'z' }],
  order: {
    slots: [
      { rank: 1, lead: 'z', members: ['z'], ready: true, holds: [] },
      { rank: 2, lead: 'x', members: ['x'], ready: true, holds: [] },
    ],
    excluded: [
      { key: 'x', canonical: 'z', reason: 'duplicate-of' },
      { key: 'y', canonical: 'z', reason: 'duplicate-of' },
      { key: 'y', canonical: 'z', reason: 'duplicate-of' },
    ],
  },
  cycles: [],
};

/** A document whose graph deliberately exceeds a budget, for the refusal path. */
export function crowdedDocument(nodeCount: number): ViewerDocument {
  const issues = Array.from({ length: nodeCount }, (_, index) => ({
    key: String(index + 1),
    title: `Issue ${String(index + 1)}`,
    open: true,
    priority: 2,
  }));
  // A chain, so every node is on an edge and therefore gets a box — the
  // refusal is about how many nodes the canvas would have to draw, so the
  // fixture has to actually produce that many.
  const edges = issues.slice(1).map((issue, index) => ({
    field: 'blocked-by' as const,
    from: issue.key,
    to: String(index + 1),
  }));
  return { issues, edges, order: { slots: [], excluded: [] }, cycles: [] };
}

/**
 * One hub blocked by `count` others, every issue ranked, for the badge budget.
 *
 * The hub also carries one `decomposed-from`, declared FIRST so that a cut in
 * declaration order would keep it and a cut in the format's field order —
 * `blocked-by` before `decomposed-from` — drops it. Declared last it would be
 * dropped by either rule and the assertion could not tell them apart.
 */
export function denseRowDocument(count: number): ViewerDocument {
  const others = Array.from({ length: count }, (_, index) => String(index + 1));
  const issues = [
    { key: 'hub', title: 'The hub', open: true, priority: 1 },
    ...others.map((key) => ({ key, title: `Issue ${key}`, open: true, priority: 2 })),
  ];
  const edges = [
    { field: 'decomposed-from' as const, from: 'hub', to: '1' },
    ...others.map((key) => ({ field: 'blocked-by' as const, from: 'hub', to: key })),
  ];
  const slots = [
    { rank: 1, lead: 'hub', members: ['hub'], ready: true, holds: [] },
    ...others.map((key, index) => ({ rank: index + 2, lead: key, members: [key], ready: true, holds: [] })),
  ];
  return { issues, edges, order: { slots, excluded: [] }, cycles: [] };
}

/**
 * `denseRowDocument`, with the hub made a together unit of two.
 *
 * The partner declares the unit edge and one `blocked-by` of its own, so the
 * row's key set is two keys and the intra-unit edge sits in BOTH members'
 * `edgesOf` entries. That is the shape where counting before the dedupe would
 * report the one edge as two omissions.
 */
export function denseUnitDocument(count: number): ViewerDocument {
  const base = denseRowDocument(count);
  const [hubSlot, ...rest] = base.order.slots;
  return {
    issues: [...base.issues, { key: 'partner', title: 'The partner', open: true, priority: 1 }],
    edges: [
      ...base.edges,
      { field: 'together-with' as const, from: 'partner', to: 'hub' },
      { field: 'blocked-by' as const, from: 'partner', to: '1' },
    ],
    order: {
      slots: [{ ...(hubSlot as ViewerSlotLike), members: ['hub', 'partner'] }, ...rest],
      excluded: [],
    },
    cycles: [],
  };
}

type ViewerSlotLike = ViewerDocument['order']['slots'][number];

/**
 * Two together units whose members' neighbours differ from their leads'.
 *
 * Unit 11·12 and unit 21·22. The member 12 is blocked by 31 and the lead 11
 * serializes with 33; the member 22 is blocked by 32. So a set of members keeps
 * 31 and 32 and recedes 33, while the same set moved onto its leads would keep
 * 33 and recede 31 and 32 — the shape that tells "the set as given" from "the
 * lead-substituted set" apart. 34 touches nothing.
 */
export const twoUnitDocument: ViewerDocument = {
  issues: [
    { key: '11', title: 'Unit A lead', open: true, priority: 2 },
    { key: '12', title: 'Unit A member', open: true, priority: 2 },
    { key: '21', title: 'Unit B lead', open: true, priority: 2 },
    { key: '22', title: 'Unit B member', open: true, priority: 2 },
    { key: '31', title: 'Blocks the A member', open: true, priority: 1 },
    { key: '32', title: 'Blocks the B member', open: true, priority: 1 },
    { key: '33', title: 'Serializes with the A lead', open: true, priority: 3 },
    { key: '34', title: 'Touches nothing', open: true, priority: 3 },
  ],
  edges: [
    { field: 'together-with', from: '11', to: '12' },
    { field: 'together-with', from: '21', to: '22' },
    { field: 'blocked-by', from: '12', to: '31' },
    { field: 'blocked-by', from: '22', to: '32' },
    { field: 'serialize-with', from: '11', to: '33' },
  ],
  order: {
    slots: [
      { rank: 1, lead: '31', members: ['31'], ready: true, holds: [] },
      { rank: 2, lead: '32', members: ['32'], ready: true, holds: [] },
      {
        rank: 3,
        lead: '11',
        members: ['11', '12'],
        ready: false,
        holds: [{ family: 'graph', reason: 'blocked by 31, which is open' }],
      },
      {
        rank: 4,
        lead: '21',
        members: ['21', '22'],
        ready: false,
        holds: [{ family: 'graph', reason: 'blocked by 32, which is open' }],
      },
      { rank: 5, lead: '33', members: ['33'], ready: true, holds: [] },
      { rank: 6, lead: '34', members: ['34'], ready: true, holds: [] },
    ],
    excluded: [],
  },
  cycles: [],
};
