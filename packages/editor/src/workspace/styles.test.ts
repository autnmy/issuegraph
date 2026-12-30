import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  METRIC_TOKENS,
  THEME_TOKENS,
  defaultTheme,
  renderViewer,
  viewerStylesheet,
} from '@issuegraph/viewer';

import { diffOrder } from '@issuegraph/store';
import { JSDOM } from 'jsdom';

import { auditStylesheet } from '../audit/styles.ts';
import { AUDIT_SEVERITY_ATTRIBUTE } from '../audit/surface.ts';
import { planBatch } from '../firstpass/batch.ts';
import { firstPassStylesheet } from '../firstpass/styles.ts';
import { edgeOverlayStylesheet } from '../overlay/styles.ts';
import { pickerStylesheet } from '../picker/styles.ts';
import { INITIAL_SCALE_STATE } from '../scale/commands.ts';
import { mountStylesheet } from './chrome.ts';
import { ZONES, renderWorkspace } from './render.ts';
import { reevaluateStylesheet } from '../reevaluate/styles.ts';
import { renderScaleLadder } from '../scale/render.ts';
import { scaleLadderStylesheet } from '../scale/styles.ts';
import { GRAPH_FOLDS_BELOW, ZONES_FIT, ZONE_WIDTHS, workspaceStylesheet } from './styles.ts';
import {
  ISSUE_NUMBER_BASE,
  ISSUE_NUMBER_TYPE,
  MONO_BACK,
  SMALL_TYPE,
  VIEWER_COUNTS,
  VIEWER_LINES,
  VIEWER_SMALL,
  baseRule,
  countTypeMisses,
  declaredOn,
  regressionsOf,
  typeMisses,
} from '../testing/counts.ts';
import { WORKSPACE_WORDS, backlogOf, keysOf } from '../testing/workspace.ts';
import {
  WORDS as CHANGE_WORDS,
  HELD_RAIL_GREY,
  editOf,
  heldRuleDeclarations,
  orderOf,
} from '../testing/reevaluate.ts';

/**
 * Every `calc(...)` body in the sheet, matched on BALANCED parentheses.
 *
 * Not a regular expression: a depth-limited pattern is the shape that fails
 * OPEN. The first version here allowed one level of nesting, which was enough
 * for `calc(var(--a) * 40)` and not for
 * `calc((var(--a) + var(--b)) * var(--c))` — so the moment the spacer grew a
 * grouped sum, the guard would have matched nothing at that site and reported
 * clean on the one expression it most needed to read.
 */
function calcExpressions(css: string): string[] {
  const found: string[] = [];
  for (let at = css.indexOf('calc('); at !== -1; at = css.indexOf('calc(', at + 1)) {
    const open = at + 'calc'.length;
    let depth = 0;
    for (let cursor = open; cursor < css.length; cursor += 1) {
      if (css[cursor] === '(') depth += 1;
      else if (css[cursor] === ')') {
        depth -= 1;
        if (depth === 0) {
          found.push(css.slice(open + 1, cursor));
          break;
        }
      }
    }
  }
  return found;
}

/**
 * One `@container` block's body, found by its condition text.
 *
 * MATCHED ON BALANCED BRACES rather than `[^}]*`, because a container block
 * holds whole rules and the first `}` inside it ends the first of them. A
 * depth-unaware pattern here would silently read one rule and report the rest
 * as absent, which is the shape of guard that passes by looking away.
 */
function containerBlock(css: string, condition: string): string {
  const at = css.indexOf(`@container ig-workspace (${condition})`);
  assert.notEqual(at, -1, `no container block for (${condition})`);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let cursor = open; cursor < css.length; cursor += 1) {
    if (css[cursor] === '{') depth += 1;
    else if (css[cursor] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, cursor);
    }
  }
  throw new Error(`unterminated container block for (${condition})`);
}

/**
 * §17k's three layouts, widest first, as their column tracks.
 *
 * READ OFF THE THREE CONDITIONS BY NAME, so a band that stops existing fails
 * here rather than quietly folding into the one beside it. The BASE
 * `.ig-workspace` rule is deliberately not one of them: it is the no-container
 * fallback a surface rendered without a mount gets, and it is not a §17k
 * layout.
 */
function layoutBands(css: string): { condition: string; tracks: string[] }[] {
  return [`width >= ${ZONES_FIT}px`, `width < ${ZONES_FIT}px`, `width < ${GRAPH_FOLDS_BELOW}px`].map((condition) => {
    const block = containerBlock(css, condition);
    // The base rule, alone or grouped with the selection's variant that a
    // narrower band has to answer on the same declaration (#313).
    const template = block.match(/(?:^|\n)\s*\.ig-workspace(?:,\s*\.ig-workspace\[[^\]]*\])?\s*\{[^}]*grid-template-columns:([^;]*);/);
    assert.ok(template !== null, `(${condition}) sets no column template`);
    return {
      condition,
      tracks: (template[1] ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== ''),
    };
  });
}

/** The stylesheet with its comments removed — a comment is not a declaration. */
function withoutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function classesIn(markup: string): string[] {
  return [...markup.matchAll(/class="([^"]+)"/g)].flatMap((match) => (match[1] ?? '').split(' '));
}

/**
 * Every state this surface renders, in one place.
 *
 * The states exclude each other — nothing is selected, or an issue is, or an
 * edge is; a slot is held or it is ready — so one render would leave most of
 * the stylesheet looking orphaned. Both sets below are derived from this SAME
 * list, which is what stops the two directions being wrong at once.
 */
const DOCUMENT = backlogOf(6, {
  held: ['i0005'],
  edges: [
    ['blocked-by', 'i0001', 'i0002'],
    ['duplicate-of', 'i0003', 'i0006'],
    ['serialize-with', 'i0001', 'i0003'],
    ['together-with', 'i0002', 'i0004'],
    ['decomposed-from', 'i0004', 'i0006'],
  ],
});

/**
 * The same backlog with one issue taken OUT of the order and excluded.
 *
 * Its own constant because BOTH directions of the accounting need it: the
 * workspace renders an `.ig-footer-row` only here, and layer 1's footer classes
 * are only `COMPOSED` from a document that has one. Built by removing the key
 * from the slots as well as adding the exclusion — an issue in both places is
 * ranked, so it draws as a slot and no footer row appears at all.
 */
const WITH_AN_EXCLUSION = {
  ...DOCUMENT,
  order: {
    slots: DOCUMENT.order.slots.filter((slot) => slot.lead !== 'i0006'),
    excluded: [{ key: 'i0006', reason: 'duplicate-of' as const, canonical: 'i0003' }],
  },
};

/**
 * §17a's rail footer words, local for the reason `rail-footer.test.ts` records:
 * putting `rail` on the shared fixture would suppress the ladder's isolated
 * chip and move two committed a11y baselines as a side effect.
 */
const RAIL_WORDS = { isolated: 'carrying no edges', show: 'reveal', hide: 'fold away' };

/**
 * One issue holding 13 relationships of one kind: a group folded past its
 * first five, and a selection dense enough for the legend's switch.
 */
const RELATED_HUB = backlogOf(14, {
  edges: keysOf(14)
    .slice(1)
    .map((key) => ['blocked-by', 'i0001', key] as const),
});

/**
 * One issue holding 61: past the graph's budget, where the Related groups
 * list stands in for the graph with its one line over it (#303).
 */
const PAST_BUDGET = backlogOf(62, {
  edges: keysOf(62)
    .slice(1)
    .map((key) => ['blocked-by', 'i0001', key] as const),
});

/** A confirmable batch over three of `DOCUMENT`'s issues (#249). */
const BATCH_SET = { kind: 'issues' as const, keys: ['i0002', 'i0003', 'i0004'] };
const BATCH_OUTCOME = planBatch({ anchor: 'i0002', members: ['i0003', 'i0004'], kind: 'serialize-with' });

const RENDERS = [
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS }),
  // THE BATCH INSPECTOR'S STEPS AND ITS NOTE (#249). Each is drawn only for a
  // selected set, a step of the ask, or a partial batch, so without these the
  // rules for them would read as orphaned.
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, selection: BATCH_SET }),
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, selection: BATCH_SET, batch: { step: 'target', query: 'i000', active: 0 } }),
  ...(BATCH_OUTCOME.ok
    ? [
        renderWorkspace(DOCUMENT, {
          words: WORKSPACE_WORDS,
          selection: BATCH_SET,
          batch: { step: 'confirm', offer: 'serialize', plan: BATCH_OUTCOME.plan },
        }),
      ]
    : []),
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, batchNote: { saved: 2, total: 3, owed: 1, refused: 0 } }),
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0005' } }),
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0001' } }),
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'edge', edgeId: 'blocked-by|i0001|i0002' },
  }),
  // A ROW THE ORDER EXCLUDES, which renders as an `.ig-footer-row` rather than
  // an `.ig-slot`. §17c can place a chip on one — an edit that turns an issue
  // into a duplicate takes it out of the order while its projection keeps it —
  // so without this render the rule that tints it looks orphaned, and the
  // earlier revision that named only `.ig-slot` went unnoticed.
  renderWorkspace(WITH_AN_EXCLUSION, { words: WORKSPACE_WORDS }),
  // §17c LIVE, on BOTH row shapes. Without a change and the vocabulary for it,
  // no summary, no dismiss control and no placed chip is emitted at all — so
  // every §17c rule in this sheet reads as orphaned in the accounting below,
  // and the rule that tints a footer row was added while nothing rendered one.
  renderWorkspace(WITH_AN_EXCLUSION, {
    words: { ...WORKSPACE_WORDS, change: CHANGE_WORDS },
    change: diffOrder(
      orderOf(['i0001', 'i0002', 'i0003', 'i0004', 'i0005', 'i0006']),
      orderOf(['i0002', 'i0001', 'i0003', 'i0004', 'i0005']),
      editOf(),
    ),
    orderStatus: 'held',
  }),
  // A WINDOW WITH ROWS ON BOTH SIDES OF IT. The spacers only render when the
  // window is narrower than the order, so without this render their rule looks
  // orphaned and the "no unstyled class" direction never sees them at all.
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, rail: { start: 2, count: 2 } }),
  // A HEADER WITH EVERY FACT THE HOST CAN STATE. Each member of §17a's header
  // is omitted when its fact is absent, so a render with no host facts leaves
  // all of them looking orphaned in the "no rule without a class" direction.
  renderWorkspace(
    {
      ...DOCUMENT,
      host: {
        identity: 'acme/widgets',
        firstPass: 'First pass',
        // THE TWO #135 MOVED UP FROM LAYER 1's PANEL HEADER. Both are drawn
        // here and nowhere else now, so without them on this render their
        // rules read as orphaned — the same reason the identity and the
        // first-pass entry are on it.
        adoption: { counts: { declaring: 64, total: 312 } },
        freshness: { asOf: '14:32', age: '2m ago', refresh: '↻' },
      },
    },
    { words: WORKSPACE_WORDS },
  ),
  // A HOLD THAT NAMES ITS HOLDER. The inspector draws the subject as a control
  // only when the host supplied one, so without this render its rule looks
  // orphaned in the "no rule without a class" direction.
  renderWorkspace(
    {
      ...DOCUMENT,
      order: {
        ...DOCUMENT.order,
        slots: DOCUMENT.order.slots.map((slot) =>
          slot.lead === 'i0005'
            ? {
                ...slot,
                holds: [
                  {
                    family: 'graph' as const,
                    reason: 'blocked-by i0006 is open',
                    code: 'blocked-by-open',
                    subject: 'i0006',
                  },
                ],
              }
            : slot,
        ),
      },
      cycles: [],
    },
    { words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0005' } },
  ),
  // AN ISSUE ON THE RECEIVING END OF TWO DIRECTED EDGES. `i0006` is the `to` of
  // the duplicate and the decomposition, so this is the only render that draws
  // the inbound marker — and the inbound row is also the one that draws NO
  // remove control, so without it the slot's two exclusive occupants are never
  // both on screen.
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0006' } }),
  // THE CREATE PATH'S SECOND STEP. `+ add` is drawn by the render above; the
  // numbered kind list needs a live draft with no kind chosen yet, which no
  // render reaches by selecting alone.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0001' },
    draft: { source: 'i0001', target: null, kind: null },
  }),
  // THE SAME STEP UNDER A PANEL THAT IS NOT ITS SOURCE. A draft can outlive the
  // selection it began under, and the step is drawn anyway — it carries the only
  // pointer cancel there is — with a line naming whose draft it is. That line is
  // reached by no other render here.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0003' },
    draft: { source: 'i0001', target: null, kind: null },
  }),
  // A REFUSED EDIT, IN THE ROW IT WOULD HAVE BEEN. The capsule replaces a row
  // rather than joining the list, so it needs a refusal naming an edge the
  // subject actually has — and `phantom`, which is what makes it a capsule at
  // all rather than a reason attached to the row.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0001' },
    refusals: [{ edgeId: 'blocked-by|i0001|i0002', code: 'would-cycle', mutationId: 'm-refused', carrier: 'i0001', phantom: true }],
  }),
  // AND THE OTHER SHAPE OF THE SAME FACT. A refusal about an edge that EXISTS
  // keeps its row and attaches the reason to it, which is a different rule
  // (`.ig-relationship[data-ig-code]`) that no other render here reaches.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0001' },
    refusals: [{ edgeId: 'blocked-by|i0001|i0002', code: 'duplicate-edge', mutationId: 'm-refused', carrier: 'i0001', phantom: false }],
  }),
  // §17b's TWO RECOVERY CARDS, WITH THE DIFFERENCE OPEN. Both states at once
  // because they take different hues and different border grammar, and the open
  // difference because its lists are drawn by nothing else here — a closed card
  // would leave every `.ig-recovery-diff*` rule styling markup no render emits,
  // which is exactly what this suite refuses.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0001' },
    diffOpen: 'm-conflict',
    log: [
      {
        kind: 'failed',
        mutationId: 'm-failed',
        edgeId: 'blocked-by|i0001|i0002',
        carrier: 'i0001',
        write: { op: 'create', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
        reason: 'the tracker was unreachable',
      },
      {
        kind: 'conflict',
        mutationId: 'm-conflict',
        edgeId: 'blocked-by|i0001|i0003',
        carrier: 'i0001',
        write: { op: 'create', edge: { id: 'blocked-by|i0001|i0003', kind: 'blocked-by', from: 'i0001', to: 'i0003' } },
        // A REFRESH ERROR TOO, so its own rule is reached. It is the state a
        // reader lands in when `retry on latest` cannot even read.
        refreshError: 'the tracker did not answer',
        diff: {
          upstreamOnly: [
            { id: 'blocked-by|i0001|i0004', kind: 'blocked-by', from: 'i0001', to: 'i0004' },
          ],
          mineOnly: [
            { id: 'blocked-by|i0001|i0003', kind: 'blocked-by', from: 'i0001', to: 'i0003' },
          ],
          mineRemoved: [
            { id: 'blocked-by|i0001|i0005', kind: 'blocked-by', from: 'i0001', to: 'i0005' },
          ],
          carrierReversed: [
            {
              id: 'serialize-with|i0001|i0006',
              mine: { id: 'serialize-with|i0001|i0006', kind: 'serialize-with', from: 'i0001', to: 'i0006' },
              upstream: { id: 'serialize-with|i0001|i0006', kind: 'serialize-with', from: 'i0006', to: 'i0001' },
            },
          ],
          issuesChanged: [
            {
              ref: 'i0001',
              mine: { ref: 'i0001', title: 'as I have it', state: 'open' },
              upstream: { ref: 'i0001', title: 'as they have it', state: 'open' },
            },
          ],
        },
      },
    ],
  }),
  // AN OPEN DIFFERENCE WITH NOTHING ON THIS PANEL. Reachable and worth its own
  // render: the upstream change can be somewhere else in the backlog entirely,
  // and the card says so rather than opening onto a blank.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0001' },
    diffOpen: 'm-elsewhere',
    log: [
      {
        kind: 'conflict',
        mutationId: 'm-elsewhere',
        edgeId: 'blocked-by|i0001|i0003',
        carrier: 'i0001',
        write: { op: 'create', edge: { id: 'blocked-by|i0001|i0003', kind: 'blocked-by', from: 'i0001', to: 'i0003' } },
        refreshError: null,
        diff: { upstreamOnly: [], mineOnly: [], mineRemoved: [], issuesChanged: [], carrierReversed: [] },
      },
    ],
  }),
  // A WRITE WITH NO PANEL. A recovery whose carrier is `null` belongs to no
  // issue panel, so the log under the header is the only place it is drawn.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0001' },
    log: [
      {
        kind: 'failed',
        mutationId: 'm-nowhere',
        edgeId: 'blocked-by|gone|alsogone',
        carrier: null,
        write: { op: 'create', edge: { id: 'blocked-by|gone|alsogone', kind: 'blocked-by', from: 'gone', to: 'alsogone' } },
        reason: 'the tracker refused it',
      },
    ],
  }),
  // A WRITE STILL SAVING. The log lists it as a line of its own rather than a
  // recovery card, and no other render reaches that line.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    orderStatus: 'held',
    log: [
      {
        kind: 'pending',
        mutationId: 'm-saving',
        write: { op: 'create', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
      },
    ],
  }),
  // §17f'S CAPTION WITH A FOCUS RESOLVED. Every render above leaves the canvas
  // unfocused, so the caption's focus clause — the label and the key it names —
  // was styled and never emitted, and this pair of tests is the only thing that
  // notices a rule for a class nothing draws.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    scale: { ...INITIAL_SCALE_STATE, focus: 'i0001' },
  }),
  // §17a'S RAIL FOOTER, SHUT AND OPEN. It draws only when the host has worded
  // it, so every render above leaves all four of its rules looking orphaned —
  // and the list's rule needs the second render, because the entries are not
  // emitted until the control has opened them. `WORKSPACE_WORDS` deliberately
  // carries no `rail` member (see `rail-footer.test.ts` for why the shared
  // fixture stays out of this), so the words are supplied here.
  renderWorkspace(DOCUMENT, { words: { ...WORKSPACE_WORDS, rail: RAIL_WORDS } }),
  renderWorkspace(DOCUMENT, {
    words: { ...WORKSPACE_WORDS, rail: RAIL_WORDS },
    scale: { ...INITIAL_SCALE_STATE, isolatedOpen: true },
  }),
  // §17d'S FINDINGS PANEL. It draws only for an audit that FOUND something, so
  // without this render the panel's own classes are emitted by nothing here —
  // and the share this sheet declares over `.ig-audit-panel` would look like a
  // rule for a class the workspace never draws, which is exactly what the pair
  // of tests below exists to catch.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    // OPEN, OR THE PANEL IS NOT DRAWN AT ALL. §17d's surface is a TRANSIENT
    // overlay now — `RULINGS.md` §3 — so it renders only when the host says it
    // is open, and a render that left this out would leave every rule in this
    // sheet for it looking orphaned. The guard's INPUT has to change with the
    // thing it guards.
    auditOpen: true,
    audit: {
      document: {
        issues: ['i0001', 'i0002'].map((ref) => ({ ref, title: `issue ${ref}`, state: 'open' as const })),
        edges: [
          { id: 'blocked-by|i0001|i0002', kind: 'blocked-by' as const, from: 'i0001', to: 'i0002' },
          { id: 'blocked-by|i0002|i0001', kind: 'blocked-by' as const, from: 'i0002', to: 'i0001' },
        ],
      },
      // A two-cycle, which is the cheapest finding to declare: the graph port is
      // the HOST's answer, so it is stated rather than derived here.
      graph: { cycles: [['i0001', 'i0002']], duplicateCanonical: () => null },
    },
  }),
  // §17d'S FOURTH CLASS, WHICH THE PANEL ABOVE CANNOT REACH. `renderAuditPanel`
  // lists the three RELATIONSHIP findings; an encoding refusal is drawn outside
  // it by `audit/refused.ts`, and only a host that REPORTS one makes it appear —
  // no document shape produces a refusal, because a refusal is a fact about a
  // raw body this package never sees. Without this render every class the block
  // emits is styled by a rule nothing draws, which is the orphan the pair of
  // tests below exists to catch.
  //
  // THE RESOLVER IS SUPPLIED SO BOTH CONTROLS DRAW. The link is withheld without
  // one, so a render that omitted it would leave `.ig-audit-refused-open` and
  // `.ig-audit-refused-away` looking orphaned in exactly the same way.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    auditOpen: true,
    issueUrl: (ref) => `https://example.invalid/${ref}`,
    audit: {
      document: {
        issues: ['i0001'].map((ref) => ({ ref, title: `issue ${ref}`, state: 'open' as const })),
        edges: [],
      },
      graph: { cycles: [], duplicateCanonical: () => null },
      encodingRefused: [
        { ref: 'i0001', diagnostic: 'unparseable YAML at line 3', sourceLine: 'blocked-by: [231, 234' },
      ],
    },
  }),
  // §17d'S REMEDIES, which need a finding that NAMES AN EDGE. The two-cycle
  // above names none on purpose — a cycle is about a component — so without a
  // stale blocker here every remedy rule reads as orphaned. A closed blocker is
  // the cheapest finding that carries one.
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    auditOpen: true,
    auditFiltered: true,
    audit: {
      document: {
        issues: [
          { ref: 'i0001', title: 'issue i0001', state: 'open' as const },
          { ref: 'i0002', title: 'issue i0002', state: 'closed' as const },
        ],
        edges: [
          { id: 'blocked-by|i0001|i0002', kind: 'blocked-by' as const, from: 'i0001', to: 'i0002' },
        ],
      },
      graph: { cycles: [], duplicateCanonical: () => null },
    },
  }),
  // THE LAYOUT UNDER 640, one render per tab and one per shape of the Related
  // groups list: nothing selected, an issue with no relationships, the groups
  // of one selection, and a group folded past its first five. The list is drawn only
  // on its own tab, so without these every rule for its parts reads as
  // orphaned.
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, narrowView: 'canvas', canvas: 'tree' }),
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, narrowView: 'canvas', canvas: 'neighbourhood' }),
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    narrowView: 'canvas',
    canvas: 'neighbourhood',
    selection: { kind: 'issue', key: 'i0005' },
  }),
  renderWorkspace(DOCUMENT, {
    words: WORKSPACE_WORDS,
    narrowView: 'canvas',
    canvas: 'neighbourhood',
    selection: { kind: 'issue', key: 'i0001' },
  }),
  renderWorkspace(PAST_BUDGET, { words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0001' } }),
  renderWorkspace(RELATED_HUB, {
    words: WORKSPACE_WORDS,
    narrowView: 'canvas',
    canvas: 'neighbourhood',
    selection: { kind: 'issue', key: 'i0001' },
  }),
  // A SELECTED SET, so the inspector's set list is a drawn state too.
  renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, selection: { kind: 'issues', keys: ['i0001', 'i0002'] } }),
];

/**
 * Every class THIS package's workspace emits, across those states.
 *
 * PLUS THE ONE IT EMITS IMPERATIVELY. `RENDERS` is markup, and `mountWorkspace`
 * sets `surface.className = 'ig-mount'` in `mount.ts` — outside any markup
 * string, so no amount of rendering produces it. The guard's intent is that no
 * rule survives for a class nothing emits; `ig-mount` IS emitted, by a code
 * path this derivation cannot see, and leaving it out made the guard's input
 * wrong rather than its rule.
 *
 * Named here rather than loosening the assertion, so a class added to the mount
 * still has to be declared in one place a reader can check against `mount.ts`.
 */
const EMITTED: ReadonlySet<string> = new Set([
  ...RENDERS.flatMap((result) => classesIn(result.markup)),
  'ig-mount',
]);

/** The classes the COMPOSED leaves emit over the same document, from those leaves. */
const COMPOSED: ReadonlySet<string> = new Set([
  ...classesIn(renderViewer(DOCUMENT, { projection: 'linear' }).markup),
  ...classesIn(renderViewer(DOCUMENT, { projection: 'graph' }).markup),
  // The footer group and its rows are layer 1's, drawn only for a document that
  // excludes something — so they are COMPOSED rather than this sheet's to style.
  ...classesIn(renderViewer(WITH_AN_EXCLUSION, { projection: 'linear' }).markup),
  // THE NOTICE, WHICH IS LAYER 1's. `renderWorkspace` states a `filtered`
  // condition whenever the audit filter is on — it has to, now that §17d's
  // filter control lives inside a panel that closes — and the viewer draws it.
  // Without a render that carries a condition, every `.ig-notice*` class the
  // workspace causes reads as unstyled here, though the viewer's own sheet
  // styles them.
  ...classesIn(
    renderViewer(
      {
        ...DOCUMENT,
        host: {
          ...DOCUMENT.host,
          condition: {
            kind: 'filtered',
            headline: 'narrowed to flagged rows',
            denominator: '8 issues are ranked',
            action: { label: 'clear the filter' },
          },
        },
      },
      { projection: 'linear' },
    ).markup,
  ),
  // EVERY CLASS `scaleLadderStylesheet` STYLES, DERIVED FROM THAT SHEET rather
  // than listed here — the same idiom `auditStylesheet` and `reevaluateStylesheet`
  // already use below, and adopted here for the reason a hand list always earns:
  // this was four names, and the ladder gaining a fifth (`.ig-isolated-caption`,
  // the caption the list grew once §17a moved its control to the rail footer)
  // failed this guard for a class that was styled all along — by the sheet whose
  // job it is, which `renderWorkspace` installs alongside this one.
  //
  // COMMENTS STRIPPED FIRST, for the reason spelled out at the audit sheet
  // below: these sheets quote their own and each other's selectors in prose.
  ...[...withoutComments(scaleLadderStylesheet).matchAll(/\.(ig-[a-z0-9-]+)/g)].map(
    (match) => match[1] ?? '',
  ),
  // The ladder's own root, which that sheet does not style: it is a grid area
  // this surface places, so its share is THIS sheet's to declare.
  'ig-ladder',
  // AND WHAT THE LADDER DRAWS WHEN IT REFUSES, with nothing selected over a
  // hub past the graph's budget, whose classes are the ladder's to style.
  ...classesIn(renderScaleLadder(PAST_BUDGET).markup),
  // AND THE LEGEND AS A SWITCH, which is layer 1's: `RELATED_HUB` selected is
  // dense enough to draw it, and the viewer's sheet styles its parts.
  ...classesIn(
    renderViewer(DOCUMENT, {
      projection: 'graph',
      legendSwitch: {
        kind: 'switch',
        label: 'kinds to draw',
        drawn: '1 of 2',
        command: 'legend-kind',
        kinds: [
          { field: 'blocked-by', count: 1, on: true, switchable: true },
          { field: 'together-with', count: 1, on: true, switchable: false },
        ],
      },
    }).markup,
  ),
  // EVERY CLASS `auditStylesheet` STYLES, DERIVED FROM THAT SHEET rather than
  // listed here — the idiom `reevaluateStylesheet` below already uses, and for
  // the reason this file's other direction exists: a hand list goes on passing
  // after the leaf stops styling a class, and §17d now has two surfaces' worth
  // of them (the ambient header, the findings panel, and the refused block).
  //
  // `.ig-audit-region` IS DELIBERATELY NOT AMONG THEM, and cannot be: it is not
  // in that sheet at all. It is the wrapper `renderWorkspace` draws around the
  // two audit surfaces so #177's "exactly one bounded sibling" survives the
  // second one, so its share is THIS sheet's to declare and the accounting
  // above should say so.
  //
  // COMMENTS STRIPPED FIRST, AND THAT IS NOT TIDINESS. These sheets QUOTE their
  // own selectors in prose — `audit/styles.ts` names `.ig-inspector` while
  // explaining what it does NOT style — so a raw scan admits classes the leaf
  // never styles into the allowlist for "styled by someone else", and
  // `.ig-inspector` is a class THIS sheet owns. `audit/styles.test.ts` records
  // paying for the same mistake in the other direction.
  ...[...withoutComments(auditStylesheet).matchAll(/\.(ig-[a-z0-9-]+)/g)].map(
    (match) => match[1] ?? '',
  ),
  // AND ONE THAT SHEET DELIBERATELY DOES NOT STYLE. `renderAuditHeader` emits
  // `.ig-audit-label` beside the count as a hook a host can target; its type and
  // colour come from `.ig-audit-toggle`, the button it sits inside, so a rule of
  // its own would restate an inherited value. The hand list this derivation
  // replaced carried it silently — deriving is what asked the question.
  'ig-audit-label',
  // §17c's summary, its dismiss control and its placed chips. Their rules live
  // in `reevaluateStylesheet`, which `renderWorkspace` installs alongside this
  // one — so they are that leaf's to style, exactly like the ladder chrome and
  // the audit header above. DERIVED FROM THAT SHEET rather than listed here,
  // because a hand list is the thing this file's other direction exists to
  // avoid: a class the leaf stops styling would go on passing.
  ...[...withoutComments(reevaluateStylesheet).matchAll(/\.(ig-[a-z0-9-]+)/g)].map(
    (match) => match[1] ?? '',
  ),
  // The canvas's selection halo. `renderScaleLadder` draws it when an edge is
  // selected and ships `edgeOverlayStylesheet` with it, and `renderWorkspace`
  // installs that sheet alongside this one — so these are styled, by the leaf
  // that owns them, exactly like the ladder chrome above.
  'ig-overlay',
  'ig-overlay-halo',
]);

describe('the workspace stylesheet carries structure, never a value', () => {
  const css = withoutComments(workspaceStylesheet);

  it('references only properties something actually resolves', () => {
    // A `var(--ig-…)` nothing resolves is a silent nothing: the declaration is
    // dropped, so the surface loses its look on exactly the host that installed
    // a second theme correctly.
    //
    // TWO RESOLVERS, NOT ONE. Most come from the theme. The rest are LOCAL —
    // set inline by this package's own renderer on the element that needs them,
    // the same way layer 1 carries `--ig-stage-w` and `--ig-row-x`. Those are
    // derived from the rendered markup rather than allowed by a hand-written
    // exemption, so a `var()` for a property nothing sets is still caught.
    const setInline = new Set(
      RENDERS.flatMap((result) => [...result.markup.matchAll(/(--[a-z0-9-]+)\s*:/g)]).map(
        (match) => match[1] ?? '',
      ),
    );
    assert.ok(setInline.size > 0, 'the renderer sets no local properties at all');

    const referenced = [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1]);
    assert.ok(referenced.length > 0, 'the stylesheet references no tokens at all');
    assert.deepEqual(
      referenced.filter(
        (token) => token === undefined || !(THEME_TOKENS.includes(token) || setInline.has(token)),
      ),
      [],
    );
  });

  it('writes no literal colour and no fixed length', () => {
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, 'a literal colour');
    assert.equal(/\brgba?\(/.test(css), false, 'a literal colour function');
    // ONE EXEMPTION, THE SAME ONE THE VIEWER'S SHEET TAKES, and for the same
    // reason: CSS cannot read a custom property in a container condition.
    // `@container (min-width: var(--x))` is not valid, so a breakpoint is a
    // literal or the query cannot exist. This rule's intent is that every VALUE
    // is the theme's; a query threshold is not a value a theme sets, it is the
    // width at which a different set of themed values applies.
    //
    // Scoped to the parenthesised CONDITION only. A px in any declaration still
    // fails, which is the half that protects the theme contract.
    // AND A SECOND, FOR EXACTLY THE ZONE WIDTHS (issue 253): the order and the
    // Inspector tracks are fixed px so a theme's character width cannot move
    // them, and only those values inside a track or inline-size declaration
    // are exempt. Any other px still fails.
    const zone = new RegExp(`\\b(?:${String(ZONE_WIDTHS.order)}|${String(ZONE_WIDTHS.inspector)})px\\b`, 'g');
    const declarations = css
      .replaceAll(/@container[^{]*\{/g, '@container {')
      .replaceAll(/(grid-template-columns|inline-size):[^;]*;/g, (declaration) => declaration.replaceAll(zone, 'ZONE'));
    assert.equal(
      /\b\d+(\.\d+)?(px|rem|em|pt)\b/.test(declarations),
      false,
      'a fixed length',
    );
  });

  it('puts a fixed length only in a container condition, never in a declaration', () => {
    // THE OTHER HALF OF THAT EXEMPTION, asserted rather than trusted. Stripping
    // the conditions makes the test above blind to what is inside them, so this
    // one reads exactly that text and holds it to the shape the exemption was
    // granted for: a container query, on an inline size.
    for (const match of css.matchAll(/@container([^{]*)\{/g)) {
      const condition = (match[1] ?? '').trim();
      assert.match(
        condition,
        /^[a-z-]*\s*\((?:(?:max|min)-width:\s*\d+(?:\.\d+)?px|width\s*(?:<|>)=?\s*\d+(?:\.\d+)?px)\)$/,
        `"${condition}" is not a plain inline-size container condition`,
      );
    }
  });

  it('declares no animation and no transition', () => {
    // §17a: the audit is ambient, and a count that animates is a count demanding
    // attention it has not earned. This is where it could creep back in without
    // touching a line of TypeScript.
    assert.equal(/\banimation\b/.test(css), false, 'an animation');
    assert.equal(/\btransition\b/.test(css), false, 'a transition');
    assert.equal(/@keyframes/.test(css), false, 'a keyframes block');
  });

  it('is dark only: one palette, and no second one behind a media query', () => {
    // Light was cut after pass 1. A forked token set is the drifting second
    // implementation the package split exists to remove, and a
    // `prefers-color-scheme` block is how one arrives without anyone deciding to
    // add it.
    assert.equal(/prefers-color-scheme/.test(css), false, 'a second palette');
    assert.equal(/color-scheme\s*:/.test(css), false, 'a scheme declaration');
  });

  it('never multiplies one length by another, anywhere in the sheet', () => {
    // THE CLASS, not the one expression that had it. `themeCss` renders every
    // METRIC token with `px`, so multiplying two of them yields `7.8px * 6px` —
    // not a length, and CSS discards a declaration it cannot parse. The failure
    // is silent by construction: nothing errors, the rule is simply absent, and
    // the layout it was holding up quietly falls back.
    //
    // The metric list comes from the viewer, so a token promoted to a length
    // later is covered without editing this test. A local custom property the
    // renderer sets inline — `--ig-rail-rows` — is a unitless count and is
    // correctly not a metric, which is what makes the spacer's own calc legal.
    const metrics: ReadonlySet<string> = new Set(METRIC_TOKENS);
    const calcs = calcExpressions(css);
    assert.ok(calcs.length > 0, 'the stylesheet contains no calc() at all');

    for (const expression of calcs) {
      if (!expression.includes('*')) continue;
      // SPLIT ON SPACED OPERATORS ONLY. CSS requires whitespace around `+` and
      // `-` inside calc precisely because a bare hyphen is part of an
      // identifier — and a first version of this guard split on `[+-]`, which
      // shattered every `--ig-…` name, left no factor holding a whole `var()`,
      // counted zero lengths and passed on the very expression it was written
      // for. It ran, it was green, and it proved nothing.
      for (const product of expression.split(/\s[+-]\s/)) {
        if (!product.includes('*')) continue;
        const lengths = product
          .split('*')
          .filter((factor) => [...factor.matchAll(/var\((--[a-z0-9-]+)/g)]
            .some((match) => metrics.has(match[1] ?? '')));
        assert.ok(
          lengths.length <= 1,
          `calc(${expression}) multiplies ${String(lengths.length)} lengths together`,
        );
      }
    }
  });

  it('sizes the spacer by the row PITCH layer 1 actually draws', () => {
    // The pitch has to be the sum of everything between one row's top and the
    // next's, and layer 1 decides what that is. It used to be a min-height plus
    // a margin, and sizing the spacer on the height alone undercut every
    // omitted row by the gap — 44 of a 50px pitch — so a host dividing its
    // scroll position by the measured pitch could not reach the tail of the
    // order at all.
    //
    // §16 SEPARATES ITS ROWS WITH THE PANEL'S OWN HAIRLINES, so there is no
    // margin left to add: the pitch is the floor. Kept as an assertion with a
    // POSITIVE CONTROL on layer 1 below, so a row that grows a gap again fails
    // here rather than silently reintroducing the undercount.
    const rule = css.match(/(?:^|\n)\.ig-rail-spacer\s*\{([^}]*)\}/)?.[1];
    assert.ok(rule !== undefined, 'nothing sizes the spacer');
    // THE RAIL IS AT RAIL DENSITY, so its pitch is the dense row and the
    // hairline under it: the same two tokens the mount's railRowAt divides by
    // (review-41 on PR 341). The row floor (--ig-row-min-height) is the wide
    // density's and was 13 short of the dense row.
    assert.ok(rule.includes('--ig-row-height-dense'), 'the pitch omits the dense row');
    assert.ok(rule.includes('--ig-hairline-width'), 'the pitch omits the hairline under each row');
    // The count is a factor, or the spacer is one row tall whatever it omits.
    assert.match(rule, /\*\s*var\(--ig-rail-rows/);

    const viewerCss = withoutComments(viewerStylesheet);
    // A RULE-FINDING REGEX IS ANCHORED TO A LINE START, and that is a class fix
  // rather than a style preference. An unanchored `/\.ig-X\s*\{/` matches the
  // first selector ENDING in `.ig-X`, so a later `… [data-unit='true'] .ig-X {}`
  // or an indented rule inside an `@container` block reads as the definition.
  // It already bit once, in the viewer's contrast test, where the rule that
  // HIDES the together mark was read as the rule that draws it. `.ig-slot` here
  // is the same exposure and passes today only because the base rule happens to
  // sit above the container query — file order, not a property. This makes it a
  // property.
  const slot = viewerCss.match(/(?:^|\n)\.ig-slot\s*\{([^}]*)\}/)?.[1];
    assert.ok(slot !== undefined, 'layer 1 no longer styles .ig-slot');
    assert.match(slot, /min-height:\s*var\(--ig-row-min-height\)/);
    assert.equal(
      /margin-bottom/.test(slot),
      false,
      'a row carries a margin again, so the spacer pitch is short by it',
    );
  });

  it('lets the head’s baseline reach the control sitting on it', () => {
    // A COMMENT THAT DESCRIBED THE OPPOSITE OF THE CASCADE. `.ig-inspector-head`
    // is a baseline row and says in terms that this is so a caps heading and a
    // sentence-case button sit on one optical line — while the button was in a
    // shared quiet-button rule declaring `align-self: flex-start`, which beats
    // the container's `align-items` and left it top-aligned. The alignment
    // belongs to the two buttons in the create step, a COLUMN, where without it
    // they stretch to the panel's full width.
    const head = css.match(/(?:^|\n)\.ig-inspector-head\s*\{([^}]*)\}/)?.[1];
    assert.ok(head !== undefined, 'nothing lays out the panel heading row');
    assert.match(head, /align-items:\s*baseline/);

    // BOTH BUTTONS THAT SIT ON A BASELINE ROW, not just the one that was caught.
    // `+ add` joined them when §17a moved it onto the relationships header, which
    // is a baseline row for the same reason — and it arrived carrying the very
    // `align-self` this test exists to keep off such a row, because it was still
    // in the create step's COLUMN rule. Scanning only the control that was
    // wrong once leaves the next one to be found by eye.
    const relationships = css.match(/(?:^|\n)\.ig-inspector-relationships-head\s*\{([^}]*)\}/)?.[1];
    assert.ok(relationships !== undefined, 'nothing lays out the relationships header row');
    assert.match(relationships, /align-items:\s*baseline/);

    for (const rule of [...css.matchAll(/([^{}]*)\{([^}]*)\}/g)]) {
      const [, selector = '', body = ''] = rule;
      if (!/align-self/.test(body)) continue;
      for (const control of ['.ig-inspector-clear', '.ig-inspector-addbutton']) {
        if (!selector.includes(control)) continue;
        assert.fail(`${control} overrides its row's baseline: ${selector.trim()}`);
      }
    }
  });

  it('lands the kind digit at the row\u2019s end, and keeps the header row apart', () => {
    // THE SAME CLASS OF DEFECT THE BASELINE TEST ABOVE EXISTS FOR, on the layout
    // this change reverses. §17a puts the digit in a chip at the row's end, and
    // three declarations carry that between them: the row is a flex container,
    // the chip does not grow, and its auto margin is what consumes the slack.
    // Drop any one and the chip slides back beside the glyph with every markup
    // test still green — the markup order is unchanged by such an edit.
    const option = css.match(/(?:^|\n)\.ig-kind-option\s*\{([^}]*)\}/)?.[1];
    assert.ok(option !== undefined, 'nothing lays out a kind row');
    assert.match(option, /display:\s*flex/);
    // CENTRED RATHER THAN ON A BASELINE, because a bordered chip has padding of
    // its own and sits low against the glyph and the word on a baseline.
    assert.match(option, /align-items:\s*center/);

    const digit = css.match(/(?:^|\n)\.ig-kind-digit\s*\{([^}]*)\}/)?.[1];
    assert.ok(digit !== undefined, 'nothing draws the digit chip');
    assert.match(digit, /margin-left:\s*auto/);
    assert.match(digit, /flex:\s*0 0 auto/);
    assert.match(digit, /border:/);

    // AND THE HEADER ROW SEPARATES ITS TWO CHILDREN. `+ add` sits opposite the
    // heading; without this it collapses against it.
    const head = css.match(/(?:^|\n)\.ig-inspector-relationships-head\s*\{([^}]*)\}/)?.[1];
    assert.ok(head !== undefined, 'nothing lays out the relationships header row');
    assert.match(head, /display:\s*flex/);
    assert.match(head, /justify-content:\s*space-between/);

    // THE CONTROL KEEPS THE FOCUS RING IT LEFT THE FILL BEHIND FOR. It is out of
    // the shared quiet-button treatment now, and a control that loses its ring
    // on the way out is an accessibility regression the fill change would hide.
    const ring = [...css.matchAll(/([^{}]*)\{([^}]*)\}/g)].some(
      ([, selector = '', body = '']) =>
        selector.includes('.ig-inspector-addbutton:focus-visible') && /outline:/.test(body),
    );
    assert.ok(ring, 'the add control has no focus ring');
  });

  it('rings every control in the relationship row, and rings them alike', () => {
    // THE CLAIM THE PICKER'S SHEET USED TO CARRY FOR THE FLIP, moved here with
    // the control. §17b calls direction the most common encoding mistake, so
    // the control that corrects it is the last one that should be invisible to
    // a keyboard reader on a host that resets the UA outline.
    //
    // AND RINGS THEM ALIKE. The offset is asserted to be one value across the
    // three, because the flip arrived from another sheet carrying that sheet's
    // hairline offset — a difference no test could see, and one that reads on
    // screen as a rendering fault rather than as a distinction.
    const offsets = new Set<string>();
    for (const control of ['select', 'remove', 'flip']) {
      const rule = css.match(
        new RegExp(`\\.ig-relationship-${control}:focus-visible\\s*\\{([^}]*)\\}`),
      )?.[1];
      assert.ok(rule !== undefined, `.ig-relationship-${control} has no focus ring`);
      assert.match(rule, /outline:/, control);
      const offset = rule.match(/outline-offset:\s*([^;]+);/)?.[1]?.trim();
      // ASSERTED PRESENT, NOT DEFAULTED. Collapsing a missing offset to '' would
      // let all three lose the declaration together and still agree, which is
      // the one way this case could pass while the rings it exists for got worse.
      assert.ok(offset !== undefined, `.ig-relationship-${control} rings with no offset`);
      offsets.add(offset);
    }
    assert.equal(offsets.size, 1, `the row's controls ring at different offsets: ${[...offsets]}`);
  });

  it('wraps the relationship row rather than pushing its controls out of the zone', () => {
    // §17b's STATEMENT INHERITED '.ig-picker-direction''s WRAPPING, and this is
    // the case that says so. That rule wrapped because a qualified reference is
    // long, and a statement whose object is cut off says something other than
    // what the format holds. The statement is this row now, and the inspector is
    // a fixed 40-character track with no horizontal scroll — so without a wrap
    // an 'owner/repo#602' pair pushes the slot and the flip clean out of the
    // zone, and the control §17b calls the guard against the most common
    // encoding mistake becomes unreachable.
    //
    // THE ROW IS THE BOARD'S GRID NOW (#308): the statement's column shrinks
    // to nothing before the controls' columns give way, so the controls stay in
    // the zone, and the statement wraps its reference pair inside its column.
    const row = css.match(/\.ig-relationship\s*\{([^}]*)\}/)?.[1];
    assert.ok(row !== undefined, 'no rule for the row');
    assert.match(row, /grid-template-columns:\s*minmax\(0, 1fr\) auto auto;/);
    const statement = css.match(/\.ig-relationship-select,\s*\.ig-relationship-name\s*\{([^}]*)\}/)?.[1];
    assert.ok(statement !== undefined, 'no rule for the statement');
    // The statement is one line of text that wraps anywhere, a long reference too.
    assert.match(statement, /overflow-wrap:\s*anywhere/);
  });

  it('pushes the row\u2019s trailing controls out by the statement, not by a margin', () => {
    // WHAT ACTUALLY PUTS §17b's FLIP AT THE ROW'S END. The flip carries no
    // margin of its own — see the rule's own comment — so the position is this
    // declaration plus the draw order. Without it the control would sit against
    // the statement rather than where frame 17b draws it, and every assertion
    // about the markup would stay green.
    // THE GRID PUTS IT THERE NOW (#308): the statement's track is the row's
    // first, minmax(0, 1fr), and the flip has a column of its own at the end.
    const row = css.match(/\.ig-relationship\s*\{([^}]*)\}/)?.[1];
    assert.ok(row !== undefined, 'nothing lays out the relationship row');
    assert.match(row, /grid-template-columns:\s*minmax\(0, 1fr\) auto auto;/);
    assert.match(css, /\.ig-relationship > \.ig-relationship-flip\s*\{[^}]*grid-column:\s*3;/);
    const flip = css.match(/\.ig-relationship-flip\s*\{([^}]*)\}/)?.[1];
    assert.ok(flip !== undefined, 'the flip has no rule');
    assert.equal(/margin-left:\s*auto/.test(flip), false, 'an inert margin came back');
  });

  it('gives each zone a fixed area rather than letting content negotiate it', () => {
    // §17f: the rail is complete at any backlog size and the canvas refuses
    // above its budget, and assembling them must not average the two. A large
    // document has to grow the canvas's refusal, never squeeze the rail out.
    assert.match(css, /grid-template-areas:/);
    for (const zone of ZONES) {
      assert.match(css, new RegExp(`\\[data-zone='${zone}'\\]`), zone);
    }
  });

  /**
   * §17k's ONE RULE, ASSERTED ON THE TRACKS THEMSELVES.
   *
   * *"The rail never yields. The canvas yields first. The inspector yields in
   * between."* Every other claim about these three layouts can be satisfied by
   * a layout that merely CHANGED; this one cannot, and it is the only reading
   * that would have caught the container query that could never fire. That
   * defect shipped once — `container-type` on the element the rule matched —
   * built clean, looked right, and was found only by comparing the tracks
   * either side of a breakpoint. So the comparison is the test.
   */
  it('fixes the zones in px and starts the wide band where they fit (issue 253)', () => {
    // The board's zones, as exported constants, and the band thresholds read
    // from them rather than written twice.
    assert.deepEqual({ ...ZONE_WIDTHS }, { order: 336, graphMin: 480, inspector: 320 });
    assert.equal(ZONES_FIT, 336 + 480 + 320 + 2, 'the wide band does not start where the three zones and two hairlines fit');
    assert.ok(css.includes(`@container ig-workspace (width >= ${String(ZONES_FIT)}px)`));
    assert.ok(css.includes(`@container ig-workspace (width < ${String(GRAPH_FOLDS_BELOW)}px)`));
    // NO ZONE TRACK FOLLOWS THE CHARACTER WIDTH, so a theme with wider
    // characters cannot widen the order or the Inspector and squeeze the graph.
    const tracks = [...css.matchAll(/(grid-template-columns|inline-size):([^;]*);/g)].map((match) => match[2] ?? '');
    assert.ok(tracks.some((track) => track.includes('336px')), 'no track draws the order at 336');
    assert.ok(tracks.some((track) => track.includes('320px')), 'no track draws the Inspector at 320');
    assert.equal(
      tracks.some((track) => /--ig-char-width\)\s*\*\s*4[13]\b/.test(track)),
      false,
      'a zone track still follows the character width',
    );
  });

  it('folds the order to a 40 strip only where the zones do not fit and something is selected (#313)', () => {
    const bands = layoutBands(css);
    assert.equal(bands.length, 3, 'the sheet no longer declares three layouts');
    // THE BANDS MEET, WITH NOTHING BETWEEN THEM: single-sided conditions only,
    // so a fractional container width cannot fall through to the fallback.
    for (const band of bands) {
      assert.match(band.condition, /^width\s*(?:<|>=)\s*\d+px$/, `"${band.condition}" leaves a gap a fractional width can fall through`);
    }
    const [wide, middle, narrow] = bands;
    // THE BOARD'S ZONES: the order 336 (43 characters), the Inspector 320 (41).
    assert.deepEqual(wide?.tracks, ['336px', '1fr', '320px']);
    // Below 1138 with nothing selected: the order at 336, the graph the rest, no Inspector.
    assert.deepEqual(middle?.tracks, ['336px', '1fr']);
    // With a selection the order folds: 40 | minmax(0, 1fr) | 320.
    const folded = containerBlock(css, 'width < 1138px').match(
      /\.ig-workspace\[data-inspector='lifted'\]\s*\{[^}]*grid-template-columns:([^;]*);/,
    )?.[1];
    assert.ok(folded !== undefined, 'nothing folds the order around a selection');
    assert.deepEqual(
      folded.split('\n').map((line) => line.trim()).filter((line) => line !== ''),
      ['calc(var(--ig-space-wide) * 2)', 'minmax(0, 1fr)', '320px'],
    );
    // Below 800 the graph is the zone that folds, into its own 40 strip, and the order is 336 again.
    assert.deepEqual(narrow?.tracks, ['336px', 'calc(var(--ig-space-wide) * 2)', '1fr']);
  });

  /**
   * §17k'S LOWER ANCHOR FOR LAYER 1'S DENSITY CROSSOVER, WHICH IS WHAT §17k
   * SETTLES ABOUT IT AND ALL IT SETTLES.
   *
   * `viewer/styles.ts` steps the rail row down to §17j's 53px at
   * `@container ig-rail (max-width: 430px)`, and says in as many words that 430
   * is THIS PACKAGE'S CHOICE: §17j gives two anchors — the workspace rail at
   * 390 and §18's settings rail at 330 — and §16a's wider panel, which keeps
   * provenance inline, with no figure. The gap in the middle is unbacked.
   *
   * §17k DOES NOT SUPPLY THE MISSING FIGURE. What it supplies is the certainty
   * that the lower anchor is EXACT: *"the rail never yields"*, so the
   * workspace's rail track is one measure at every width the package draws, and
   * the crossover is not something a reader can reach by resizing the
   * workspace. BEFORE this it was reachable in the other direction — the rail
   * fell to 312 below 1360 — so the threshold had to clear two numbers, and
   * only one of them was §17j's.
   *
   * SO THE NUMBER STAYS AND THE RELATIONSHIP BECOMES CHECKED. This is the half
   * of the reconciliation that is available without a ruling on §16a's panel:
   * the workspace rail must stay on the dense side of layer 1's threshold, or
   * the one surface §17j draws at 390 would quietly render at the wide density
   * §16a's panel is for.
   */
  it('keeps the workspace rail on the dense side of layer 1’s crossover', () => {
    const crossover = Number(
      viewerStylesheet.match(/@container ig-rail \(max-width:\s*(\d+)px\)/)?.[1] ?? Number.NaN,
    );
    assert.ok(Number.isFinite(crossover), 'layer 1 no longer steps the rail down at a threshold');

    // THE RAIL IS FIXED IN PX (issue 253), so the check reads the track itself.
    for (const band of layoutBands(css)) {
      const width = Number(band.tracks[0]?.match(/^(\d+(?:\.\d+)?)px$/)?.[1] ?? Number.NaN);
      assert.ok(Number.isFinite(width), `(${band.condition}) sizes the rail in something else`);
      assert.ok(width <= crossover, `(${band.condition}) draws the rail at ${String(width)}, past layer 1's ${String(crossover)} crossover`);
    }
  });

  it('lets §17d’s overlay out of §17k’s strip, without letting it reach the rail', () => {
    // THE ONE PLACE #209 AND #210 COLLIDE. §17d positions the audit overlay
    // against the canvas ZONE — which is what keeps it off the rail without a
    // magic offset — and §17k collapses that zone to four characters. Left
    // alone the panel's own `min(…, 100% - gap)` resolves to the strip, `right`
    // anchors the remainder leftwards across the rail, and the zone's
    // `overflow: auto` clips whatever is left. Three ways to lose the same
    // surface, none of which either change could have seen on its own.
    const narrow = containerBlock(css, 'width < 800px');

    // IT IS NOT HIDDEN WITH THE GRAPH. The strip takes every sibling down with
    // it, and the overlay is anchored to the HEADER COUNT, which is drawn at
    // every width — so a control that is still there would open a panel that
    // is not.
    // SINCE #334 IT IS NOT IN THE ZONE AT ALL: the workspace's own child,
    // placed in the canvas's grid area, so the strip's hiding rule cannot reach it.
    assert.match(css, /\.ig-workspace > \.ig-audit-overlay\s*\{[^}]*grid-area:\s*canvas;/);

    // AND THE ANCHOR FLIPS, which is the half that keeps §17k's rule. `right`
    // on a four-character containing block pushes a 520-wide panel over the
    // rail; `left` opens it the other way, into the room the inspector holds.
    const overlay = narrow.match(
      /\.ig-workspace\[data-canvas='strip'\] > \.ig-audit-overlay\s*\{([^}]*)\}/,
    )?.[1];
    assert.ok(overlay !== undefined, 'nothing re-anchors the overlay over a collapsed canvas');
    assert.match(overlay, /left:\s*0/);
    assert.match(overlay, /right:\s*auto/);
    assert.equal(
      /width:\s*min\(/.test(overlay),
      false,
      'the width is still clamped to the strip it is escaping',
    );
    // AND THE SHADOW GOES WITH THE CLIPPING. §3's prohibition is about what a
    // reader SEES, and a soft edge falling across the order breaks it as surely
    // as a border would. The zone stops clipping here on purpose, so the one
    // thing that could paint outside the border box is removed.
    assert.match(overlay, /box-shadow:\s*none/);
  });

  it('gives the wide layout two columns and no Inspector when nothing is selected (#330, the board\u2019s .no-insp)', () => {
    const wide = containerBlock(css, 'width >= 1138px');
    const tracks = wide.match(/\.ig-workspace\[data-inspector='empty'\]\s*\{[^}]*grid-template-columns:([^;]*);/)?.[1];
    assert.equal(tracks?.trim(), '336px 1fr');
    assert.match(wide, /\.ig-workspace\[data-inspector='empty'\] \.ig-zone\[data-zone='inspector'\]\s*\{\s*display:\s*none;/);
    // A dismissed selection keeps its Inspector here (review-41, PR 333).
    assert.equal(/data-inspector='dismissed'/.test(wide), false, 'the wide layout hides a selected issue\u2019s Inspector');
  });

  it('draws the order head at every width, its close button only on the folded panel (#330)', () => {
    assert.match(css, /\.ig-order-head\s*\{\s*display:\s*flex;/);
    assert.equal(/\.ig-order-head\s*\{\s*display:\s*none/.test(css), false, 'a layout hides the order head');
    assert.match(css, /\.ig-order-head \.ig-order-close\s*\{\s*display:\s*none;/);
    const close = /\[data-order-panel='open'\] \.ig-order-close\s*\{\s*display:\s*([a-z-]+);/;
    assert.equal(containerBlock(css, 'width < 1138px').match(close)?.[1], 'inline-grid');
    assert.equal(containerBlock(css, 'width < 800px').match(close)?.[1], 'none');
  });

  it('undoes every folded-panel declaration where the order unfolds again (#313)', () => {
    // THE PRICE OF SINGLE-SIDED CONDITIONS, PINNED. The fold's rules also match
    // below 800, so the narrow block answers each one on the same selector.
    const selector = /\.ig-workspace\[data-inspector='lifted'\]\[data-order-panel='open'\] \.ig-zone\[data-zone='rail'\]\s*\{([^}]*)\}/;
    const properties = (block: string): string[] =>
      [...(block.match(selector)?.[1] ?? '').matchAll(/([a-z-]+)\s*:/g)].map((match) => match[1] ?? '');
    const folded = properties(containerBlock(css, 'width < 1138px'));
    const narrow = properties(containerBlock(css, 'width < 800px'));
    assert.ok(folded.length > 0, 'the folded order no longer opens as a panel');
    assert.deepEqual(folded.filter((name) => !narrow.includes(name)), [], 'the narrow layout leaves a panel declaration standing');
  });

  it('draws the audit bar from the mark, and only inside the rail', () => {
    const bar = css.match(
      new RegExp(`\\[data-zone='rail'\\] \\[${AUDIT_SEVERITY_ATTRIBUTE}\\]\\s*\\{([^}]*)\\}`),
    )?.[1];
    assert.ok(bar !== undefined, 'nothing draws the ambient left-bar');
    // An inset shadow, not a border: a border changes the row's box, so every
    // marked row would shift against its neighbours — a layout jump the eye
    // reads as movement, on the surface that may least afford one.
    assert.match(bar, /box-shadow:\s*inset/);
    assert.equal(/(^|;)\s*border(-\w+)?:/.test(bar), false, 'a border that would shift the row');
  });

  /**
   * THE ASSERTION THE ONE ABOVE WAS MISSING, and the reason #122 found a 330px
   * cyan block behind a green test.
   *
   * Matching the rule proves a declaration is present; it says nothing about
   * what the declaration RESOLVES to. This rule spent its whole life reading
   * `--ig-spine-width` (the graph card's width, 330 then) and `--ig-accent` (the
   * cyan the panel spends on operator numbers), and the test above passed on
   * every run. A pin that is green about a string is not green about the
   * property the design fixes.
   *
   * So this one reads the tokens out of the theme and checks the VALUES §17d
   * names: 2px, and the palette's own gold.
   */
  it('resolves the bar to §17d’s 2px gold, not merely to a declaration', () => {
    const bar = css.match(
      new RegExp(`\\[data-zone='rail'\\] \\[${AUDIT_SEVERITY_ATTRIBUTE}\\]\\s*\\{([^}]*)\\}`),
    )?.[1];
    assert.ok(bar !== undefined);

    const shadow = /box-shadow:\s*inset\s+var\((--[a-z0-9-]+)\)[^;]*?var\((--[a-z0-9-]+)\)/.exec(bar);
    assert.ok(shadow !== null, 'the bar no longer reads its width and hue from theme tokens');
    const [, widthToken = '', hueToken = ''] = shadow;

    // The theme is grouped (colors / type / metrics / effects), so a token is
    // looked up across the groups rather than off the root.
    const valueOf = (token: string): string | number | undefined => {
      for (const group of Object.values(defaultTheme)) {
        const found: unknown = (group as Record<string, unknown>)[token];
        if (typeof found === 'string' || typeof found === 'number') return found;
      }
      return undefined;
    };

    assert.equal(
      valueOf(widthToken),
      2,
      `§17d fixes the bar at 2px; ${widthToken} is ${String(valueOf(widthToken))}`,
    );
    assert.equal(
      valueOf(hueToken),
      valueOf('--ig-edge-serialize-with'),
      `§17d's bar is the palette's gold; ${hueToken} is ${String(valueOf(hueToken))}`,
    );

    // The cyan accent is spent once, on the number an operator acts on. An
    // ambient mark wearing it competes with that and stops being ambient.
    assert.notEqual(hueToken, '--ig-accent');
  });

  /**
   * ONE MARK FOR ALL FOUR SEVERITIES. §17d names a single ambient treatment and
   * puts the severity distinction in the findings list, which is host-side.
   *
   * The variant this replaces keyed on `misleading` — the LEAST urgent of the
   * four, whose own doc comment says "clearing is bookkeeping, not urgency" —
   * and gave it the invalid-state colour while every other finding, the cycle
   * that stops work included, drew in cyan. Exactly inverted.
   */
  it('draws one ambient mark, with no per-severity override', () => {
    assert.equal(
      new RegExp(`\\[${AUDIT_SEVERITY_ATTRIBUTE}='[a-z-]+'\\]`).test(css),
      false,
      'a per-severity bar override is back; §17d states one ambient treatment',
    );
  });
});

/**
 * A TOKEN IN THE WRONG POSITION IS DROPPED SILENTLY, and the sheet stays green.
 *
 * `--ig-tint-fill` and `--ig-tint-border` are PERCENTAGES — 8% and 30% — for
 * `color-mix` to consume. Handed to `background` or `border-color` directly they
 * are invalid, the browser drops the declaration, and the element renders with
 * no fill and no border. That shipped once here: the edit-mode pill drew as bare
 * text, and every existing check passed, because nothing about it was a hex
 * literal and the class was styled.
 */
describe('the zone rules reach their corners', () => {
  const css = withoutComments(workspaceStylesheet);

  it('leaves the three-zone grid no gap, so no seam stops short of the next', () => {
    // THE DEFECT A GAP CAUSES HERE IS NOT SPACING, IT IS BROKEN JOINERY. The
    // seams on this surface are drawn rules on the zones themselves — the
    // header's border-bottom, the rail's border-right, the inspector's
    // border-left, the canvas toolbar's border-bottom. A track gap puts ground
    // BETWEEN those elements, so every rule ends a gap's width from the one it
    // should have met: three lines under the header that never touch it, and a
    // toolbar rule floating clear of both vertical rules beside it.
    //
    // THE INSET IS EACH ZONE'S OWN, and that is the property worth keeping
    // rather than the gap: content padding separates text from a rule while
    // leaving the rule's own geometry alone, which is the whole difference.
    const block = /\.ig-workspace \{([^}]*)\}/.exec(css);
    assert.ok(block, 'the workspace root no longer has a rule of its own');
    assert.equal(
      /(^|[\s;])(gap|row-gap|column-gap):/.test(block[1] as string),
      false,
      'a gap on the zone grid pulls every seam away from the corner it should meet',
    );
  });

  it('draws each seam on the zone it belongs to, so the tracks stay flush', () => {
    // Stated as the positive half of the rule above: the lines exist, they are
    // simply on the zones rather than in the space between them. If a future
    // pass moves a seam onto a spacer element, this fails and the reasoning
    // above has to be reconsidered rather than silently dropped.
    for (const [selector, side] of [
      ["\\.ig-zone\\[data-zone='rail'\\]", 'border-right'],
      ["\\.ig-zone\\[data-zone='inspector'\\]", 'border-left'],
      ['\\.ig-workspace-header', 'border-bottom'],
      ['\\.ig-canvas-toolbar', 'border-bottom'],
    ] as const) {
      // The zone's OWN rule, at the top level: a layout's override of the zone
      // (#330's wide `.no-insp`) is not where its seam is drawn.
      const block = new RegExp(`^${selector} \\{([^}]*)\\}`, 'm').exec(css);
      assert.ok(block, `${selector} no longer has a rule of its own`);
      assert.match(block[1] as string, new RegExp(`${side}:`), `${selector} no longer draws its seam`);
    }
  });

  it('#308 q352 draws every separator as the 1px hairline role, and keeps the 1.5 stroke for what is not a separator', () => {
    // A one-sided border is a separator: a seam between zones, a head over a
    // list, a line between rows. The boards draw each as a 1px border-hairline.
    const sided = [...withoutComments(css).matchAll(/border-(?:top|right|bottom|left):\s*var\(--ig-[a-z-]+\) solid var\(--ig-[a-z-]+\);/g)].map(
      ([declaration]) => declaration,
    );
    assert.ok(sided.length >= 10, 'the separators went missing');
    for (const declaration of sided) assert.match(declaration, /var\(--ig-hairline-width\) solid var\(--ig-hairline\)/, declaration);
  });
});

describe('the tint tokens are only used where they mean something', () => {
  const css = withoutComments(workspaceStylesheet);

  it('never hands a percentage token to a property that wants a colour', () => {
    for (const token of ['--ig-tint-fill', '--ig-tint-border']) {
      for (const use of css.matchAll(new RegExp(`[^;{}]*var\\(${token}\\)[^;{}]*`, 'g'))) {
        assert.match(
          use[0],
          /color-mix\(/,
          `${token} is used outside color-mix, where it is invalid and dropped: ${use[0].trim()}`,
        );
      }
    }
  });
});

describe('the stylesheet and the markup account for each other', () => {
  const css = withoutComments(workspaceStylesheet);
  const styled = new Set([...css.matchAll(/\.(ig-[a-z0-9-]+)/g)].map((match) => match[1] ?? ''));

  it('styles the selectors this package actually renders, and no others', () => {
    // Derived from the rendered markup rather than from a list kept by hand, so
    // a rule for a class nothing emits cannot survive here.
    assert.ok(styled.size > 0, 'the stylesheet declares no rules at all');
    assert.deepEqual([...styled].filter((name) => !EMITTED.has(name)), []);
  });

  it('leaves nothing this surface adds unstyled', () => {
    // The other direction: a class emitted with no rule of its own is unstyled
    // on a host that installs this stylesheet. The composed leaves' own classes
    // are excluded — they are those leaves' to style, and their sheets ship
    // alongside this one.
    assert.ok(COMPOSED.size > 0, 'the composed leaves emitted no classes at all');
    assert.deepEqual(
      [...EMITTED].filter(
        (name) => name.startsWith('ig-') && !COMPOSED.has(name) && !styled.has(name),
      ),
      [],
    );
  });
});

/**
 * #177's other half: the zone stays ONE scroll track.
 *
 * `.ig-chrome` is a third sibling `mountWorkspace` appends to this zone, and it
 * was clipped the one time the zone was made a multi-pane layout — a flex
 * column with `overflow: hidden`, each sibling scrolling itself. The audit's
 * share is declared on the REGION that holds §17d's two surfaces, which needs no
 * such layout, so this test is the guard that the layout does not come back:
 * while the zone is a single `overflow-y: auto` track, there is no arrangement
 * in which a sibling that declares no share of its own can be cut off.
 */
describe("the inspector zone stays one track, so the mount's chrome cannot be clipped", () => {
  // The zone's own top-level rule, not a layout's override of it (#330).
  const zone = /^\.ig-zone\[data-zone='inspector'\]\s*\{([^}]*)\}/m.exec(
    withoutComments(workspaceStylesheet),
  )?.[1];

  it('scrolls as a single track', () => {
    assert.ok(zone !== undefined, 'the inspector zone rule is gone');
    assert.match(zone, /overflow-y:\s*auto\s*;/);
  });

  it('is not a multi-pane layout', () => {
    // THE THREE DECLARATIONS THAT MADE THE PANES, named individually so the
    // failure says which one came back. `display: flex` plus a hidden overflow
    // is what stopped the zone scrolling its own children; a height cap on the
    // zone would strand them the same way from the other side.
    assert.ok(zone !== undefined);
    assert.equal(/display:\s*flex/.test(zone), false, 'the zone became a flex container again');
    assert.equal(/overflow(?:-y)?:\s*hidden/.test(zone), false, 'the zone stopped scrolling');
    assert.equal(/max-height/.test(zone), false, 'the zone capped itself');
  });

  const shareRules = ((): string[] => {
    // ALL OF THEM, NOT THE FIRST. The cascade is how a green test is wrong about
    // a property: a later rule setting `max-height: none` silently wins and a
    // check that stops at the first match never sees it.
    const css = withoutComments(workspaceStylesheet);
    const found: string[] = [];
    for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const selectors = (match[1] ?? '').split(',').map((one) => one.trim());
      if (selectors.includes('.ig-workspace > .ig-audit-overlay')) found.push(match[2] ?? '');
    }
    return found;
  })();

  it('declares the overlay exactly once, and scoped to the workspace\u2019s own child (#334)', () => {
    // SCOPED IS THE POINT, not incidental, and the argument survived the move
    // from the inspector intact. `renderAuditPanel`, `renderEncodingRefusedBlock`
    // and `auditStylesheet` are all public exports, so a consumer can draw
    // either surface outside `renderWorkspace` — and an absolutely positioned
    // rule reaching one there would anchor it to the PAGE, which is a worse
    // failure than the inner scrollbar the old unscoped cap would have caused.
    assert.deepEqual(shareRules.length, 1, `the sheet has ${shareRules.length} rules for the overlay`);
    assert.equal(
      /\n\.ig-audit-overlay\s*\{/.test(withoutComments(workspaceStylesheet)),
      false,
      'the overlay was declared unscoped, so it reaches a standalone panel too',
    );
  });

  it('bounds the overlay by the canvas, which is what keeps it off the rail', () => {
    // #177's "HALF THE COLUMN" IS GONE, AND NOT BECAUSE IT WAS RELAXED. That
    // bound existed because the audit SHARED the inspector column with the
    // selection; `RULINGS.md` §3 took it out of that column entirely — *"The
    // panel is not a fourth zone"* — so there is no longer a sibling for it to
    // take space from, and a 50% cap would now just be an arbitrary half of a
    // zone it floats over.
    //
    // WHAT REPLACES IT IS THE CONSTRAINT §3 ACTUALLY STATES: the overlay never
    // covers the rail. That is enforced structurally — the rail is a different
    // grid area and this is positioned against the canvas — and the cap here is
    // what stops it overflowing the zone it is anchored in.
    const share = shareRules[0];
    assert.ok(share !== undefined, 'the overlay declares no bound at all');
    const bound = /max-height:\s*([^;]+);/.exec(share)?.[1]?.trim();
    assert.ok(bound !== undefined, 'the overlay rule sets no cap');
    assert.match(bound, /100%/, `bounded by its zone, not by a guess; this says ${bound}`);
    // POSITIONED AGAINST THE ZONE, which is the half that keeps it off the
    // rail. Without this the cap above is measured against the page.
    assert.match(share, /position:\s*absolute\s*;/);
    const canvasZone = /\.ig-zone\[data-zone='canvas'\]\s*\{([^}]*)\}/.exec(
      withoutComments(workspaceStylesheet),
    )?.[1];
    assert.ok(canvasZone !== undefined, 'the canvas zone rule is gone');
    assert.match(
      canvasZone,
      /position:\s*relative\s*;/,
      'the canvas is not a containing block, so the overlay anchors to the page and can cross the rail',
    );
  });

  it('bounds the audit ONCE, however many surfaces it holds', () => {
    // #177's RULE IS "EXACTLY ONE SIBLING OF THIS ZONE IS BOUNDED", AND §17d NOW
    // HAS TWO SURFACES. `audit/refused.ts` draws the fourth class outside the
    // findings list, so bounding each of them at half the column would let the
    // two take ALL of it between them and push the selection detail entirely
    // below the fold — worse than the state #177 fixed rather than a smaller
    // version of it. The bound moved up to the region that holds both; neither
    // leaf may re-declare one, in either stylesheet.
    const sheets: readonly (readonly [string, string])[] = [
      ['workspace', withoutComments(workspaceStylesheet)],
      ['audit', withoutComments(auditStylesheet)],
    ];
    for (const [name, css] of sheets) {
      for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const selectors = (match[1] ?? '').split(',').map((one) => one.trim());
        const sized = selectors.some(
          (one) => one.endsWith('.ig-audit-panel') || one.endsWith('.ig-audit-refused'),
        );
        if (!sized) continue;
        assert.equal(
          /max-height/.test(match[2] ?? ''),
          false,
          `${name} sheet sizes a leaf: ${match[1] ?? ''}`,
        );
      }
    }
  });

  it('measures the overlay on the box it actually draws, and scrolls past it', () => {
    // BORDER-BOX IS NOT INHERITED AND IS SILENT WHEN ABSENT. The universal reset
    // in this codebase is scoped to `.ig-viewer` descendants and this panel is a
    // sibling of the rail's viewer, so without the declaration the half is
    // measured on the content box and the padding and border push the drawn box
    // past it — wrong by one padding pair and a stroke, and nothing looks broken.
    //
    // The scrolling is on the REGION rather than a list inside it: a list has no
    // horizontal padding, so a scroll container there computes overflow-x to
    // auto and clips the focus ring on every card control.
    const share = shareRules[0];
    assert.ok(share !== undefined);
    assert.match(share, /box-sizing:\s*border-box\s*;/);
    assert.match(share, /overflow(?:-y)?:\s*auto\b/);
  });

  it('lets the overlay scroll rather than squeezing the surfaces inside it', () => {
    // MEASURED IN A BROWSER, NOT REASONED ABOUT. Both audit leaves declare
    // `min-height: 0` — correct for each of them, because each was once the
    // scroll container itself — and in a bounded flex column that is precisely
    // the licence to lay them out shorter than their content. With a refusal and
    // five findings the block was drawn 54px tall around 131px of content, and
    // because a leaf's own overflow is visible it PAINTED OVER the panel beneath
    // it. Nothing threw, no test failed, and the markup was correct: the two
    // surfaces were simply drawn on top of each other.
    //
    // So the members do not shrink, and the overflow the overlay already
    // declares is what absorbs the difference.
    //
    // THE MOVE TO THE CANVAS DID NOT RETIRE THIS. The overlay is still a
    // bounded flex column holding the same two leaves, so the squeeze is still
    // available to it — only the box doing the bounding changed.
    const css = withoutComments(workspaceStylesheet);
    const members: string[] = [];
    for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      const selectors = (match[1] ?? '').split(',').map((one) => one.trim());
      if (selectors.includes('.ig-workspace > .ig-audit-overlay > *')) {
        members.push(match[2] ?? '');
      }
    }
    assert.equal(members.length, 1, `the sheet has ${members.length} rules for the overlay's members`);
    // THE VALUE, not the property: `flex-shrink: 1` is the default and restores
    // the defect in full while passing any check that only asks whether the
    // declaration is present.
    const shrink = /flex-shrink:\s*([^;]+);/.exec(members[0] ?? '')?.[1]?.trim();
    assert.equal(shrink, '0', `the overlay's members shrink again (flex-shrink: ${String(shrink)})`);
  });

  it('gives the selection detail no share to be squeezed out of', () => {
    // `.ig-inspector` and the chrome both stay unbounded members of the track:
    // only the audit region declares a share. A cap here would be attempt one
    // arriving on the other sibling.
    const inspector = /\.ig-inspector\s*\{([^}]*)\}/.exec(withoutComments(workspaceStylesheet))?.[1];
    assert.ok(inspector !== undefined, 'the inspector rule is gone');
    assert.equal(/max-height/.test(inspector), false);
    assert.equal(/overflow/.test(inspector), false);
  });
});

/**
 * A reading of the cascade, shared by every test below that asks what the sheet
 * declares on an element.
 *
 * jsdom applies no stylesheet, so this evaluates it: every container block whose
 * condition holds at one width, then specificity, `!important` and source order.
 */
type Rule = { readonly selector: string; readonly body: string };
/** The properties the reading reads, as a declaration names them; a ground is either background form. */
const PROPERTIES = {
  display: 'display',
  visibility: 'visibility',
  background: 'background(?:-color)?',
  color: 'color',
  opacity: 'opacity',
  filter: 'filter',
} as const;
type Property = keyof typeof PROPERTIES;
// Container conditions are single-sided, so at one width every block whose
// condition holds applies at once, in source order.
const holds = (prelude: string, width: number): boolean => {
  const band = /\((?:width\s*(<|>=)|(max|min)-width:)\s*(\d+(?:\.\d+)?)px\)/.exec(prelude);
  assert.ok(band !== null, `an unread container condition: ${prelude}`);
  const limit = Number(band[3]);
  const operator = band[1] ?? (band[2] === 'max' ? '<=' : '>=');
  if (operator === '<') return width < limit;
  if (operator === '<=') return width <= limit;
  return width >= limit;
};
const rulesAt = (css: string, width: number): Rule[] => {
  const rules: Rule[] = [];
  let at = 0;
  for (let open = css.indexOf('{'); open !== -1; open = css.indexOf('{', at)) {
    let depth = 0;
    let close = open;
    for (; close < css.length; close += 1) {
      if (css[close] === '{') depth += 1;
      if (css[close] === '}') depth -= 1;
      if (depth === 0) break;
    }
    const prelude = css.slice(at, open).trim();
    const body = css.slice(open + 1, close);
    at = close + 1;
    if (prelude.startsWith('@container ig-workspace')) {
      if (holds(prelude, width)) rules.push(...rulesAt(body, width));
    } else if (!prelude.startsWith('@')) {
      rules.push({ selector: prelude, body });
    }
  }
  return rules;
};
const selectorsOf = (list: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  [...list].forEach((char, index) => {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      out.push(list.slice(start, index).trim());
      start = index + 1;
    }
  });
  return [...out, list.slice(start).trim()];
};
// The cascade order: the more specific selector wins, then the later rule.
const specificity = (selector: string): number =>
  (selector.match(/#[\w-]+/g)?.length ?? 0) * 10000 +
  (selector.match(/\.[\w-]+|\[[^\]]*\]|:(?!not\(|is\(|where\()[\w-]+/g)?.length ?? 0) * 100 +
  (selector.match(/(?:^|[\s>+~(])[a-z][\w-]*/g)?.length ?? 0);
const declaredOf = (element: Element, rules: readonly Rule[], property: Property): string | undefined => {
  const declaration = new RegExp(`(?:^|[;\\s])${PROPERTIES[property]}\\s*:\\s*([^;]+)`, 'g');
  let winner: { rank: number; value: string } | undefined;
  for (const rule of rules) {
    const value = [...rule.body.matchAll(declaration)].pop()?.[1]?.trim();
    if (value === undefined) continue;
    for (const selector of selectorsOf(rule.selector)) {
      if (selector.includes('::')) continue;
      let matches = false;
      try {
        matches = element.matches(selector);
      } catch {
        matches = false;
      }
      const rank = specificity(selector) + (value.includes('!important') ? 1_000_000 : 0);
      if (matches && (winner === undefined || rank >= winner.rank)) winner = { rank, value };
    }
  }
  return winner?.value;
};
const pageOf = (markup: string): Document =>
  new JSDOM(`<!doctype html><html><body><div class="ig-mount">${markup}</div></body></html>`).window.document;

/**
 * The layout under 640, and the three wider layouts it must leave alone.
 *
 * jsdom applies no stylesheet, so the tests below evaluate the sheet's
 * `display` and `visibility` rules themselves: every container block whose
 * condition holds at one width, then the cascade's specificity and source
 * order, then the ancestors. It reads only what decides whether a part is
 * drawn at all.
 */
describe('the layout under 640', () => {
  const sheet = workspaceStylesheet.replace(/\/\*[\s\S]*?\*\//g, '');
  // display:none on any ancestor hides whatever its children declare, while
  // visibility is inherited, so the nearest box that declares it decides.
  const hidden = (element: Element, rules: readonly Rule[]): boolean => {
    let visibility: string | undefined;
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const display = declaredOf(node, rules, 'display');
      if (display === 'none' || (display === undefined && node.hasAttribute('hidden'))) return true;
      visibility ??= declaredOf(node, rules, 'visibility');
    }
    return visibility === 'hidden';
  };
  const zone = (page: Document, name: string): Element =>
    page.querySelector(`[data-zone="${name}"]`) ?? assert.fail(`no ${name} zone`);

  it('R4 places one under-640 container block after the width < 800px block', () => {
    const css = withoutComments(workspaceStylesheet);
    const narrowest = css.indexOf('@container ig-workspace (width < 800px)');
    const phone = css.indexOf('@container ig-workspace (width < 640px)');
    // The issue: "Add `@container ig-workspace (width < 640px)` after the `width < 1120px` block in packages/editor/src/workspace/styles.ts."
    assert.notEqual(phone, -1, 'no under-640 block');
    assert.ok(
      phone > narrowest + containerBlock(css, 'width < 800px').length,
      'the under-640 block does not follow the width < 800px block, so the wider rules would win',
    );
    assert.equal(css.split('@container ig-workspace (width < 640px)').length, 2, 'the under-640 block is declared twice');
    assert.notEqual(containerBlock(css, 'width < 640px').trim(), '', 'the under-640 block is empty');
  });

  it('R1 under 640px each narrow tab shows only the view it names, under the tabs', () => {
    const backlog = backlogOf(6);
    const rules = rulesAt(sheet, 600);
    const tabs = [
      { tab: 'order', shows: 'rail', options: { narrowView: 'order', canvas: 'neighbourhood' } },
      { tab: 'related', shows: 'canvas', options: { narrowView: 'canvas', canvas: 'neighbourhood' } },
      { tab: 'sub-issues', shows: 'canvas', options: { narrowView: 'canvas', canvas: 'tree' } },
    ] as const;
    for (const { tab, shows, options } of tabs) {
      const page = pageOf(renderWorkspace(backlog, { words: WORKSPACE_WORDS, ...options }).markup);
      assert.equal(page.querySelector('[data-tab]')?.getAttribute('data-tab'), tab);
      const tablist = page.querySelector('[role="tablist"]') ?? assert.fail('no tablist');
      // "Under 640px the workspace shows one of Order, Related groups and Sub-issues at a time, under tabs"
      assert.equal(hidden(tablist, rules), false, `${tab}: the tabs are hidden`);
      assert.equal(hidden(zone(page, 'header'), rules), false, `${tab}: the header is hidden`);
      assert.equal(hidden(zone(page, 'rail'), rules), shows !== 'rail', `${tab}: the rail zone`);
      assert.equal(hidden(zone(page, 'canvas'), rules), shows !== 'canvas', `${tab}: the canvas zone`);
      assert.equal(hidden(zone(page, 'inspector'), rules), true, `${tab}: the inspector zone is drawn`);
      assert.equal(ZONES.length, 4);
      for (const strip of page.querySelectorAll('.ig-canvas-strip')) {
        assert.equal(hidden(strip, rules), true, `${tab}: the canvas strip is drawn`);
      }
      const children = [...zone(page, 'canvas').children];
      const list = children.filter((child) => [WORKSPACE_WORDS.narrow.noSelection, WORKSPACE_WORDS.narrow.nothingRelated].some((word) => (child.textContent ?? '').includes(word)));
      if (tab === 'related') {
        assert.equal(list.length, 1, 'the Related groups list is not one child of the canvas zone');
        assert.deepEqual(
          children.filter((child) => !hidden(child, rules)),
          list,
          'the Related groups tab shows more of the canvas zone than its list',
        );
      } else {
        for (const child of list) assert.equal(hidden(child, rules), true, `${tab}: the Related groups list is drawn`);
      }
    }
  });

  it('#303 past 60 the list stands in for the graph at every width, under its one line, and under 640 the line goes', () => {
    // RULES, Graphs, Dense neighbourhoods: "Related groups lists them as it does under 640, under
    // one line in small text-muted ... Under 640 it is the list as always, with no line."
    const options = { words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0001' } } as const;
    const cases = [
      { width: 1500, options },
      { width: 1200, options: { ...options, canvasOpen: true } },
      { width: 900, options: { ...options, canvasOpen: true } },
      { width: 600, options: { ...options, narrowView: 'canvas', canvas: 'neighbourhood' } },
    ] as const;
    for (const { width, options: each } of cases) {
      const rules = rulesAt(sheet, width);
      const page = pageOf(renderWorkspace(PAST_BUDGET, each).markup);
      const canvas = zone(page, 'canvas');
      const list = canvas.querySelector(':scope > .ig-related[data-over="true"]') ?? assert.fail('no list in the graph’s place');
      const line = canvas.querySelector(':scope > .ig-related-over') ?? assert.fail('no line over the list');
      assert.equal(hidden(list, rules), false, `at ${String(width)} the list is hidden`);
      assert.equal(hidden(line, rules), width < 640, `at ${String(width)} the line`);
      assert.equal(canvas.querySelector('[data-projection="graph"]'), null, `at ${String(width)} a graph was drawn`);
    }
    // The board's .ig-over: small muted text with a hairline under it.
    const over = withoutComments(workspaceStylesheet).match(/(?:^|\n)\.ig-related-over\s*\{([^}]*)\}/)?.[1] ?? assert.fail('no rule for the line');
    assert.match(over, /color:\s*var\(--ig-text-muted\);/);
    assert.match(over, /font-size:\s*var\(--ig-font-size-small\);/);
    assert.match(over, /border-bottom:\s*var\(--ig-hairline-width\) solid var\(--ig-hairline\);/);
  });

  it('R1 under 640px the Sub-issues tab draws the tree and the toolbar the mount puts in the canvas zone', () => {
    const backlog = backlogOf(6);
    const rules = rulesAt(sheet, 600);
    const page = pageOf(
      renderWorkspace(backlog, { words: WORKSPACE_WORDS, narrowView: 'canvas', canvas: 'tree' }).markup,
    );
    // AS THE MOUNT LEAVES IT in tree mode: the zone's markup replaced by the
    // viewer's tree, and the toolbar put back as its first child. The render
    // starts collapsed to the strip, and the block for that hides every child
    // but the strip, so this is the state the tab's own rules must undo.
    const canvas = zone(page, 'canvas');
    const toolbar = canvas.querySelector(':scope > .ig-canvas-toolbar') ?? assert.fail('no canvas toolbar');
    canvas.innerHTML = renderViewer(backlog, { projection: 'tree', chrome: false, frame: false }).markup;
    canvas.prepend(toolbar);
    assert.equal(page.querySelector('[data-canvas]')?.getAttribute('data-canvas'), 'strip');
    assert.ok(canvas.querySelector('.ig-tree') !== null, 'the tree drew no .ig-tree');
    for (const child of canvas.children) {
      assert.equal(hidden(child, rules), false, `sub-issues: the canvas zone's ${child.className} is hidden`);
    }
    assert.equal(declaredOf(toolbar, rules, 'display'), 'flex', 'sub-issues: the toolbar is not drawn as its row');
  });

  it('R1 R3 the middle zone switch is drawn at 640 and wider and hidden under 640, with no empty row left behind', () => {
    const backlog = backlogOf(6);
    const { canvas: _canvas, ...wordsWithoutCanvas } = WORKSPACE_WORDS;
    // AT 640 AND WIDER, on an open canvas so the collapsed one below 1120 does not hide the zone
    // for its own reason.
    for (const width of [640, 1120, 1440]) {
      const page = pageOf(renderWorkspace(backlog, { words: WORKSPACE_WORDS, canvasOpen: true }).markup);
      const canvasSwitch = page.querySelector('[data-zone="canvas"] .ig-canvas-switch') ?? assert.fail('no switch');
      assert.equal(hidden(canvasSwitch, rulesAt(sheet, width)), false, `the switch is hidden at ${String(width)}`);
    }
    // UNDER 640, ON THE SUB-ISSUES TAB AS THE MOUNT LEAVES IT, which is where the sheet draws the
    // toolbar: the tree in the zone and the toolbar put back first. A worded toolbar stays a row
    // with its caption and pill; one holding the switch alone would be an empty band, so it goes.
    const rules = rulesAt(sheet, 600);
    for (const [words, drawn] of [
      [WORKSPACE_WORDS, true],
      [wordsWithoutCanvas, false],
    ] as const) {
      const page = pageOf(renderWorkspace(backlog, { words, narrowView: 'canvas', canvas: 'tree' }).markup);
      const canvas = zone(page, 'canvas');
      const toolbar = canvas.querySelector(':scope > .ig-canvas-toolbar') ?? assert.fail('no canvas toolbar');
      canvas.innerHTML = renderViewer(backlog, { projection: 'tree', chrome: false, frame: false }).markup;
      canvas.prepend(toolbar);
      const canvasSwitch = toolbar.querySelector('.ig-canvas-switch') ?? assert.fail('no switch');
      assert.equal(hidden(canvasSwitch, rules), true, 'the switch is drawn under 640');
      assert.equal(hidden(toolbar, rules), !drawn, drawn ? 'the worded toolbar is hidden' : 'an empty toolbar band is drawn');
    }
  });

  it('R1 under 640px the Order tab shows findings opened from the header, above the order (#334)', () => {
    const rules = rulesAt(sheet, 600);
    const page = pageOf(
      renderWorkspace(DOCUMENT, {
        words: WORKSPACE_WORDS,
        narrowView: 'order',
        auditOpen: true,
        audit: {
          document: {
            issues: [
              { ref: 'i0001', title: 'issue i0001', state: 'open' as const },
              { ref: 'i0002', title: 'issue i0002', state: 'closed' as const },
            ],
            edges: [{ id: 'blocked-by|i0001|i0002', kind: 'blocked-by' as const, from: 'i0001', to: 'i0002' }],
          },
          graph: { cycles: [], duplicateCanonical: () => null },
        },
      }).markup,
    );
    assert.equal(page.querySelector('[data-tab]')?.getAttribute('data-tab'), 'order');
    const canvas = zone(page, 'canvas');
    // THE WORKSPACE'S OWN CHILD SINCE #334, so the canvas zone it is not in can stay hidden.
    const overlay = page.querySelector('.ig-workspace > .ig-audit-overlay') ?? assert.fail('no audit overlay');
    assert.equal(hidden(overlay, rules), false, 'order: the opened findings are hidden');
    assert.equal(hidden(zone(page, 'rail'), rules), false, 'order: the rail is hidden');
    for (const child of canvas.children) {
      assert.equal(hidden(child, rules), true, `order: the canvas zone's ${child.className} is drawn`);
    }
  });

  it('R3 at 640px and wider the narrow tabs and list stay hidden and no tab changes which zones draw', () => {
    const backlog = backlogOf(6);
    // A render that names no narrow state, then one per tab.
    const renders = [
      {},
      { narrowView: 'order', canvas: 'neighbourhood' },
      { narrowView: 'canvas', canvas: 'neighbourhood' },
      { narrowView: 'canvas', canvas: 'tree' },
    ] as const;
    // "The three layouts at 640px and above are unchanged"
    for (const width of [700, 1200, 1500]) {
      const rules = rulesAt(sheet, width);
      let lists = 0;
      const drawn = renders.map((options) => {
        const page = pageOf(renderWorkspace(backlog, { words: WORKSPACE_WORDS, ...options }).markup);
        const tablist = page.querySelector('[role="tablist"]') ?? assert.fail('no tablist');
        assert.equal(hidden(tablist, rules), true, `at ${String(width)} the narrow tabs are drawn`);
        for (const child of [...zone(page, 'canvas').children]) {
          if (![WORKSPACE_WORDS.narrow.noSelection, WORKSPACE_WORDS.narrow.nothingRelated].some((word) => (child.textContent ?? '').includes(word))) continue;
          lists += 1;
          assert.equal(hidden(child, rules), true, `at ${String(width)} the Related groups list is drawn`);
        }
        return ZONES.map((name) => `${name}:${hidden(zone(page, name), rules) ? 'hidden' : 'drawn'}`);
      });
      assert.ok(lists > 0, 'no render drew the Related groups list to check');
      for (const zones of drawn) {
        assert.deepEqual(zones, drawn[0], `at ${String(width)} the narrow state changes which zones draw`);
      }
      assert.ok(drawn[0]?.includes('rail:drawn'), `at ${String(width)} the rail yields`);
    }
  });

  it('R4 the under-640 block lays the workspace out in one column while the three bands still read as three layouts', () => {
    const css = withoutComments(workspaceStylesheet);
    // "Add `@container ig-workspace (width < 640px)` after the `width < 1120px` block in packages/editor/src/workspace/styles.ts. Assert it in packages/editor/src/workspace/styles.test.ts beside the three bands, which keep their current assertions."
    const narrowest = containerBlock(css, 'width < 640px');
    const template = narrowest.match(/(?:^|\n)\s*\.ig-workspace\s*\{[^}]*grid-template-columns:([^;]*);/);
    assert.ok(template !== null, 'the under-640 block sets no column template');
    const tracks: string[] = [];
    let depth = 0;
    let current = '';
    for (const char of (template[1] ?? '').trim()) {
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
      if (/\s/.test(char) && depth === 0) {
        if (current !== '') tracks.push(current);
        current = '';
      } else {
        current += char;
      }
    }
    if (current !== '') tracks.push(current);
    assert.equal(tracks.length, 1, `the under-640 layout draws ${String(tracks.length)} columns: ${tracks.join(' ')}`);
    assert.deepEqual(
      layoutBands(css).map((band) => band.condition),
      [`width >= ${ZONES_FIT}px`, `width < ${ZONES_FIT}px`, `width < ${GRAPH_FOLDS_BELOW}px`],
    );
  });

  it('R1 draws the log under the head, with its failed write, at every width and on every narrow tab', () => {
    const failed = {
      kind: 'failed',
      mutationId: 'm-unselected',
      edgeId: 'blocked-by|i0003|i0004',
      carrier: 'i0003',
      write: { op: 'create', edge: { id: 'blocked-by|i0003|i0004', kind: 'blocked-by', from: 'i0003', to: 'i0004' } },
      reason: 'the tracker was unreachable',
    } as const;
    const tabs = [
      { narrowView: 'order', canvas: 'neighbourhood' },
      { narrowView: 'canvas', canvas: 'neighbourhood' },
      { narrowView: 'canvas', canvas: 'tree' },
    ] as const;
    // One width inside each band: under 640, under 1120, under 1360, and the wide layout.
    for (const width of [600, 1000, 1200, 1500]) {
      const rules = rulesAt(sheet, width);
      for (const options of tabs) {
        const page = pageOf(
          renderWorkspace(DOCUMENT, { words: WORKSPACE_WORDS, log: [failed], ...options }).markup,
        );
        const log = page.querySelector('.ig-workspace-log') ?? assert.fail('no log was drawn');
        // The issue: "A log sits under the workspace head, at every width."
        assert.equal(log.parentElement, zone(page, 'header'), 'the log is not a child of the header zone');
        assert.equal(hidden(log, rules), false, `at ${String(width)} on ${options.narrowView} the log is hidden`);
        const card = log.querySelector('.ig-recovery[data-ig-state="failed"]') ?? assert.fail('the log drew no failed write');
        assert.equal(hidden(card, rules), false, `at ${String(width)} the failed write in the log is hidden`);
      }
    }
  });
});

describe('the log under the head stays bounded, and its saved line stays quiet', () => {
  const ruleBody = (css: string, selector: string): string => {
    const at = css.indexOf(`\n${selector} {`);
    assert.notEqual(at, -1, `no ${selector} rule`);
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  };

  it('bounds the log in type units and lets it scroll past the bound', () => {
    const log = ruleBody(withoutComments(workspaceStylesheet), '.ig-workspace-log');
    // A long batch of failed writes must not push the view zone off a phone screen.
    assert.match(log, /max-height:\s*calc\([^;]*var\(--ig-font-size\)[^;]*\);/);
    assert.match(log, /overflow-y:\s*auto;/);
  });

  it('draws every word of the saved line in the log in --ig-text-muted', () => {
    // Text colour inherits, so the nearest element that declares one decides.
    const mutedColourOf = (rules: readonly Rule[], element: Element): string | undefined => {
      for (let node: Element | null = element; node !== null; node = node.parentElement) {
        const value = declaredOf(node, rules, 'color');
        if (value !== undefined) return value;
      }
      return undefined;
    };
    const moved = diffOrder(orderOf(['i0001', 'i0002', 'i0003']), orderOf(['i0002', 'i0001', 'i0003']), editOf());
    const unchanged = diffOrder(orderOf(['i0001', 'i0002']), orderOf(['i0001', 'i0002']), editOf());
    for (const change of [moved, unchanged]) {
      const result = renderWorkspace(DOCUMENT, { words: { ...WORKSPACE_WORDS, change: CHANGE_WORDS }, change });
      const rules = rulesAt(withoutComments(result.styles), 1500);
      const line =
        pageOf(result.markup).querySelector('.ig-workspace-log .ig-change-line') ?? assert.fail('no saved line in the log');
      const texts = [...line.querySelectorAll('*')].filter((node) => node.children.length === 0);
      assert.ok(texts.length > 0, 'the saved line drew no words');
      // The issue: "A saved change says what it did to the order, in `text-muted`, until it is dismissed"
      for (const text of texts) {
        assert.equal(mutedColourOf(rules, text), 'var(--ig-text-muted)', `the ${text.className} colour`);
      }
    }
  });

  it('separates the facets of the saved line with a generated dot, never one in the markup', () => {
    const css = withoutComments(reevaluateStylesheet);
    assert.match(ruleBody(css, '.ig-change-part + .ig-change-part::before'), /content:\s*'·'/);
    const result = renderWorkspace(DOCUMENT, {
      words: { ...WORKSPACE_WORDS, change: CHANGE_WORDS },
      change: diffOrder(orderOf(['i0001', 'i0002', 'i0003']), orderOf(['i0002', 'i0001', 'i0003']), editOf()),
    });
    const line = pageOf(result.markup).querySelector('.ig-change-line') ?? assert.fail('no saved line was drawn');
    assert.ok(line.querySelectorAll('.ig-change-part').length > 0, 'the saved line drew no facets');
    assert.equal((line.textContent ?? '').includes('·'), false, 'the markup carries a separator of its own');
  });
});

describe('the held rail greys by its hue tokens, never by a filter', () => {
  it('redefines every hue token to the muted grey on the rail zone, and declares nothing else', () => {
    // Redefined tokens are inherited, so every station, badge and line in the
    // rail that reads a hue turns grey, and the rail's text keeps its contrast.
    const held = withoutComments(workspaceStylesheet).match(
      /\.ig-workspace\[data-order='held'\] \.ig-zone\[data-zone='rail'\] \.ig-viewer\s*\{([^}]*)\}/,
    )?.[1];
    assert.ok(held !== undefined, 'nothing greys the held rail');
    assert.ok(HELD_RAIL_GREY.has('--ig-station-ready'), 'the expected hues hold no station hue');
    assert.ok(HELD_RAIL_GREY.has('--ig-state-failed'), 'the expected hues hold no write-state hue');
    assert.deepEqual(heldRuleDeclarations(held), HELD_RAIL_GREY);
    assert.equal(/(^|;)\s*color:/.test(held), false, 'a bare colour the descendants override');
  });
});

describe('the workspace styles fade no text', () => {
  it('declare no opacity and no filter once comments are stripped', () => {
    // "No text in either package is dimmed by opacity"
    // A held order, so the scan covers the render whose rail the held-order rule greys.
    const { styles } = renderWorkspace(
      backlogOf(4, { held: ['i0003'], edges: [['blocked-by', 'i0001', 'i0002']] }),
      { words: WORKSPACE_WORDS, orderStatus: 'held' },
    );
    const css = withoutComments(styles);
    // The property name is matched exactly, so stroke-opacity and fill-opacity are not counted.
    assert.deepEqual(
      [...css.matchAll(/(?:^|[;{\s])(opacity|filter)\s*:/g)].map((match) => match[1]),
      [],
      'the workspace styles still fade something by opacity or filter',
    );
    // A receded line draws by stroke-opacity, so finding it shows the viewer sheet was part of what was scanned.
    assert.match(css, /(?:^|[;{\s])stroke-opacity\s*:/);
  });
});

describe('the workspace styles draw a receded rail row like a receded card', () => {
  it('draws a receded rail row on --ig-surface-2 over a delta tint, with --ig-text-muted text and no opacity', () => {
    // The recede rules sit outside every container block, so the widest layout reads them as any width would.
    const rulesOf = (styles: string): Rule[] => rulesAt(withoutComments(styles), 1500);
    // Text colour inherits, so the nearest element that declares one decides.
    const colourOf = (rules: readonly Rule[], element: Element): string | undefined => {
      for (let node: Element | null = element; node !== null; node = node.parentElement) {
        const value = declaredOf(node, rules, 'color');
        if (value !== undefined) return value;
      }
      return undefined;
    };

    // i0006 is excluded, so it draws as a footer row. The change tints the two ranked rows that swap and the footer row that left the order.
    const backlog = backlogOf(6, { edges: [['blocked-by', 'i0001', 'i0002'], ['duplicate-of', 'i0003', 'i0006']] });
    const input = {
      ...backlog,
      order: {
        slots: backlog.order.slots.filter((slot) => slot.lead !== 'i0006'),
        excluded: [{ key: 'i0006', reason: 'duplicate-of' as const, canonical: 'i0003' }],
      },
    };
    const options = {
      words: { ...WORKSPACE_WORDS, change: CHANGE_WORDS },
      change: diffOrder(
        orderOf(['i0001', 'i0002', 'i0003', 'i0004', 'i0005', 'i0006']),
        orderOf(['i0002', 'i0001', 'i0003', 'i0004', 'i0005']),
        editOf(),
      ),
    };

    // With i0001 selected, the tinted rows i0001 and i0002 stay unreceded, so this reading of the cascade must find a tint on one of them.
    const control = renderWorkspace(input, { ...options, selection: { kind: 'issue', key: 'i0001' } });
    const controlRules = rulesOf(control.styles);
    const unreceded = [...pageOf(control.markup).querySelectorAll('.ig-slot[data-ig-delta]')].filter(
      (row) => row.getAttribute('data-recede') === null,
    );
    assert.ok(
      unreceded.some((row) => /color-mix/.test(declaredOf(row, controlRules, 'background') ?? '')),
      'no unreceded tinted row reads its tint, so this reading of the cascade proves nothing',
    );

    // i0005 has no relationships, so every other drawn row recedes, tinted ones included.
    const result = renderWorkspace(input, { ...options, selection: { kind: 'issue', key: 'i0005' } });
    const rules = rulesOf(result.styles);
    const receded = [
      ...pageOf(result.markup).querySelectorAll('.ig-slot[data-recede="true"], .ig-footer-row[data-recede="true"]'),
    ].filter((row) => row.closest('.ig-graph') === null);
    assert.ok(receded.some((row) => row.matches('.ig-slot[data-ig-delta]')), 'no receded ranked row carries a delta tint');
    assert.ok(receded.some((row) => row.matches('.ig-footer-row[data-ig-delta]')), 'no receded footer row carries a delta tint');

    // The issue: "Receded rows draw like receded cards (`--ig-surface-2`, `--ig-text-muted` text, no opacity)"
    for (const row of receded) {
      const name = `${row.className} ${row.getAttribute('data-ig-key') ?? ''}`;
      assert.match(declaredOf(row, rules, 'background') ?? '', /var\(--ig-surface-2\)/, `${name}: the ground`);
      const texts = [...row.querySelectorAll('.ig-title, .ig-id')];
      assert.ok(texts.length > 0, `${name}: draws no title and no id`);
      for (const text of texts) {
        assert.match(colourOf(rules, text) ?? '', /var\(--ig-text-muted\)/, `${name}: the ${text.className} colour`);
      }
      for (const element of [row, ...row.querySelectorAll('*')]) {
        const opacity = declaredOf(element, rules, 'opacity');
        const filter = declaredOf(element, rules, 'filter');
        assert.ok(opacity === undefined || opacity === '1', `${name}: ${element.tagName} sets opacity ${String(opacity)}`);
        assert.ok(filter === undefined || filter === 'none', `${name}: ${element.tagName} sets filter ${String(filter)}`);
      }
    }

    // The canvas graph draws footer rows too (its runner-held slots); a receded graph row takes no ground, as in layer 1.
    const graphFooter = pageOf(
      '<div class="ig-workspace"><section class="ig-viewer ig-graph"><ul><li class="ig-footer-row" data-recede="true"></li></ul></section></div>',
    ).querySelector('.ig-footer-row');
    assert.ok(graphFooter !== null, 'the graph footer row is not drawn');
    assert.doesNotMatch(declaredOf(graphFooter, rules, 'background') ?? '', /var\(--ig-surface-2\)/, 'a receded graph footer row takes a ground');
  });
});

describe("the narrow tabs are the design's Tabs part: filled, not bordered", () => {
  const css = withoutComments(workspaceStylesheet);
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
    assert.ok(body !== undefined, `no rule for ${selector}`);
    return body;
  };

  it('draws an idle tab as muted text on no fill and no border, 32 tall with 12 inline padding and the control radius', () => {
    const tab = rule('.ig-workspace .ig-narrow-tab');
    assert.match(tab, /border:\s*0;/);
    assert.match(tab, /background:\s*none;/);
    assert.match(tab, /color:\s*var\(--ig-text-muted\);/);
    assert.match(tab, /min-block-size:\s*calc\(var\(--ig-space-loose\) \* 2\);/);
    assert.match(tab, /padding:\s*0 var\(--ig-space\);/);
    assert.match(tab, /border-radius:\s*var\(--ig-radius\);/);
    assert.match(rule('.ig-workspace .ig-narrow-tabs'), /gap:\s*calc\(var\(--ig-space-micro\) \* 2\);/);
  });

  it('fills a hovered tab with the secondary fill and full text, and the selected tab with the strong fill and full text', () => {
    const hovered = rule('.ig-workspace .ig-narrow-tab:hover');
    assert.match(hovered, /background:\s*var\(--ig-surface-2\);/);
    assert.match(hovered, /color:\s*var\(--ig-text\);/);
    const selected = rule(".ig-workspace .ig-narrow-tab[aria-selected='true']");
    assert.match(selected, /background:\s*var\(--ig-surface\);/);
    assert.match(selected, /color:\s*var\(--ig-text\);/);
  });
});

describe("the middle zone switch is the design's segmented control", () => {
  const css = withoutComments(workspaceStylesheet);
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
    assert.ok(body !== undefined, `no rule for ${selector}`);
    return body;
  };

  it('draws a filled track 32 tall with 2 of padding and 2 between options, at the control radius', () => {
    const track = rule('.ig-workspace .ig-canvas-switch');
    assert.match(track, /background:\s*var\(--ig-surface-2\);/);
    assert.match(track, /block-size:\s*calc\(var\(--ig-space-loose\) \* 2\);/);
    assert.match(track, /padding:\s*var\(--ig-space-micro\);/);
    assert.match(track, /gap:\s*var\(--ig-space-micro\);/);
    assert.match(track, /border-radius:\s*var\(--ig-radius\);/);
  });

  it('draws an idle option as muted text on no fill, and the pressed one on the strong fill with full text', () => {
    const idle = rule('.ig-workspace .ig-canvas-switch-option');
    assert.match(idle, /background:\s*none;/);
    assert.match(idle, /color:\s*var\(--ig-text-muted\);/);
    assert.match(idle, /padding:\s*0 var\(--ig-space\);/);
    assert.match(idle, /font-size:\s*var\(--ig-font-size\);/, 'the options are not at the body size the board gives them');
    const pressed = rule(".ig-workspace .ig-canvas-switch-option[aria-pressed='true']");
    assert.match(pressed, /background:\s*var\(--ig-surface\);/);
    assert.match(pressed, /color:\s*var\(--ig-text\);/);
    assert.match(pressed, /font-weight:\s*var\(--ig-weight-medium\);/);
  });
});

describe("the middle zone's head is the board's .igz-head, with the count at its right", () => {
  const css = withoutComments(workspaceStylesheet);
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1];
    assert.ok(body !== undefined, `no rule for ${selector}`);
    return body;
  };

  it('is 48 tall with 16 inline padding and 12 between its parts', () => {
    const head = rule('.ig-canvas-toolbar');
    assert.match(head, /min-block-size:\s*calc\(var\(--ig-space-loose\) \* 3\);/);
    assert.match(head, /padding:\s*0 var\(--ig-space-loose\);/);
    assert.match(head, /gap:\s*var\(--ig-space\);/);
  });

  it('pushes whatever follows the switch to the right with one auto margin, and gives the pill none of its own', () => {
    assert.match(rule('.ig-workspace .ig-canvas-switch + *'), /margin-left:\s*auto;/);
    assert.equal(/margin-left/.test(rule('.ig-edit-mode')), false, 'a second auto margin splits the free space');
  });

  it('sets the count as the board sets .meta: body size, muted, tabular figures, on one line', () => {
    const count = rule('.ig-canvas-caption');
    assert.match(count, /font-size:\s*var\(--ig-font-size\);/);
    assert.match(count, /color:\s*var\(--ig-text-muted\);/);
    assert.match(count, /font-variant-numeric:\s*tabular-nums;/);
    assert.match(count, /white-space:\s*nowrap;/);
    assert.equal(/color/.test(rule('.ig-canvas-count')), false, 'the numbers are set apart from the muted count');
  });
});

describe('the Related groups tab with nothing selected (#303)', () => {
  it('shows the cards the ladder drew in place of a list it left out, and only then', () => {
    const css = withoutComments(workspaceStylesheet);
    assert.match(
      css,
      /\.ig-workspace\[data-tab='related'\]\[data-canvas\]\s*\.ig-zone\[data-zone='canvas'\]:not\(:has\(> \.ig-related\)\)\s*> \.ig-ladder \{\s*display: flex;/,
    );
  });
});

describe('the counts this sheet draws are body text with tabular figures (#254)', () => {
  // The rail footer's tally, the middle zone head's caption and its numbers,
  // and the header's adoption pair — each container and each number in it, so
  // a rule on either one cannot put the mono face or a smaller size back.
  const COUNTS = [
    '.ig-rail-footer',
    '.ig-rail-count',
    '.ig-canvas-caption',
    '.ig-canvas-count',
    '.ig-workspace-counts',
    '.ig-workspace-count',
  ];
  /**
   * Every sheet a mounted workspace installs, in the order it installs them:
   * `renderWorkspace`'s list, then the three the mount appends (see the
   * `styles` list in render.ts and the sheet join in mount.ts).
   */
  const INSTALLED = [
    viewerStylesheet,
    scaleLadderStylesheet,
    edgeOverlayStylesheet,
    auditStylesheet,
    reevaluateStylesheet,
    workspaceStylesheet,
    pickerStylesheet,
    firstPassStylesheet,
    mountStylesheet,
  ].join('\n');

  it('sets the body sans, the body size and tabular figures on each, alone and over the viewer sheet', () => {
    assert.deepEqual(countTypeMisses(workspaceStylesheet, COUNTS), []);
    assert.deepEqual(countTypeMisses(`${viewerStylesheet}\n${workspaceStylesheet}`, COUNTS), []);
  });

  it('leaves the viewer’s own counts and legend as the viewer set them, under every sheet the mount installs', () => {
    // THE OTHER DIRECTION. The viewer sheet is installed first, so a rule in
    // any editor sheet above it can carry one of its counts back to mono.
    assert.deepEqual(countTypeMisses(INSTALLED, [...VIEWER_COUNTS, ...COUNTS]), []);
    assert.deepEqual(typeMisses(INSTALLED, VIEWER_SMALL, SMALL_TYPE), []);
  });

  it('fails a later rule that puts the mono face or a smaller size back', () => {
    const css = `${viewerStylesheet}\n${workspaceStylesheet}`;
    for (const target of COUNTS) {
      for (const later of regressionsOf(css, target)) {
        assert.notDeepEqual(countTypeMisses(later, [target]), [], `${target} passed with its old type put back`);
      }
    }
  });

  it('draws an issue number in the sans with tabular figures under every sheet the mount installs, and a later mono rule fails', () => {
    // AN ISSUE NUMBER IS READ, NOT COPIED (the redesign lead's ruling on #254):
    // the export's muted .num. Mono is kept only for keys such as label:P0. A
    // context may size or colour a number — a card's identity line is smaller,
    // an isolated list's column is small — but none may put the mono face back.
    assert.deepEqual(typeMisses(INSTALLED, ['.ig-id'], ISSUE_NUMBER_TYPE), []);
    assert.deepEqual(Object.fromEntries(baseRule(INSTALLED, '.ig-id')), ISSUE_NUMBER_BASE);
    for (const later of regressionsOf(INSTALLED, '.ig-id', MONO_BACK)) {
      assert.notDeepEqual(typeMisses(later, ['.ig-id'], ISSUE_NUMBER_TYPE), [], 'an issue number passed in the mono face');
    }
  });

  it('leaves the viewer’s explanation lines one face and one size under every sheet the mount installs', () => {
    // The rail draws the viewer's provenance, hold and caveat lines, and the
    // Inspector's why-rank sentence draws the same clause with its copied key.
    // No editor sheet may move a line off the small sans, give a number in one
    // a size of its own, or size the copied key.
    assert.deepEqual(typeMisses(INSTALLED, VIEWER_LINES, SMALL_TYPE), []);
    for (const line of VIEWER_LINES) {
      // Inside the rail zone's viewer and a row, as the rail draws it.
      const inside = ['.ig-workspace', ".ig-zone[data-zone='rail']", '.ig-viewer', '.ig-slot', line];
      assert.equal(declaredOn(INSTALLED, '.ig-id', 'font-size', inside)?.value, 'inherit', line);
    }
    assert.equal(declaredOn(INSTALLED, '.ig-copy-key', 'font-family')?.value, 'var(--ig-font-mono)');
    assert.equal(declaredOn(INSTALLED, '.ig-copy-key', 'font-size'), undefined, 'a rule sizes the copied key');
  });

  it('draws the header numbers as counts rather than issue numbers', () => {
    const header = renderWorkspace(
      { ...DOCUMENT, host: { adoption: { counts: { declaring: 64, total: 312 } } } },
      { words: WORKSPACE_WORDS },
    ).markup;
    const pair = header.slice(header.indexOf('class="ig-workspace-counts"'));
    assert.match(pair, /^class="ig-workspace-counts"><span class="ig-workspace-count">312<\/span>/);
    assert.equal(/class="ig-id">(?:312|64)</.test(header), false, 'a header count is drawn as an issue key');
  });
});

describe('on a phone the order stays the view (#296)', () => {
  /** The rule bodies inside the under-640 container block, comments removed. */
  const narrow = ((): string => {
    const css = workspaceStylesheet.replace(/\/\*[\s\S]*?\*\//g, '');
    const at = css.indexOf('@container ig-workspace (width < 640px)');
    assert.ok(at >= 0, 'the stylesheet has no under-640 block');
    return css.slice(at);
  })();

  it('opens Problems to fix in the flow between the head and the Tabs, on every tab (#334)', () => {
    // Design 6b8a53e: full width, on the page's ground, a hairline under it,
    // no radius, no shadow; the view is pushed down, never covered.
    assert.match(narrow, /\.ig-workspace \{\s*grid-template-areas:\s*'header'\s*'audit'\s*'tabs'\s*'view';\s*grid-template-rows: auto auto auto 1fr;/);
    assert.match(narrow, /\.ig-workspace \.ig-narrow-tabs \{\s*grid-area: tabs;/);
    const panel = /\.ig-workspace\[data-canvas\] > \.ig-audit-overlay \{([^}]*)\}/.exec(narrow)?.[1] ?? '';
    assert.match(panel, /grid-area: audit;/);
    assert.match(panel, /position: static;/, 'the panel is still positioned over the view');
    assert.match(panel, /width: auto;/);
    assert.match(panel, /max-height: none;/);
    assert.match(panel, /background: none;/);
    assert.match(panel, /border-radius: 0;/);
    assert.match(panel, /box-shadow: none;/);
    assert.match(panel, /border-bottom: var\(--ig-hairline-width\) solid var\(--ig-hairline\);/);
    // NO TAB-SPECIFIC PLACEMENT IS LEFT: the panel is not in the canvas zone.
    assert.equal(/:has\(\.ig-zone\[data-zone='canvas'\] > \.ig-audit-overlay\)/.test(narrow), false);
    // AND NOTHING AFTER IT POSITIONS IT AGAIN.
    const after = narrow.slice(narrow.indexOf("[data-canvas] > .ig-audit-overlay {"));
    assert.equal(/position: absolute/.test(after), false);
  });
});

describe('the order’s dots always have their key beside them (#373)', () => {
  const RAIL_KEY = ".ig-zone[data-zone='rail'] > .ig-legend";
  const rule = (selector: string, declaration: string): string => `${selector} {\n    ${declaration};`;

  it('stands the graph’s foot at the bottom of its zone, opaque, with the cards scrolling above it', () => {
    const at = (property: string): string | undefined =>
      declaredOn(workspaceStylesheet, '.ig-legend', property, [".ig-zone[data-zone='canvas']"])?.value;
    assert.deepEqual(
      ['position', 'bottom', 'margin-block-start', 'background', 'flex'].map(at),
      ['sticky', '0', 'auto', 'var(--ig-bg)', 'none'],
    );
    assert.equal(declaredOn(workspaceStylesheet, ".ig-zone[data-zone='canvas']", 'flex-direction')?.value, 'column');
  });

  it('brings a card or the opened list to rest above the foot, not behind it', () => {
    // The foot with its kinds on one row and the readiness marks on the next:
    // two lines, the gap between them, and the padding above and below.
    assert.equal(
      declaredOn(workspaceStylesheet, ".ig-zone[data-zone='canvas']", 'scroll-padding-block-end')?.value,
      'calc(var(--ig-font-size-small) * var(--ig-line-height) * 2 + var(--ig-space-wide) + var(--ig-space) * 2)',
    );
  });

  it('shows the order’s own key only where no graph stands beside the order: folded, or under 640', () => {
    const css = withoutComments(workspaceStylesheet);
    assert.equal(declaredOn(css, '.ig-legend', 'display', [".ig-zone[data-zone='rail']"])?.value, 'none');
    assert.ok(containerBlock(css, 'width < 800px').includes(rule(`.ig-workspace[data-canvas='strip'] ${RAIL_KEY}`, 'display: flex')));
    const phone = containerBlock(css, 'width < 640px');
    assert.ok(phone.includes(rule(`.ig-workspace ${RAIL_KEY}`, 'display: flex')));
    assert.ok(phone.includes(rule(".ig-workspace .ig-zone[data-zone='canvas'] > .ig-legend", 'display: none')));
  });
});

describe('one recovery card per failed write: the log stands down where the Inspector shows (redesign lead’s ruling)', () => {
  const css = workspaceStylesheet.replace(/\/\*[\s\S]*?\*\//g, '');
  /** The text of the container block opened by `condition`, up to the next block. */
  const blockOf = (condition: string): string => {
    const at = css.indexOf(`@container ig-workspace (${condition})`);
    assert.ok(at >= 0, `no ${condition} block`);
    const next = css.indexOf('@container ig-workspace', at + 1);
    return css.slice(at, next < 0 ? undefined : next);
  };
  const rule = (selector: string, display: string): RegExp =>
    new RegExp(`${selector.replace(/[[\]().]/g, '\\$&')} \\{\\s*display: ${display};`);

  it('hides the log’s copy at the widest layout, where the Inspector is a zone', () => {
    // A TOP-LEVEL RULE, before the narrower blocks that answer it.
    const at = css.search(rule(".ig-workspace .ig-log-recovery[data-ig-inspected]", 'none'));
    assert.ok(at >= 0, 'no rule hides the log copy');
    assert.ok(at < css.indexOf('@container ig-workspace (width < 1138px)'), 'the rule sits inside a narrower block');
  });

  it('brings it back where no Inspector is on screen, and hides it again where the Inspector returns', () => {
    // Below 1138 a dismissed Inspector is not drawn, so the log keeps the card.
    assert.match(blockOf('width < 1138px'), rule(".ig-workspace[data-inspector='dismissed'] .ig-log-recovery[data-ig-inspected]", 'flex'));
    // Below 800 the Inspector is a column again, dismissed or not.
    assert.match(blockOf('width < 800px'), rule(".ig-workspace[data-inspector='dismissed'] .ig-log-recovery[data-ig-inspected]", 'none'));
    // Under 640 there is no Inspector zone, so the log keeps every card.
    assert.match(blockOf('width < 640px'), rule(".ig-workspace[data-inspector] .ig-log-recovery[data-ig-inspected]", 'flex'));
  });
});

describe('the Inspector never lies over the graph (#313)', () => {
  const css = workspaceStylesheet.replace(/\/\*[\s\S]*?\*\//g, '');

  it('gives the Inspector its own column wherever it is drawn beside the graph, so nothing pads the canvas to clear it', () => {
    const folded = containerBlock(css, 'width < 1138px');
    assert.match(folded, /\.ig-workspace\[data-inspector='lifted'\] \.ig-zone\[data-zone='inspector'\]\s*\{[^}]*grid-area: inspector;/);
    assert.equal(/padding-inline-end:\s*calc/.test(folded), false, 'the canvas still pads itself to clear an overlay');
    assert.equal(/box-shadow:[^;]*\n[^}]*inspector/.test(folded), false);
  });

  it('opens the folded order over the graph from the strip\u2019s edge, raised, 336 wide', () => {
    const panel = containerBlock(css, 'width < 1138px').match(
      /\.ig-workspace\[data-inspector='lifted'\]\[data-order-panel='open'\] \.ig-zone\[data-zone='rail'\]\s*\{([^}]*)\}/,
    )?.[1];
    assert.ok(panel !== undefined, 'the folded order has no panel');
    assert.match(panel, /grid-area: canvas;/);
    assert.match(panel, /justify-self: start;/);
    assert.match(panel, /inline-size: 336px;/);
    assert.match(panel, /box-shadow: var\(--ig-elevation-overlay\);/);
  });
});

describe('the Related list heads are the board’s .ig-sub (#303, q348)', () => {
  const css = workspaceStylesheet.replace(/\/\*[\s\S]*?\*\//g, '');
  const body = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, `no rule for ${selector}`);
    return css.slice(at, css.indexOf('}', at));
  };

  it('sets each head 40 tall at the 16 inset, with a hairline between the groups and none over the first', () => {
    const head = body('.ig-related .ig-relationship-group-head');
    assert.match(head, /min-block-size: calc\(var\(--ig-space-snug\) \* 5\);/);
    assert.match(head, /padding: 0 var\(--ig-space-loose\);/);
    assert.match(head, /border-top: var\(--ig-hairline-width\) solid var\(--ig-hairline\);/);
    assert.match(body('.ig-related > .ig-relationship-group-head:first-child'), /border-top: 0;/);
  });

  it('sets the count regular and the glyph 8 from its words', () => {
    assert.match(body('.ig-related .ig-relationship-count'), /font-weight: var\(--ig-weight-regular\);/);
    assert.match(body('.ig-related-kind'), /gap: var\(--ig-space-snug\);/);
  });
});
