/**
 * The seeded backlog.
 *
 * Two layers, and they answer different questions.
 *
 * THE COMP (#455–#602) is the scenario the design's §16 frames were drawn
 * against, row for row: the same issues, numbers, priorities, relationships and
 * holds as `Descant Dashboard.dc.html` §16a and §16b in the design kit. It is
 * the LANDING STATE, because fidelity to a frame can only be judged against the
 * frame's own scenario — beside a generic backlog every difference is arguable,
 * and beside the comp "does this match" is a glance. It is also the coverage
 * seed: every edge type, both hold families, all three readiness stations and
 * all three rank-provenance forms are reachable in it without the visitor
 * editing anything first. `order.test.ts` and `source.test.ts` pin that
 * coverage, and `seed.test.ts` pins the frames' rows.
 *
 * THE DENSE SEED (#100 onward) is generated, deterministically, so the page is
 * a sandbox for the packages at the size they are built for rather than a toy.
 * The editor's canvas refuses past `GRAPH_NODE_BUDGET` and lists components as
 * capsules; the rail is windowed; the audit has a cycle, a dead duplicate and a
 * stale blocker to find. None of that is reachable from fifteen issues, and a
 * defect that only shows at three hundred is exactly the kind an embedding host
 * would otherwise be the first to meet. It LOADS ON DEMAND — the first paint
 * used to be the stress test, which is the wrong front door — and
 * `seed.test.ts` pins what it has to contain for those surfaces to be
 * exercised.
 *
 * TWO OF THE FIVE EDGE TYPES HAVE NEVER BEEN USED IN ANGER. Across the backlog
 * this specification was written against there are zero `together-with` and
 * zero `duplicate-of` declarations, so this seed is the first place either is
 * exercised at all — treat what it renders as a real test of them rather than
 * as decoration.
 *
 * References are numbered the way a tracker numbers them. The dense layer's
 * BASE RANKING reads as §6.4's "newest first"; the comp's is the frames' own
 * pick order, written down (`COMP_ORDER`). Both are host inputs to
 * `@issuegraph/derive`, which takes a tracker's own ordering and never computes
 * one — see `order.ts`.
 */

import type { Priority } from '@issuegraph/core';
import type { EdgeKind, GraphDocument, IssueRef, StoredEdge, StoredIssue } from '@issuegraph/store';
import { makeEdge } from '@issuegraph/store';
import type { Adoption } from '@issuegraph/viewer';

import type { IssueCaveats, RunningWork } from './host.ts';
import { type BaseRanking, type ExecutorHold, rankedFirst } from './order.ts';

/**
 * The §16a rows, in the frames' own order, top to bottom.
 *
 * Every title, number and priority is read off the frame — the frame is the
 * specification and this file is not a paraphrase of it. Where the frame draws
 * a state this host cannot express, the nearest host input is used and the
 * gap is named in `demo/README.md` rather than papered over here.
 */
const compIssues: readonly StoredIssue[] = [
  // The frame's `now` row: a worker has it, "Review · 12m". An ACTIVE claim in
  // the hold table (so the graph excludes it) AND the scenario's running job
  // (so the viewer draws it above the order, not in the footer). No priority,
  // because the frame draws none on it — nor on any footer row.
  { ref: '499', title: 'Fix flaky auth integration test', state: 'open' },
  // Rank 1, `P3 → 0`: declared P3, promoted by the P0 it blocks. `✓ verified`
  // in the frame; the store carries no evidence field, so that chip is not
  // drawn — a package gap, not a seed one.
  { ref: '488', title: 'Extract session store adapter', state: 'open', priority: 3 },
  // Rank 2: one unit of two P0s, blocked by #488 — "ready once #488 closes".
  { ref: '512', title: 'Token refresh drops the session on 401', state: 'open', priority: 0 },
  { ref: '514', title: 'Add refresh-token rotation', state: 'open', priority: 0 },
  // Ranks 3 and 4: a serialize group of three, nobody claimed, so both are
  // ready and the concurrency cap decides who goes first.
  { ref: '501', title: 'Rate-limit backoff on the poller', state: 'open', priority: 1 },
  { ref: '503', title: 'Poller: jittered retry window', state: 'open', priority: 1 },
  // `—`, would be rank 4: a graph-derived hold, inline, blocked by an open
  // issue this order never reaches — #602, which the host holds ineligible, so
  // it is outside the previewed order and #530's own rank is withheld
  // (`RULINGS.md` §1).
  //
  // §16a SAYS TWO THINGS ABOUT THIS ROW THAT CANNOT BOTH HOLD, and this seed
  // follows the number. The frame DRAWS the row below #503 at rank 4 and above
  // #520 at rank 5; from that position the rank it would take is 5, because a
  // would-be rank is one past the last rank issued and consumes nothing. The
  // frame PRINTS 4, and #208 explains it as "#530 is P1, and arriving among the
  // P1s it lands at 4 and pushes #503 to 5" — which describes the row sitting
  // ABOVE #503.
  //
  // THE NUMBER IS THE SPECIFIED OUTPUT; THE DRAW ORDER IS AN INPUT WE CHOOSE.
  // A would-be rank is DERIVED, so the arithmetic is not ours to bend — 5 is
  // the right answer for the frame's row position, and 4 is the right answer
  // for the position #208 describes. What is adjustable is which position this
  // host puts the row in, and that is `COMP_ORDER`, where #530 is now listed
  // above #503. The derivation is unchanged either way; this moves the seed,
  // not the rule.
  { ref: '530', title: 'Session cookie SameSite fix', state: 'open', priority: 1 },
  // Rank 5: no declared priority, so the spec's default tier (§4.3.5).
  { ref: '520', title: 'Audit log pagination', state: 'open' },
  // Rank 6: the frame ranks this by the unlabeled tail because its ordered
  // query (`involves:@me`) cannot be evaluated locally. This host has no
  // ordered queries, so it is undeclared and placed last by `COMP_ORDER`.
  { ref: '487', title: 'Copy tweaks on the settings page', state: 'open' },
  // The serialize group's THIRD member. The frame says "group of 3" and draws
  // only #501 and #503; §16b says "19 more ranked · scroll", so the third sits
  // below the drawn rows. Groups are computed, never written down (§6.1), so a
  // count of three needs a third issue to exist. P3 so it ranks last, below
  // the two default-tier rows the frame does draw.
  { ref: '505', title: 'Poller: coalesce overlapping polls', state: 'open', priority: 3 },
  // The footer group, "held by the runner, not the graph".
  { ref: '533', title: 'Retry storm on webhook replay', state: 'open' },
  { ref: '541', title: 'Decide on cookie domain strategy', state: 'open' },
  // The one duplicate: excluded from the order, canonical still open.
  { ref: '455', title: 'Login expires randomly', state: 'open' },
  // The "open · not eligible" card beside the order: the blocker that explains #530's
  // hold, outside the order because no pick-order query reaches it.
  { ref: '602', title: 'Vendor SDK upgrade v3', state: 'open' },
  // The "closed · split origin" card beside the order.
  { ref: '470', title: 'Add usage-based billing', state: 'closed' },
];

const compEdges: readonly StoredEdge[] = [
  // blocked-by ⊘ — strict and directed. The unit waits on #488, which is what
  // promotes #488 to the unit's P0 (§6.3) and puts it at rank 1.
  makeEdge('blocked-by', '512', '488'),
  // ...and #530 waits on an open issue the order never works: inline, `—`.
  makeEdge('blocked-by', '530', '602'),

  // together-with ⧉ — ONE rank for two issues, ready as a unit or not at all.
  makeEdge('together-with', '514', '512'),

  // serialize-with ⇄ — symmetric, no order, exclusive; a writer joins by
  // pointing at any one member (§4.3.4), so the group of three is two edges.
  makeEdge('serialize-with', '503', '501'),
  makeEdge('serialize-with', '505', '501'),

  // duplicate-of ≡ — never worked; the frame's "≡ 1 duplicate" on the unit.
  makeEdge('duplicate-of', '455', '512'),

  // decomposed-from ⑃ — provenance only, to a CLOSED origin: "⑃ from #470".
  makeEdge('decomposed-from', '488', '470'),
];

/**
 * §16a's own order, top to bottom, then the rest of the frame.
 *
 * A product's ordered queries produce a complete ranking before the
 * relationship layer touches it, and the frames were drawn against one this
 * host cannot run. So the order the frames show is written down and handed to
 * the derivation as the host's own `ORDER BY`: within a tier the derivation
 * sorts by this position, which is what keeps #488 — promoted into the unit's
 * tier — at rank 1 ahead of the unit, and #520 ahead of #487 in the default
 * tier. The derivation still decides everything a base ranking cannot: the
 * promotion itself, the unit's single slot, and the two holds. `seed.test.ts`
 * pins that it lands on the frames' ranks.
 *
 * #530 IS LISTED ABOVE #503, WHERE THE FRAME DRAWS IT BELOW. §16a prints two
 * things about that row that cannot both hold — see the note on #530 itself —
 * and the NUMBER is the one this host follows, because the number is the frame's
 * specified OUTPUT and the draw order is an input we get to choose. Listed here
 * rather than anywhere else for that reason: a base ranking is the host's own
 * `ORDER BY`, so moving a row inside its tier is an ordinary host decision that
 * asks nothing of the derivation.
 */
export const COMP_ORDER: readonly IssueRef[] = Object.freeze([
  '488', '512', '514', '501', '530', '503', '520', '487', '505',
  '499', '533', '541', '602', '455', '470',
]);

/**
 * A reference no seeded issue carries. §6.7: an unresolvable `blocked-by` is
 * treated as BLOCKING, because unknown state is not "closed", and reading it
 * as closed would start work whose dependency nobody can see. The dense layer
 * ships one so the `unresolvable` chip stays reachable on the page.
 */
export const UNRESOLVABLE_REF: IssueRef = '404';

/**
 * The first reference the dense layer uses; it runs upward from here past
 * three hundred. The comp's numbers are the frames' own (#455–#602) and sit
 * above that range, so no reference is shared — `seed.test.ts` pins it.
 */
export const DENSE_FIRST_REF = 100;

/**
 * How many edge-free issues the dense layer carries.
 *
 * The majority, on purpose: the design's own sample was 248 of 312, and the
 * scale ladder's isolated chip exists because that is what a real backlog
 * looks like. They also make the rail longer than one window, so the
 * virtualised rail has something to virtualise.
 */
export const DENSE_ISOLATED_COUNT = 150;

/**
 * The size of the largest connected component.
 *
 * Above the viewer's `GRAPH_NODE_BUDGET` (60) on its own, so focusing it from
 * a capsule still refuses — the ladder's "the component you focused is itself
 * past this canvas's budget" arm, which no smaller seed can reach.
 */
export const DENSE_LARGEST_COMPONENT = 72;

// PLAIN PRODUCT WORK, NOT THIS CODEBASE'S OWN JARGON. The titles are fake
// issues a visitor reads on screen, and "Refuse the provenance walk" read as
// more spec leakage rather than as a backlog. Same counts as before, so the
// generator's sequence and every size it derives are unchanged.
const VERBS = [
  'Fix', 'Add', 'Update', 'Remove', 'Speed up', 'Clean up', 'Test', 'Document',
  'Rename', 'Log', 'Cache', 'Retry', 'Split', 'Move', 'Check', 'Improve',
] as const;

const OBJECTS = [
  'the login form', 'the signup email', 'the search box',
  'the billing page', 'the file upload', 'the audit log', 'the settings page',
  'the deploy script', 'the rate limiter', 'the webhook handler', 'the export button',
  'the invite flow', 'the session timeout', 'the push alerts', 'the job queue',
  'the release notes', 'the error page', 'the sidebar menu', 'the help center',
  'the color theme',
] as const;

/**
 * A tiny deterministic generator, so the seed is the same on every load and
 * in every test. `Math.random` would make the page a different document each
 * time, and a screenshot nobody can reproduce is not a bug report.
 */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** The four tiers, as the format's own type, so a generated priority is never a bare number. */
const TIERS: readonly Priority[] = [0, 1, 2, 3];

function pick<T>(next: () => number, from: readonly T[]): T {
  const chosen = from[Math.floor(next() * from.length)];
  if (chosen === undefined) throw new Error('pick from an empty list');
  return chosen;
}

interface Dense {
  readonly issues: StoredIssue[];
  readonly edges: StoredEdge[];
}

/** Allocates references in order, so the numbering reads like a tracker's. */
function allocator(dense: Dense, next: () => number): (title: string, options?: Partial<StoredIssue>) => string {
  let counter = DENSE_FIRST_REF;
  return (title, options = {}) => {
    const ref = String(counter);
    counter += 1;
    const priority = options.priority ?? pick(next, TIERS);
    dense.issues.push({ ref, title, state: options.state ?? 'open', priority, ...options });
    return ref;
  };
}

function edge(dense: Dense, kind: EdgeKind, from: string, to: string): void {
  dense.edges.push(makeEdge(kind, from, to));
}

function title(next: () => number): string {
  return `${pick(next, VERBS)} ${pick(next, OBJECTS)}`;
}

/**
 * The generated layer, fresh each call.
 *
 * Each block below is one thing a surface needs to be reachable, named in its
 * comment. The order the blocks run in is the order references are issued in,
 * which is why the largest component comes last: it is the newest work, so the
 * base ranking puts it first, and the rail's first window is where the refusal
 * and the capsules are most likely to be looked at.
 */
export function denseSeed(): GraphDocument {
  const next = lcg(0x1554);
  const dense: Dense = { issues: [], edges: [] };
  const issue = allocator(dense, next);

  // A decomposition tree under a CLOSED origin, three deep. The tree
  // projection's whole subject, and `decomposed-from` provenance that the
  // reader can resolve rather than diagnose.
  const origin = issue('Ship the grooming workspace', { state: 'closed', priority: 0 });
  const branches = ['the rail', 'the canvas', 'the inspector', 'the audit'].map((zone) =>
    issue(`Workspace: ${zone}`, { priority: 1 }),
  );
  for (const branch of branches) {
    edge(dense, 'decomposed-from', branch, origin);
    const leaves = [issue(title(next)), issue(title(next)), issue(title(next))];
    for (const leaf of leaves) edge(dense, 'decomposed-from', leaf, branch);
    // The leaves are worked in order, so the branch waits on its last leaf.
    edge(dense, 'blocked-by', leaves[1] ?? branch, leaves[0] ?? branch);
    edge(dense, 'blocked-by', leaves[2] ?? branch, leaves[1] ?? branch);
    edge(dense, 'blocked-by', branch, leaves[2] ?? branch);
  }

  // A long `blocked-by` chain with a P0 at the far end: effective priority
  // walks the whole chain (§6.3), so twenty rows carry a promotion.
  const chain = Array.from({ length: 20 }, (_, index) =>
    issue(title(next), { priority: index === 19 ? 0 : pick(next, [2, 3] as const) }),
  );
  for (let index = 19; index > 0; index -= 1) {
    edge(dense, 'blocked-by', chain[index] ?? '', chain[index - 1] ?? '');
  }

  // A serialize ring: five issues, one exclusive group, none claimed — so the
  // whole group is ready and the concurrency cap decides who goes first.
  const ring = Array.from({ length: 5 }, () => issue(title(next), { priority: 1 }));
  for (let index = 0; index < ring.length; index += 1) {
    edge(dense, 'serialize-with', ring[index] ?? '', ring[(index + 1) % ring.length] ?? '');
  }

  // Two `together-with` units of three. A unit is ONE slot with several
  // members, and the audit's row severity reads across members, not the lead.
  for (const unitIndex of [0, 1]) {
    const members = [issue(title(next)), issue(title(next)), issue(title(next))];
    edge(dense, 'together-with', members[1] ?? '', members[0] ?? '');
    edge(dense, 'together-with', members[2] ?? '', members[0] ?? '');
    if (unitIndex === 1) {
      // A `blocked-by` cycle running THROUGH a unit: the deadlock #43 records
      // as the one divergence between the old hand-rolled deriver and the
      // published one. Left in so the gap stays visible on the page.
      const outside = issue(title(next));
      edge(dense, 'blocked-by', outside, members[0] ?? '');
      edge(dense, 'blocked-by', members[2] ?? '', outside);
    }
  }

  // A transitive duplicate chain ending at a CLOSED canonical: both `a` and
  // `b` are dead references, and the audit has to resolve through `b` to say
  // so — the case the editor README names for `dead-duplicate-ref`.
  const canonical = issue('Choose one write path', { state: 'closed', priority: 1 });
  const middle = issue('Choose one write path (again)');
  const first = issue('Pick a write path');
  edge(dense, 'duplicate-of', first, middle);
  edge(dense, 'duplicate-of', middle, canonical);
  // And a LIVE duplicate: excluded from the order, canonical still open.
  const live = issue('Record the audit count');
  const liveCanonical = issue('Record the audit count once', { priority: 1 });
  edge(dense, 'duplicate-of', live, liveCanonical);

  // A STALE blocker — a `blocked-by` naming a closed issue — which satisfies
  // readiness and is bookkeeping the audit's fourth class exists to surface.
  const done = issue('Land the schema migration', { state: 'closed', priority: 1 });
  const after = issue('Backfill after the migration', { priority: 1 });
  edge(dense, 'blocked-by', after, done);

  // An UNRESOLVABLE reference, held as blocking (§6.7) and surfaced for
  // grooming rather than dropped — the one hold no picker can create.
  edge(dense, 'blocked-by', issue('Verify the release stamp', { priority: 2 }), UNRESOLVABLE_REF);

  // A plain three-cycle, so the cycle capsule flag and the audit's
  // `blocks-work` class both have a member. The comp ships no cycle — the
  // frames draw none — so this layer is where a visitor meets one.
  const cycle = [issue(title(next)), issue(title(next)), issue(title(next))];
  edge(dense, 'blocked-by', cycle[0] ?? '', cycle[1] ?? '');
  edge(dense, 'blocked-by', cycle[1] ?? '', cycle[2] ?? '');
  edge(dense, 'blocked-by', cycle[2] ?? '', cycle[0] ?? '');

  // The edge-free majority.
  for (let index = 0; index < DENSE_ISOLATED_COUNT; index += 1) issue(title(next));

  // The largest component: a layered DAG past the canvas budget on its own.
  // Layered rather than random so it is acyclic by construction — a cycle
  // here would be an accident, and the cycles above are deliberate.
  const layers: string[][] = [];
  let remaining = DENSE_LARGEST_COMPONENT;
  while (remaining > 0) {
    const width = Math.min(remaining, 6 + Math.floor(next() * 6));
    layers.push(Array.from({ length: width }, () => issue(title(next))));
    remaining -= width;
  }
  for (let depth = 1; depth < layers.length; depth += 1) {
    const above = layers[depth - 1] ?? [];
    for (const node of layers[depth] ?? []) {
      // Every node depends on at least one above it, so the layers form ONE
      // component rather than several.
      const links = 1 + Math.floor(next() * 2);
      for (let link = 0; link < links; link += 1) {
        const target = pick(next, above);
        if (!dense.edges.some((e) => e.kind === 'blocked-by' && e.from === node && e.to === target)) {
          edge(dense, 'blocked-by', node, target);
        }
      }
    }
  }

  return { issues: dense.issues, edges: dense.edges };
}

/** The comp alone — the §16a scenario, fresh each call so the reset button gets a clean one. */
export function compSeed(): GraphDocument {
  return { issues: [...compIssues], edges: [...compEdges] };
}

/** The big backlog — the comp with the dense layer beneath it. */
export function backlogSeed(): GraphDocument {
  const comp = compSeed();
  const dense = denseSeed();
  return { issues: [...comp.issues, ...dense.issues], edges: [...comp.edges, ...dense.edges] };
}

/**
 * §16h's day-one repository: forty-eight issues, real label variety, and not a
 * single `issuegraph:` block between them.
 *
 * FORTY-EIGHT IS THE DESIGN'S OWN NUMBER (`12 of 48 declare relationships`),
 * and it is also under `GRAPH_NODE_BUDGET`, so the graph draws the plain
 * sequence the tile promises rather than the capsule refusal it would draw for
 * a bigger one. A seed of three would have satisfied every assertion here and
 * proved nothing about the state a real repository lands in.
 *
 * NO EDGES AT ALL, which is the whole point: the order below is produced
 * ENTIRELY by the host's own configuration, and it still reads as a complete
 * order rather than as a rich view with its relationships missing.
 */
export const ADOPTION_SIZE = 48;

/** The mapped labels the rows rank by, and the ordered-query position of each. */
const ADOPTION_QUERIES: readonly { readonly label: string; readonly priority: Priority }[] = Object.freeze([
  { label: 'label:P0', priority: 0 },
  { label: 'label:P1', priority: 1 },
  { label: 'label:P2', priority: 2 },
  { label: 'label:P3', priority: 3 },
]);

/** The first reference in the zero-adoption layer. Numbered as a tracker numbers them. */
const ADOPTION_FIRST_REF = 700;

function adoptionRefs(): readonly IssueRef[] {
  return Array.from({ length: ADOPTION_SIZE }, (_, at) => String(ADOPTION_FIRST_REF + at));
}

export function adoptionSeed(): GraphDocument {
  const issues: StoredIssue[] = adoptionRefs().map((ref, at) => {
    const query = ADOPTION_QUERIES[at % ADOPTION_QUERIES.length] as { label: string; priority: Priority };
    return {
      ref,
      title: `${query.label.slice('label:'.length)} work item ${String(at + 1)}`,
      state: 'open',
      // THE MAPPED LABEL, NOT A FRONTMATTER DEFAULT. The spec's "absent means 2"
      // applies to the block's own `priority` field and never overrides a host's
      // label mapping — so a panel that flattened these to P2 would be reading a
      // default where no default applies, which is the trap §16h names.
      priority: query.priority,
    };
  });
  return { issues, edges: [] };
}

/**
 * Which ordered query matched each zero-adoption row.
 *
 * The engine's own answer, stated the way this host states everything else it
 * knows about its rows — see `IssueCaveats.matchedQuery` for why it is recorded
 * rather than derived from a ranking that does not carry it.
 */
function adoptionCaveats(): ReadonlyMap<IssueRef, IssueCaveats> {
  return new Map(
    adoptionRefs().map((ref, at) => {
      const index = (at % ADOPTION_QUERIES.length) + 1;
      const query = ADOPTION_QUERIES[at % ADOPTION_QUERIES.length] as { label: string };
      return [ref, { matchedQuery: { index, label: query.label } }];
    }),
  );
}

/**
 * §16h's one quiet line, and the header count for the partial case.
 *
 * THE SENTENCE IS THIS HOST'S. It names a pick order, which is this host's own
 * configuration and a word `@issuegraph/viewer` has never heard — and the
 * design asks for one line rather than a block, so one line is what it is.
 */
const adoptionNote = Object.freeze({
  text: 'No issue has relationships yet, so the order comes from your queries alone.',
  link: Object.freeze({ text: 'What relationships add ↗', href: 'https://issuegraph.org/' }),
  dismiss: 'Dismiss',
});

/**
 * How many of a document's issues DECLARE a relationship, over its whole size.
 *
 * MEASURED FROM THE DOCUMENT BEING DRAWN, never written down beside it. A count
 * typed by hand is a second statement of something the document already knows,
 * free to drift from it the moment an issue gains an edge — and a header chip
 * disagreeing with the rows beneath it is exactly the ambiguity §16h's count
 * exists to remove, arriving from the other direction.
 *
 * CARRIERS ONLY — `edge.from`. `StoredEdge` keeps its pair directed even for
 * the symmetric kinds precisely so the issue that CARRIES the frontmatter field
 * stays known (`model.ts`: "a symmetric edge is still *written* on one issue
 * pointing at another"). A target declares nothing; counting both ends roughly
 * doubles the figure and credits adoption to issues with no block at all.
 */
function adoptionCountsOf(document: GraphDocument): { declaring: number; total: number } {
  const declaring = new Set<IssueRef>();
  for (const edge of document.edges) declaring.add(edge.from);
  return { declaring: declaring.size, total: document.issues.length };
}

/**
 * What a scenario says about adoption, resolved against the document on screen.
 *
 * THE SENTENCE IS RECORDED; WHETHER IT IS STILL TRUE IS MEASURED. Its wording
 * names this host's own configuration and nothing can derive it — but it also
 * makes a claim about the document ("no issue here declares relationships"),
 * and the store lets a visitor falsify that claim by adding one. So the note is
 * carried only while its own predicate holds, from the same measurement the
 * count comes from: a line asserting what the rows beneath it disprove is worse
 * than no line at all.
 *
 * The same rule the count already follows, and the last member of the class
 * this file kept meeting one at a time — a fact written down beside a document
 * it describes, never re-read against it.
 */
export function adoptionFor(
  scenario: Scenario,
  document: GraphDocument,
  noteDismissed: boolean,
): Adoption | undefined {
  const measured = adoptionCountsOf(document);
  const counts = scenario.adoption?.counted === true ? measured : undefined;
  const note = noteDismissed || measured.declaring > 0 ? undefined : scenario.adoption?.note;
  if (counts === undefined && note === undefined) return undefined;
  return {
    ...(counts === undefined ? {} : { counts }),
    ...(note === undefined ? {} : { note }),
  };
}

/**
 * The executor's own holds (§6.8) — the second hold family — as the frames
 * draw them: the `now` row, and the footer group "held by the runner, not the
 * graph".
 *
 * They live here rather than on the issues because the format never learns why
 * an executor declines ready work: hold semantics MUST NOT be encoded as format
 * fields. A host knows its own holds, and this table is the host's. The dense
 * layer declares none, so the backlog scenario shares this table.
 */
export function compHolds(): readonly ExecutorHold[] {
  return [
    // ACTIVE: a worker is running these right now, so a serialize group of
    // theirs would be excluded (§6.2 rule 4). Neither is in one.
    { ref: '499', label: 'working', detail: 'a worker has this issue: Review · 12m', active: true },
    // THE BOARD'S CASE FOR A REASON TAG (#296): "Claimed", "Parked", "Not eligible".
    { ref: '533', label: 'Claimed', detail: 'Another worker already has it.', active: true },
    // NOT active: parked work is not running, so it excludes nobody. Reading
    // every hold as a claim is what held a serialize group over an issue that
    // nothing was working.
    { ref: '541', label: 'Parked', detail: 'Waiting on a decision from a person.' },
    // Not a runner hold but the host's own knowledge all the same: the frame's
    // "open · not eligible" is an issue no pick-order query reaches, so it is
    // outside the order while its blocked-by still holds #530 in place.
    { ref: '602', label: 'Not eligible', detail: 'No priority search matches it, so it never comes up.' },
  ];
}

/** The documents the page can hold, by name. */
export const SCENARIO_NAMES = Object.freeze(['comp', 'backlog', 'adoption'] as const);
export type ScenarioName = (typeof SCENARIO_NAMES)[number];

/**
 * One state the page can load: a document, the host inputs that go with it,
 * and a phrase for the control that loads it.
 *
 * The document is a thunk because the store mutates what it is handed and the
 * reset button wants a clean one; the holds and the ranking are values, since
 * nothing writes to either.
 */
export interface Scenario {
  /**
   * The control's label — host chrome, so the page's own words.
   *
   * PLAIN ENGLISH, NOT THE DESIGN'S FILING REFERENCE. The page is the front
   * door; a button reading "the §16 comp" asks a first-time visitor to know
   * which section of a specification they have not read. The KEY is unchanged
   * (`comp`, `backlog`, `adoption`) and is what the tests and every
   * `data-ig-value` key off, so the wording moves without the table moving.
   */
  readonly label: string;
  readonly document: () => GraphDocument;
  readonly holds: readonly ExecutorHold[];
  readonly ranking: BaseRanking;
  /** The frame's `now` row — the runner's job, a host fact the graph cannot derive. */
  readonly running?: RunningWork;
  /** What the host's engine knows about its own rows: a fallback ranking, two signals disagreeing. */
  readonly caveats: ReadonlyMap<IssueRef, IssueCaveats>;
  /**
   * What this scenario says about adoption.
   *
   * WHICH HALF TO SUPPLY IS THE HOST'S CALL, which is why the port keeps the
   * two separate. The zero-adoption document supplies the footer line, because
   * there the cause is worth stating; the big backlog asks for the count,
   * because there the only question is how many — the one ambiguity §16h says
   * is worth removing.
   *
   * `counted` IS A REQUEST, NOT A NUMBER. The figure is measured from the
   * document at render time (`adoptionFor`); writing one down here would be a
   * second statement of something the document already answers.
   */
  readonly adoption?: {
    readonly counted?: boolean;
    readonly note?: Adoption['note'];
  };
}

/**
 * The comp's base ranking, and the backlog's.
 *
 * One function serves both: the frames' rows keep their order at the top of
 * each tier, and the dense layer falls in behind them newest first — which is
 * the dense layer's own rule (`newestFirstRanking`), applied to what the comp
 * did not list.
 */
const compRanking: BaseRanking = rankedFirst(COMP_ORDER);

/** What the page lands on. The comp, by decision: the frames are the fidelity reference, so they are the front door. */
export const DEFAULT_SCENARIO: ScenarioName = 'comp';

/** The frame's `now` row: #499, "Review · 12m". */
const compRunning: RunningWork = { ref: '499', phase: 'Review', runningForMs: 12 * 60_000 };

/**
 * The frame's two engine caveats, in the frame's own words.
 *
 * #487 is the row the frame ranks by the unlabeled tail because its ordered
 * query cannot be evaluated locally (`◐ preview-only`). #501 is the §16h
 * reconciliation case: a mapped `label:P1` and a frontmatter `priority: 3`
 * that disagree, the label winning and the loser struck — the store carries
 * one priority, so the disagreement is stated here as the engine would.
 */
const compCaveats: ReadonlyMap<IssueRef, IssueCaveats> = new Map<IssueRef, IssueCaveats>([
  [
    '487',
    {
      previewOnly: {
        note: 'Query 5 (involves:@me) cannot run here yet, so this is placed with the unlabeled issues for now.',
      },
    },
  ],
  [
    '501',
    {
      disagreement: {
        used: 'the P1 label',
        ignored: { carrier: 'the issue body', value: 'priority: 3' },
      },
    },
  ],
]);

export const SCENARIOS: Readonly<Record<ScenarioName, Scenario>> = Object.freeze({
  comp: {
    label: 'Sample',
    document: compSeed,
    holds: compHolds(),
    ranking: compRanking,
    running: compRunning,
    caveats: compCaveats,
    // NO ADOPTION FACT ON THE COMP, deliberately. This is the scenario the §16a
    // and §16b fidelity panels are drawn from, and neither frame draws an
    // adoption chip — a fourth chip in that header would make the comparison
    // surface disagree with the thing it exists to be compared against.
  },
  backlog: {
    label: 'Big',
    document: backlogSeed,
    holds: compHolds(),
    ranking: compRanking,
    running: compRunning,
    caveats: compCaveats,
    // PARTIAL ADOPTION NEEDS NO SPECIAL MODE and no document of its own — this
    // backlog already declares relationships on some of its issues and not
    // others, which is exactly the case. The header states the count once so a
    // reader can tell "no edges shown" from "no edges declared".
    adoption: { counted: true },
  },
  adoption: {
    label: 'New repo',
    document: adoptionSeed,
    // NO HOLDS AND NO RUNNING JOB. The state must read complete and calm, and
    // every affordance it draws has to be a real one — a footer group with
    // nothing in it is the "empty slot" §16h forbids.
    holds: [],
    ranking: rankedFirst(adoptionRefs()),
    caveats: adoptionCaveats(),
    adoption: { note: adoptionNote },
  },
});
