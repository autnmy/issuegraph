import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildModel } from '@issuegraph/reader';
import { EDGE_FIELDS, type EdgeField, edgeIdentity, isSymmetricEdgeField } from '@issuegraph/core';
import { KEY_ATTRIBUTE, type ViewerHold, issueNumber, labelFrom, treatmentFor } from '@issuegraph/viewer';
import { normalizeDocument, recedingOf } from '@issuegraph/viewer';
import { makeEdge } from '@issuegraph/store';
import { JSDOM } from 'jsdom';

import { RELATE_KEY, keyIntent } from '../create/keys.ts';
import { AUDIT_SEVERITY_ATTRIBUTE } from '../audit/surface.ts';
import { treatmentForState } from '../overlay/grammar.ts';
import type { AuditGraph, AuditInput } from '../audit/findings.ts';
import { type WorkspaceLoggedWrite, type WorkspaceRecovery, ZONES, renderWorkspace } from './render.ts';
import type { ViewerDocument } from '@issuegraph/viewer';
import { type WorkspaceSelection, selectionReducer } from './selection.ts';
import type { WorkspaceWords } from '../index.ts';
import type { WorkspaceLogEntry } from '../index.ts';
import { OTHER_WORKSPACE_WORDS, WORKSPACE_WORDS, backlogOf, drawnKeys, zonesIn } from '../testing/workspace.ts';
import { blockedHub, keysOf, relatedHubEdges } from '../testing/workspace.ts';

/** A graph port built from the reader's own model, as a host would build it. */
function graphFor(
  refs: readonly string[],
  blockedBy: Readonly<Record<string, readonly string[]>> = {},
): AuditGraph {
  const model = buildModel(
    refs.map((ref) => ({
      id: ref,
      repo: null,
      open: true,
      labels: [],
      assigneeCount: 0,
      data: {
        blockedBy: (blockedBy[ref] ?? []).map((id) => ({ repo: null, id })),
        decomposedFrom: null,
        duplicateOf: null,
        serializeWith: null,
        togetherWith: null,
        priority: null,
        evidence: null,
      },
      declarationRead: 'read' as const,
    })),
  );
  return { cycles: model.cycles, duplicateCanonical: model.duplicateCanonical };
}

const WORDS = { words: WORKSPACE_WORDS } as const;

/** The readiness marks of the key, in its order. */
const READINESS = ['Ready now', 'Ready after its blockers', 'Held', 'Being worked'];

/** Every readable text node, in document order. */
function textNodes(markup: string): string[] {
  return [...markup.matchAll(/>([^<>]*)</g)]
    .map((match) => (match[1] ?? '').trim())
    .filter((text) => text !== '');
}

/**
 * Every attribute value a person reads rather than a machine (#156): a
 * package-authored word in an `aria-label` or a `title` is as much a language
 * choice as one in a text node, and less visible.
 */
function readableAttributes(markup: string): string[] {
  return [...markup.matchAll(/\b(?:aria-label|title|alt|placeholder)="([^"]*)"/g)].map((match) => match[1] ?? '');
}

/** Every string a vocabulary holds, at any depth; its sentence functions are the host's too, but have no fixed text. */
function vocabularyStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(vocabularyStrings);
}

/** The canvas zone alone — from its marker to the inspector's, which follows it. */
/**
 * §17d's overlay, which is the workspace's own child since #334 (between the
 * header zone and the narrow tabs), or '' when it is not drawn.
 */
function overlayOf(markup: string): string {
  const at = markup.indexOf('<div class="ig-audit-overlay"');
  return at === -1 ? '' : markup.slice(at, markup.indexOf('<div class="ig-narrow-tabs"', at));
}

function canvasOf(markup: string): string {
  const at = markup.indexOf('data-zone="canvas"');
  return at === -1 ? '' : markup.slice(at, markup.indexOf('data-zone="inspector"'));
}

/** The inspector zone alone — it is the last of the four, so it runs to the end. */
function inspectorOf(markup: string): string {
  return markup.slice(markup.indexOf('data-zone="inspector"'));
}

/** The relationship list alone, so a `data-edge` on a kind-list entry cannot answer for a row. */
/**
 * Every row the Inspector's relationship lists draw, in order. The list is one
 * `ul` per kind's group since #303, so this joins them all.
 */
function listOf(panel: string): string {
  const lists: string[] = [];
  const open = '<ul class="ig-relationship-list">';
  for (let at = panel.indexOf(open); at !== -1; at = panel.indexOf(open, at + open.length)) {
    lists.push(panel.slice(at, panel.indexOf('</ul>', at)));
  }
  return lists.join('');
}

/**
 * One ORDINARY row of the relationship list, by the kind it draws.
 *
 * Matched on the whole opening tag rather than on `data-edge` alone, because a
 * refusal capsule carries that attribute too — so the looser match handed this
 * back a capsule for a refused edge and the assertion about the surviving row
 * was made against the wrong element. No `li` nests inside another.
 */
function rowFor(panel: string, field: string): string {
  const list = listOf(panel);
  const at = list.indexOf(`<li class="ig-relationship" data-edge="${field}"`);
  assert.notEqual(at, -1, `no ${field} row`);
  return list.slice(at, list.indexOf('</li>', at) + '</li>'.length);
}

describe('the three zones render at their fixed positions', () => {
  it('draws header, rail, canvas and inspector, in that order, inside one root', () => {
    const result = renderWorkspace(backlogOf(8), WORDS);
    // THE HEADER IS UNCONDITIONAL SINCE #122. It was emitted only when an audit
    // overlay existed, which made the header BE the audit header; §17a's header
    // carries five facts and the audit count is one of them.
    assert.deepEqual(zonesIn(result.markup), [...ZONES]);
    // `data-order` LEADS THE ROOT on every render. It is the stylesheet's hook
    // for a held order, and the change words are required, so the sentence
    // that explains the greying can always be drawn beside it.
    //
    // THIS USED TO ASSERT THE EXACT OPENING TAG `<div class="ig-workspace">`,
    // with nothing after the class — deliberately, "so an attribute added here
    // later has to be considered rather than absorbed". It was, and this is the
    // consideration. §17k gives the surface two more layouts, and both of them
    // are chosen by a container query reading state the host holds: whether the
    // collapsed canvas has been opened, and whether the lifted inspector has
    // been dismissed. Neither can be a class, because both flip on a redraw and
    // the sheet needs to select on the pair; neither can be derived inside the
    // sheet, because CSS cannot read a reducer.
    //
    // SO THE SHAPE OF THE PIN CHANGES RATHER THAN THE PIN GOING AWAY. The
    // exhaustive list below is still exact — a further attribute added later
    // still fails here. What is no longer claimed is that the root carries
    // NOTHING. The layout under 640 adds `data-tab`, the tab its container
    // block reads, and the folded order its panel's state (#313).
    assert.match(
      result.markup,
      /^<div class="ig-workspace" data-order="settled" data-canvas="strip" data-inspector="empty" data-order-panel="shut" data-tab="order">/,
    );
    assert.match(result.markup, /<\/div>$/);
  });

  it('draws the audit COUNT only when an audit was actually run', () => {
    // ABSENT MEANS "NOT RUN", NOT "CLEAN". A zero nobody computed and a zero the
    // reader can trust are different facts, and drawing the count for the first
    // would assert the second.
    //
    // The ZONE is unconditional since #122 and the count is not: the header is
    // where §17a puts five facts, and each is omitted on its own terms. This is
    // the count's terms.
    const document = backlogOf(4);
    const withAudit = renderWorkspace(document, {
      ...WORDS,
      audit: { document: { issues: [], edges: [] }, graph: graphFor([]) },
    });
    assert.deepEqual(zonesIn(withAudit.markup), [...ZONES]);
    assert.notEqual(withAudit.view.audit, null);
    assert.match(withAudit.markup, /class="ig-audit"/);

    const without = renderWorkspace(document, WORDS);
    assert.equal(without.view.audit, null);
    assert.deepEqual(zonesIn(without.markup), [...ZONES], 'the zone is not conditional');
    assert.equal(/class="ig-audit"/.test(without.markup), false, 'a count nobody computed');
  });

  it('names every zone from the closed union, so no caller value reaches an attribute', () => {
    const drawn = new Set(
      zonesIn(
        renderWorkspace(backlogOf(4), {
          ...WORDS,
          audit: { document: { issues: [], edges: [] }, graph: graphFor([]) },
        }).markup,
      ),
    );
    // Widened to `Set<string>` deliberately: `ZONES.includes` narrows its
    // argument to the union, so the test would not compile against the very
    // thing it is checking for — a zone name that is NOT in the union.
    const known: ReadonlySet<string> = new Set(ZONES);
    assert.deepEqual([...drawn].filter((name) => !known.has(name)), []);
  });
});

describe('the workspace rules its own seams, so no edge is drawn twice', () => {
  it('draws every composed viewer with the frame declined', () => {
    // THE DEFECT: `.ig-viewer` carries a border and a radius of its own, which
    // is right for a viewer standing alone in a host's page and wrong here.
    // This surface already rules its zones off — the rail track has
    // `border-right`, the canvas toolbar has `border-bottom`, and the host's
    // own container has an outer border — so the viewer's edge landed beside
    // each of those and every seam read as a doubled hairline.
    //
    // ASSERTED AS "EVERY ONE", NOT AS TWO NAMED ZONES. The count is derived
    // from the markup, so a third composed viewer added later has to decline
    // the frame too rather than quietly reintroducing the defect in one zone.
    const markup = renderWorkspace(backlogOf(8), WORDS).markup;
    const roots = [...markup.matchAll(/<section class="ig-viewer [^"]*"[^>]*>/g)].map(
      (match) => match[0],
    );
    assert.ok(roots.length > 0, 'no viewer is composed here, so this proves nothing');
    for (const root of roots) {
      assert.match(root, /data-frame="none"/, `a composed viewer draws its own frame: ${root}`);
    }
  });

  it('ends the canvas zone with the key whatever it draws: the kinds while lines draw, the readiness marks always (#373)', () => {
    const chain = backlogOf(8, { edges: [['blocked-by', 'i0002', 'i0001']] });
    const cases: readonly (readonly [string, WorkspaceSelection, readonly string[]])[] = [
      ['a line is drawn', { kind: 'issue', key: 'i0001' }, ['is blocked by']],
      ['the picked issue has no line', { kind: 'issue', key: 'i0003' }, []],
      ['nothing is picked, so the groups stand there', { kind: 'none' }, []],
    ];
    for (const [name, selection, kinds] of cases) {
      const { document } = new JSDOM(renderWorkspace(chain, { ...WORDS, selection }).markup).window;
      const canvas = document.querySelector('[data-zone="canvas"]') ?? assert.fail(`${name}: no canvas zone`);
      assert.equal(canvas.querySelectorAll('.ig-legend').length, 1, `${name}: not one key`);
      const foot = canvas.lastElementChild ?? assert.fail(`${name}: an empty zone`);
      assert.ok(foot.matches('.ig-legend'), `${name}: the key does not end the zone`);
      assert.deepEqual(
        [...foot.querySelectorAll('.ig-legend-item > span:last-child')].map((words) => words.textContent),
        [...kinds, ...READINESS],
        name,
      );
    }
  });

  it('follows the ranked rows with the readiness marks alone, before "Not in the order" (#373)', () => {
    const { document } = new JSDOM(renderWorkspace(backlogOf(3), WORDS).markup).window;
    const key = document.querySelector('[data-zone="rail"] > .ig-legend') ?? assert.fail('no key in the order');
    assert.deepEqual([...key.querySelectorAll('.ig-legend-item > span:last-child')].map((words) => words.textContent), READINESS);
    const rows = [...document.querySelectorAll('[data-zone="rail"] .ig-slot')];
    assert.ok(rows.length > 0, 'no row is drawn, so this proves nothing');
    for (const row of rows) assert.ok((row.compareDocumentPosition(key) & 4) !== 0, 'a ranked row stands after the key');
  });
});

describe('the rail is windowed and the canvas is not', () => {
  it('draws the window it was asked for while the model stays complete', () => {
    const result = renderWorkspace(backlogOf(312), { ...WORDS, rail: { start: 0, count: 12 } });
    assert.equal(drawnKeys(result.markup).length, 12);
    assert.equal(result.view.rail.total, 312);
    assert.ok(result.view.rail.addressOf(300) !== undefined);
  });

  it('gives the ladder the WHOLE document, so the canvas does not follow the scroll', () => {
    // Handing the ladder a windowed document would make what it draws depend on
    // where the reader had scrolled to.
    //
    // CHAINED, AND COMPARED ON THE CANVAS ITSELF. Two earlier versions of this
    // test proved nothing, in two different ways, and both are worth naming.
    // An edgeless backlog has no connected component at all, so the ladder
    // collapses every issue into its isolated-count chip and the tier is the
    // same however the document is cut — a mutation handing it `rail.document`
    // passed cleanly. And the TIER alone is too coarse even on a chained
    // document: it is one word, and it survives a canvas drawing a different
    // set of rows underneath it.
    const keys = Array.from({ length: 30 }, (_, i) => `i${String(i + 1).padStart(4, '0')}`);
    const document = backlogOf(30, {
      edges: keys.slice(1).map((key, index) => ['blocked-by', key, keys[index] ?? ''] as const),
    });

    const canvasOf = (markup: string) =>
      markup.slice(markup.indexOf('data-zone="canvas"'), markup.indexOf('data-zone="inspector"'));
    const narrow = renderWorkspace(document, { ...WORDS, rail: { start: 0, count: 5 } });
    const wide = renderWorkspace(document, { ...WORDS, rail: { start: 10, count: 20 } });

    // The rails genuinely differ, or the comparison below is trivially true.
    assert.notEqual(drawnKeys(narrow.markup).length, drawnKeys(wide.markup).length);
    assert.ok(canvasOf(narrow.markup).length > 0, 'the canvas drew nothing');
    assert.equal(canvasOf(narrow.markup), canvasOf(wide.markup));
  });
});

describe('the ambient audit marks rail rows without touching the rail', () => {
  const refs = ['i0001', 'i0002', 'i0003'];
  // A two-cycle, which gives every member a finding.
  const audit = {
    document: {
      issues: refs.map((ref) => ({ ref, title: `issue ${ref}`, state: 'open' as const })),
      edges: [
        { id: edgeIdentity('blocked-by', 'i0001', 'i0002'), kind: 'blocked-by' as const, from: 'i0001', to: 'i0002' },
        { id: edgeIdentity('blocked-by', 'i0002', 'i0001'), kind: 'blocked-by' as const, from: 'i0002', to: 'i0001' },
      ],
    },
    graph: graphFor(refs, { i0001: ['i0002'], i0002: ['i0001'] }),
  };

  it('puts the count in the header and a severity mark on the affected rows', () => {
    const result = renderWorkspace(backlogOf(3), { ...WORDS, audit });
    assert.ok((result.view.audit?.count ?? 0) > 0);
    assert.match(result.markup, /<span class="ig-audit-count">\d+<\/span>/);

    const marked = [
      ...result.markup.matchAll(
        new RegExp(`${KEY_ATTRIBUTE}="([^"]+)"[^>]*${AUDIT_SEVERITY_ATTRIBUTE}="`, 'g'),
      ),
    ].map((match) => match[1]);
    assert.deepEqual(marked.sort(), ['i0001', 'i0002']);
  });

  it('leaves a clean row completely unmarked', () => {
    const result = renderWorkspace(backlogOf(3), { ...WORDS, audit });
    const row = result.markup.match(/<li class="ig-slot" data-ig-key="i0003"[^>]*>/)?.[0];
    assert.ok(row !== undefined);
    assert.equal(row.includes(AUDIT_SEVERITY_ATTRIBUTE), false);
  });

  it('marks a unit through a member that does not lead it', () => {
    // A `together-with` unit is one row and several refs. Read off the lead
    // alone, an affected unit renders clean — the audit failing silently on
    // exactly the rows where an encoding error is hardest to see.
    const document = backlogOf(3, { unitOf: { i0002: 'i0003' } });
    const result = renderWorkspace(document, { ...WORDS, audit });
    const row = result.markup.match(/<li class="ig-slot" data-ig-key="i0003"[^>]*>/)?.[0];
    assert.ok(row !== undefined, 'the unit row was not drawn');
    assert.match(row, new RegExp(`${AUDIT_SEVERITY_ATTRIBUTE}="`));
  });

  it('shows the HEAVIEST member\'s severity on a unit, not the first one it meets', () => {
    // THE DISCRIMINATING CELL, and it took a mutation control to notice it was
    // missing: every other fixture here gives a unit's members the SAME
    // severity, where "heaviest" and "first match" agree and neither
    // implementation can be told from the other.
    //
    // So this one is built so they disagree. `overlay.rows` is sorted by `ref`,
    // lexicographically — so the lighter finding sits FIRST — and the unit's
    // lead is the member carrying it:
    //
    //   i0001  stale-blocker  weight 0   misleading    <- lexically first, the lead
    //   i0002  cycle          weight 3   blocks-work   <- the one that must win
    //
    // A first-match reading marks the row `misleading` and understates a cycle.
    const auditInput = {
      document: {
        issues: [
          { ref: 'i0001', title: 'issue i0001', state: 'open' as const },
          { ref: 'i0002', title: 'issue i0002', state: 'open' as const },
          { ref: 'i0003', title: 'issue i0003', state: 'open' as const },
          { ref: 'gone', title: 'issue gone', state: 'closed' as const },
        ],
        edges: [
          { id: edgeIdentity('blocked-by', 'i0001', 'gone'), kind: 'blocked-by' as const, from: 'i0001', to: 'gone' },
          { id: edgeIdentity('blocked-by', 'i0002', 'i0003'), kind: 'blocked-by' as const, from: 'i0002', to: 'i0003' },
          { id: edgeIdentity('blocked-by', 'i0003', 'i0002'), kind: 'blocked-by' as const, from: 'i0003', to: 'i0002' },
        ],
      },
      graph: graphFor(['i0001', 'i0002', 'i0003', 'gone'], {
        i0001: ['gone'],
        i0002: ['i0003'],
        i0003: ['i0002'],
      }),
    };

    // The premise, asserted rather than assumed: the two members really do carry
    // different severities, and the lighter one really does sort first.
    const overlay = renderWorkspace(backlogOf(3), { ...WORDS, audit: auditInput }).view.audit;
    assert.equal(overlay?.rowFor('i0001')?.severity, 'misleading');
    assert.equal(overlay?.rowFor('i0002')?.severity, 'blocks-work');
    // THE ORDERING, not the whole list: a stale-blocker names the closed issue
    // as well, so pinning every row here would make this premise break on a
    // row that has nothing to do with what is being discriminated.
    const order = (overlay?.rows ?? []).map((row) => row.ref);
    assert.ok(order.indexOf('i0001') < order.indexOf('i0002'), order.join(','));

    const document = backlogOf(3, { unitOf: { i0002: 'i0001' } });
    const result = renderWorkspace(document, { ...WORDS, audit: auditInput });
    const row = result.markup.match(/<li class="ig-slot" data-ig-key="i0001"[^>]*>/)?.[0];
    assert.ok(row !== undefined, 'the unit row was not drawn');
    assert.match(row, new RegExp(`${AUDIT_SEVERITY_ATTRIBUTE}="blocks-work"`));
  });

  it('renders identical rail rows with the audit off', () => {
    // The marks are the ONLY difference: nothing else about the rail changes
    // when an audit is supplied, which is what "ambient" has to mean.
    const document = backlogOf(3);
    const off = renderWorkspace(document, WORDS);
    const on = renderWorkspace(document, { ...WORDS, audit });
    // THE RAIL ZONE, AND ONLY IT — narrowed from "the rail zone to the end of
    // the markup", which was wider than this test's own claim. §17d's findings
    // panel is drawn in the INSPECTOR when an audit is supplied, so a slice
    // running to the end reported that legitimate difference as the rail
    // changing. Not a lazy match up to the first `</section>` either: the rail
    // NESTS the viewer's own `<section>`, so a non-greedy slice would compare a
    // truncated prefix and pass on almost anything.
    //
    // A NARROWING NEEDS A CONTROL, or a slice that silently returned nothing
    // would make this pass on everything. The two below pin both ends: the
    // slice still reaches the rail's rows, and it stops before the canvas.
    const railZone = (markup: string) => {
      const start = markup.indexOf('data-zone="rail"');
      const end = markup.indexOf('data-zone="canvas"');
      return markup.slice(start, end);
    };
    const strip = (markup: string) =>
      markup.replace(new RegExp(` ${AUDIT_SEVERITY_ATTRIBUTE}="[^"]*"`, 'g'), '');
    assert.ok(railZone(on.markup).includes('class="ig-slot"'), 'the slice missed the rail rows');
    assert.ok(!railZone(on.markup).includes('data-zone='.concat('"canvas"')), 'the slice overran');
    assert.ok(railZone(on.markup).includes(AUDIT_SEVERITY_ATTRIBUTE), 'nothing was marked');
    assert.equal(strip(railZone(on.markup)), railZone(off.markup));
  });

  it('draws no findings panel outside the rail when no audit was asked for', () => {
    // THE OTHER HALF OF THE TEST ABOVE, which used to come for free from its
    // over-wide slice and would otherwise have been lost in narrowing it: the
    // panel is the audit's, so a workspace with no audit input has none.
    const document = backlogOf(3);
    assert.equal(renderWorkspace(document, WORDS).markup.includes('ig-audit-panel'), false);
    assert.ok(renderWorkspace(document, { ...WORDS, audit }).markup.includes('ig-audit-panel'));
  });
});

describe('the rail publishes the geometry a scroll container needs', () => {
  const document = backlogOf(312);

  it('spaces the rows it did not draw, at both ends', () => {
    const result = renderWorkspace(document, { ...WORDS, rail: { start: 100, count: 12 } });
    const spacers = [
      ...result.markup.matchAll(
        /<div class="ig-rail-spacer" data-edge="([^"]+)"[^>]*style="--ig-rail-rows:(\d+)"/g,
      ),
    ].map((match) => [match[1], Number(match[2])] as const);
    // Without these the zone is exactly as tall as the drawn rows, so native
    // scrolling stops at the end of the first window and a host has no offset
    // to turn into the next `start`.
    assert.deepEqual(spacers, [
      ['before', 100],
      ['after', 200],
    ]);
  });

  it('omits a spacer with nothing to space, at either end', () => {
    const top = renderWorkspace(document, { ...WORDS, rail: { start: 0, count: 12 } });
    assert.deepEqual(
      [...top.markup.matchAll(/data-edge="(before|after)"/g)].map((match) => match[1]),
      ['after'],
    );
    const end = renderWorkspace(document, { ...WORDS, rail: { start: 300, count: 12 } });
    assert.deepEqual(
      [...end.markup.matchAll(/data-edge="(before|after)"/g)].map((match) => match[1]),
      ['before'],
    );
    const whole = renderWorkspace(backlogOf(4), WORDS);
    assert.equal(/ig-rail-spacer/.test(whole.markup), false);
  });

  it('sizes them from the theme rather than a literal height', () => {
    // THE SHEET IS INSTALLED AND THE RULE IS THEME-DRIVEN — the exact
    // expression is `styles.test.ts`'s to pin, and it does, including that the
    // pitch carries the row gap. Restating the shape here made this fail on a
    // correct change to it, which is a test asserting a spelling rather than a
    // property.
    const result = renderWorkspace(document, { ...WORDS, rail: { start: 10, count: 5 } });
    const rule = result.styles.match(/\.ig-rail-spacer\s*\{([^}]*)\}/)?.[1];
    assert.ok(rule !== undefined, 'the spacer rule was not installed');
    assert.match(rule, /height:\s*calc\(/);
    assert.match(rule, /var\(--ig-rail-rows/);
    assert.equal(/\b\d+(\.\d+)?(px|rem|em|pt)\b/.test(rule), false, 'a literal length');
  });
});

describe('the audit filter is state the workspace holds, not a dead toggle', () => {
  const refs = ['i0001', 'i0002', 'i0003', 'i0004'];
  const audit = {
    document: {
      issues: refs.map((ref) => ({ ref, title: `issue ${ref}`, state: 'open' as const })),
      edges: [
        { id: edgeIdentity('blocked-by', 'i0001', 'i0002'), kind: 'blocked-by' as const, from: 'i0001', to: 'i0002' },
        { id: edgeIdentity('blocked-by', 'i0002', 'i0001'), kind: 'blocked-by' as const, from: 'i0002', to: 'i0001' },
      ],
    },
    graph: graphFor(refs, { i0001: ['i0002'], i0002: ['i0001'] }),
  };

  it('narrows the rail to the affected rows and presses the toggle', () => {
    // OPEN, BECAUSE THE TOGGLE MOVED. `RULINGS.md` §3 puts the filter in the
    // panel head and gives the header count the panel instead, so the pressed
    // state this asserts is only drawn when the panel is.
    const on = renderWorkspace(backlogOf(4), { ...WORDS, audit, auditFiltered: true, auditOpen: true });
    assert.deepEqual(drawnKeys(on.markup), ['i0001', 'i0002']);
    assert.match(on.markup, /aria-pressed="true"/);
    assert.equal(on.view.auditFiltered, true);
    assert.equal(on.view.rail.total, 2);
  });

  it('leaves every row and an unpressed toggle when it is off', () => {
    const off = renderWorkspace(backlogOf(4), { ...WORDS, audit, auditOpen: true });
    assert.deepEqual(drawnKeys(off.markup), refs);
    assert.match(off.markup, /aria-pressed="false"/);
    assert.equal(off.view.auditFiltered, false);
  });

  it('narrows BEFORE the window, so it works past the first screen', () => {
    // Filtering only what the window had already reached reads as doing nothing
    // on a long backlog — which is the whole population this control is for.
    const many = backlogOf(300);
    const on = renderWorkspace(many, { ...WORDS, audit, auditFiltered: true, rail: { count: 5 } });
    assert.deepEqual(drawnKeys(on.markup), ['i0001', 'i0002']);
  });

  it('keeps a unit whose affected member does not lead it', () => {
    const document = backlogOf(4, { unitOf: { i0002: 'i0003' } });
    const on = renderWorkspace(document, { ...WORDS, audit, auditFiltered: true });
    assert.ok(drawnKeys(on.markup).includes('i0003'), 'the unit row was filtered out');
  });

  it('is ignored with no audit to filter by', () => {
    const none = renderWorkspace(backlogOf(4), { ...WORDS, auditFiltered: true });
    assert.equal(none.view.auditFiltered, false);
    assert.deepEqual(drawnKeys(none.markup), refs);
  });
});

describe('selection crosses the zones from one value', () => {
  const document = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] });

  it('marks the selected issue current in the rail and details it in the inspector', () => {
    const result = renderWorkspace(document, {
      ...WORDS,
      selection: { kind: 'issue', key: 'i0002' },
    });
    // ON THE VALUE, not the attribute: layer 1 writes `aria-current` on every
    // row and answers `false` for the ones that are not current, so matching the
    // attribute name alone passes on any rail at all.
    assert.match(result.markup, /data-ig-key="i0002"[^>]*aria-current="true"/);
    assert.match(result.markup, /data-subject="issue"/);
    // LAYER 1's IDENTITY CHIP, not a span of this package's own: `identity`
    // decides whether the qualified reference links, and that rule — knowing a
    // tracker's URL shape — is precisely what layer 1 exists not to duplicate.
    // This fixture supplies no `url`, so the chip is the plain form.
    assert.match(result.markup, /<span class="ig-id">i0002<\/span>/);
  });

  it('filters the inspector on an edge selection and marks no row current', () => {
    const edgeId = edgeIdentity('blocked-by', 'i0001', 'i0002');
    const result = renderWorkspace(document, { ...WORDS, selection: { kind: 'edge', edgeId } });
    assert.match(result.markup, /data-subject="edge"/);
    assert.match(result.markup, /data-filtered="true"/);
    assert.equal(result.view.inspector.relationships.length, 1);
    // An edge is not a node, so no row is current. Asserted on the VALUE: layer
    // 1 writes `aria-current` on every row and answers `false` for the ones that
    // are not, so a test for the attribute's presence passes on any rail at all.
    assert.equal(/aria-current="true"/.test(result.markup), false);
  });

  it('marks the selected EDGE on the canvas, from that same one value', () => {
    // THE OTHER HALF OF THE ZONE THAT WAS BEHIND. The issue half was closed
    // when the canvas was handed `selectedKey`; the edge half stayed open,
    // because `selectedKey` answers `null` for an edge by design — the viewer's
    // `selected` renders `aria-current` on a NODE. So the inspector filtered to
    // the edge while the canvas drew it as an ordinary line, which is the same
    // disagreement, on the other kind.
    const edgeId = edgeIdentity('blocked-by', 'i0001', 'i0002');
    const result = renderWorkspace(document, { ...WORDS, selection: { kind: 'edge', edgeId } });
    const canvas = result.markup.slice(
      result.markup.indexOf('data-zone="canvas"'),
      result.markup.indexOf('data-zone="inspector"'),
    );

    // THE STATE IS ON THE EDGE ITSELF, and it is THAT edge. A bare
    // `ig-overlay-halo` match would pass on a halo drawn around any line, which
    // is exactly the failure this zone had.
    // ATTRIBUTES READ OUT AND COMPARED AS STRINGS: `edgeIdentity` joins with
    // `|`, which is alternation inside a RegExp.
    const marked = [
      ...canvas.matchAll(/<path class="ig-edge"[^>]*?data-ig-group="([^"]*)"[^>]*?data-ig-state="selected"/g),
    ].map((match) => match[1] as string);
    assert.deepEqual(marked, [edgeId]);
    assert.match(canvas, /class="ig-overlay ig-overlay-halo"/);

    // AND THE SHEET THAT STYLES IT, or the mark renders as nothing on a host
    // that installed exactly what this function returned.
    assert.match(result.styles, /\.ig-overlay-halo \{/);

    // The rail is untouched: an edge is not a node, so no row is current.
    assert.equal(/aria-current="true"/.test(result.markup), false);
  });

  it('marks the selected issue current on the CANVAS too, from the same value', () => {
    // The canvas is one of the three zones. Left untold, it drew the selected
    // issue as ordinary while the rail marked it current — the single selection
    // this surface advertises disagreeing with itself between two zones.
    const result = renderWorkspace(document, {
      ...WORDS,
      selection: { kind: 'issue', key: 'i0002' },
    });
    const canvas = result.markup.slice(
      result.markup.indexOf('data-zone="canvas"'),
      result.markup.indexOf('data-zone="inspector"'),
    );
    assert.match(canvas, /data-ig-key="i0002"[^>]*aria-current="true"/);
    // ONE KEY, NOT ONE OCCURRENCE. The graph projection draws each issue twice
    // — an SVG node group and a row in its own mini-rail — and both carry the
    // state, so counting occurrences asserts a layout detail rather than the
    // property. What must be true is that exactly one ISSUE reads as current.
    const current = new Set(
      [...canvas.matchAll(/data-ig-key="([^"]+)"[^>]*aria-current="true"/g)].map(
        (match) => match[1],
      ),
    );
    assert.deepEqual([...current], ['i0002']);
  });

  it('publishes what a control does as data, and wires nothing', () => {
    const result = renderWorkspace(document, {
      ...WORDS,
      selection: { kind: 'issue', key: 'i0001' },
    });
    // COMPARED AS A STRING, NOT AS A PATTERN, for the reason the remove
    // control's own assertion records further down: `edgeIdentity` joins with
    // `|`, which is ALTERNATION inside a RegExp, so this written as
    // `new RegExp(...)` decomposes and passes on its shortest branch. It was
    // written that way, and it was near-vacuous the whole time.
    assert.ok(
      result.markup.includes(
        `data-ig-command="select-edge" data-ig-target="${edgeIdentity('blocked-by', 'i0001', 'i0002')}"`,
      ),
      result.markup,
    );
  });
});

describe('the workspace derives from the normalized document, like the zones do', () => {
  it('shows the same order at every scroll position, on a document that places one issue twice', () => {
    // THE CLASS ROUND 3 FOUND, and the reason this normalizes once rather than
    // patching four places. Layer 1 keeps the FIRST placement of a key and
    // drops the later one. Slicing the RAW slots handed the viewer a window in
    // which only the later copy appeared — so it became the valid one, and the
    // visible order changed with the reader's scroll position.
    const base = backlogOf(6);
    const document = {
      ...base,
      order: {
        ...base.order,
        slots: [
          ...base.order.slots,
          { rank: 7, lead: 'i0001', members: ['i0001'], ready: true, holds: [] },
        ],
      },
      cycles: [],
    };
    // The duplicate is the LAST slot, so a window at the tail is exactly where
    // the earlier copy is out of sight.
    const tail = renderWorkspace(document, { ...WORDS, rail: { start: 5, count: 2 } });
    assert.equal(drawnKeys(tail.markup).includes('i0001'), false);
    // And the workspace says so once, from the one pass that dropped it.
    assert.ok(tail.diagnostics.some((one) => one.includes('already placed')));
  });

  it('does not offer the inspector an edge no zone drew', () => {
    const base = backlogOf(3);
    const document = {
      ...base,
      edges: [
        { field: 'blocked-by' as const, from: 'i0001', to: 'ghost' },
        { field: 'blocked-by' as const, from: 'i0001', to: 'i0002' },
      ],
    };
    const result = renderWorkspace(document, {
      ...WORDS,
      selection: { kind: 'issue', key: 'i0001' },
    });
    assert.equal(result.view.inspector.relationships.length, 1);
    assert.equal(/ghost/.test(result.markup), false);
  });
});

describe('an excluded row is a row, and the audit treats it like one', () => {
  // A `dead-duplicate-ref` names the DUPLICATE, and a duplicate is exactly what
  // puts a key in `excluded` — so this is the class most associated with an
  // exclusion, on the surface that was ignoring exclusions.
  const audit = {
    document: {
      issues: [
        { ref: 'i0001', title: 'issue i0001', state: 'open' as const },
        { ref: 'i0002', title: 'issue i0002', state: 'open' as const },
        { ref: 'i0003', title: 'issue i0003', state: 'closed' as const },
      ],
      edges: [
        { id: edgeIdentity('duplicate-of', 'i0002', 'i0003'), kind: 'duplicate-of' as const, from: 'i0002', to: 'i0003' },
      ],
    },
    graph: graphFor(['i0001', 'i0002', 'i0003']),
  };

  const base = backlogOf(3);
  const withExclusion = {
    ...base,
    order: {
      slots: base.order.slots.filter((slot) => slot.lead !== 'i0002'),
      excluded: [{ key: 'i0002', canonical: 'i0001', reason: 'duplicate-of' as const }],
    },
    cycles: [],
  };

  it('marks the excluded row when the audit has a finding for it', () => {
    const result = renderWorkspace(withExclusion, { ...WORDS, audit });
    assert.ok(result.view.audit?.rowFor('i0002') !== undefined, 'the fixture found nothing on i0002');
    const row = result.markup.match(/data-ig-key="i0002"[^>]*>/)?.[0];
    assert.ok(row !== undefined, 'the excluded row was not drawn');
    assert.match(row, new RegExp(`${AUDIT_SEVERITY_ATTRIBUTE}="`));
  });

  it('hides a CLEAN excluded row when the filter is on', () => {
    // Filtering only the slots left clean exclusion rows on screen while the
    // header said the filter was active — the toggle narrowing part of the rail
    // and claiming to have narrowed it.
    // `i0004` CARRIES NO FINDING, which is the whole point and took a failed
    // run to get right: a `dead-duplicate-ref` names BOTH ends — the duplicate
    // and the dead ref it points at — so the obvious candidates for a "clean"
    // excluded row were both dirty, and the test would have asserted the filter
    // hides a row it is supposed to keep.
    const four = backlogOf(4);
    const clean = {
      ...four,
      order: {
        slots: four.order.slots.filter((slot) => slot.lead !== 'i0004'),
        excluded: [{ key: 'i0004', canonical: 'i0001', reason: 'duplicate-of' as const }],
      },
      cycles: [],
    };
    const on = renderWorkspace(clean, { ...WORDS, audit, auditFiltered: true });
    assert.equal(on.view.audit?.rowFor('i0004'), undefined, 'the fixture made i0004 dirty');
    assert.equal(/data-ig-key="i0004"/.test(on.markup), false);
    // An affected row is still there, or the filter narrowed to nothing and
    // this would pass on a rail showing no rows at all.
    assert.match(on.markup, /data-ig-key="i0002"/);
  });
});

describe('every published command is operable by keyboard', () => {
  it('puts each data-ig-command on a button, across every zone', () => {
    // A PROPERTY OVER THE WHOLE SURFACE, not a check on the row that was wrong.
    // A plain element carrying a command has no tab stop and no native
    // Enter/Space activation, so the action is reachable by pointer and by
    // nothing else — and a host wiring the published attributes cannot repair
    // that without rebuilding semantics this package owes it. Written this way
    // so the NEXT control to publish a command is covered too.
    const document = backlogOf(4, {
      edges: [
        ['blocked-by', 'i0001', 'i0002'],
        ['duplicate-of', 'i0003', 'i0004'],
      ],
    });
    const markups = [
      renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup,
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0001', 'i0002') },
      }).markup,
      renderWorkspace(document, {
        ...WORDS,
        audit: { document: { issues: [], edges: [] }, graph: graphFor([]) },
      }).markup,
    ];

    const carriers = markups.flatMap((markup) =>
      [...markup.matchAll(/<([a-z]+)[^>]*\sdata-ig-command="/g)].map((match) => match[1]),
    );
    // Pin the denominator: a regex that matched nothing would pass vacuously.
    assert.ok(carriers.length >= 3, `only ${String(carriers.length)} commands were emitted`);
    assert.deepEqual([...new Set(carriers)], ['button']);
  });
});

describe('the surface renders words it was given and invents none', () => {
  it('renders the host\'s empty-state sentence', () => {
    const result = renderWorkspace(backlogOf(3), WORDS);
    assert.match(result.markup, /pick a row to inspect it/);
  });

  it('clears to nothing selected, which is what the control now says it does', () => {
    // THE CORRECTED CONTRACT, MADE EXECUTABLE. The module doc used to promise
    // that clearing "widens the list back", the word field was called
    // `clearFilter`, and the fixture duly labelled the button "show every
    // relationship" — three statements of a behaviour the design does not have,
    // on a button that empties the panel. §17b makes the inspector a projection
    // of the SELECTION, and `none` has no subject to list relationships for.
    const document = backlogOf(3, { edges: [['blocked-by', 'i0001', 'i0002']] });
    const edgeId = edgeIdentity('blocked-by', 'i0001', 'i0002');
    const cleared = selectionReducer({ kind: 'edge', edgeId }, { kind: 'clear' });
    const result = renderWorkspace(document, { ...WORDS, selection: cleared });

    assert.deepEqual(result.view.inspector.subject, { kind: 'none' });
    assert.deepEqual(result.view.inspector.relationships, []);
    assert.match(result.markup, /pick a row to inspect it/);
  });

  it('renders the clear control whenever there is a selection to clear', () => {
    // THE CONDITION IT ALWAYS WANTED. It was drawn only while `view.filtered`
    // was true — an EDGE selection — so a reader who had selected an issue had
    // no way back to nothing selected, on a control whose own doc says it
    // "returns to nothing selected" and whose command is `clear`. Both
    // selections are a selection; only `none` is not.
    const document = backlogOf(3, { edges: [['blocked-by', 'i0001', 'i0002']] });
    const filtered = renderWorkspace(document, {
      ...WORDS,
      selection: { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0001', 'i0002') },
    });
    const issue = renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0001' } });
    assert.match(filtered.markup, /clear the selection/);
    assert.match(issue.markup, /clear the selection/);
    // And absent where pressing it would do nothing: `INITIAL_SELECTION` is
    // already `none`, so a clear there is a control that cannot complete the
    // act it advertises.
    assert.equal(/clear the selection/.test(renderWorkspace(document, WORDS).markup), false);
  });

  it('names the panel, whatever is selected', () => {
    // UNCONDITIONAL. The zone used to open with whatever the selection resolved
    // to, so a reader who had selected nothing met a bare sentence in an
    // unnamed column.
    const document = backlogOf(3, { edges: [['blocked-by', 'i0001', 'i0002']] });
    for (const selection of [
      undefined,
      { kind: 'issue', key: 'i0001' } as const,
      { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0001', 'i0002') } as const,
    ]) {
      // READ OFF THE FIXTURE, NEVER SPELLED HERE. The words object is the
      // whole subject of the assertion — that the panel draws what it was
      // GIVEN — so a literal here would pass on a renderer that ignored the
      // input and wrote the same string itself, which is exactly what a
      // fixture reading `inspector: 'inspector'` made undetectable.
      assert.ok(
        inspectorOf(renderWorkspace(document, { ...WORDS, selection }).markup).includes(
          `<h2 class="ig-inspector-name">${WORKSPACE_WORDS.inspector}</h2>`,
        ),
        String(selection?.kind),
      );
    }
  });
});

describe('a relationship row says what it is, and which way round', () => {
  // AE1's three shapes on one subject: an OUTGOING directed edge, a SYMMETRIC
  // one, and an INCOMING directed edge. `together-with` needs its members in one
  // slot or layer 1 drops the edge as undrawable, which is why `i0003` is folded
  // into `i0001`'s unit rather than left as its own row.
  const document = backlogOf(5, {
    unitOf: { i0003: 'i0001' },
    edges: [
      ['blocked-by', 'i0001', 'i0002'],
      ['together-with', 'i0001', 'i0003'],
      ['duplicate-of', 'i0004', 'i0001'],
    ],
  });
  const panel = inspectorOf(
    renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup,
  );

  it('words an outgoing edge from the subject\u2019s end, and draws the other end', () => {
    const row = rowFor(panel, 'blocked-by');
    assert.match(row, /data-direction="outgoing"/);
    assert.match(row, /<span class="ig-glyph" aria-hidden="true">\u2298<\/span><span>is blocked by<\/span>/);
    assert.match(row, /<span class="ig-relationship-ref">i0002<\/span>/);
    // AND NOT THE SUBJECT BACK. The row used to draw the field's machine name
    // and BOTH endpoints, one of which is the issue whose panel this is.
    assert.equal(/ig-relationship-ref">i0001</.test(row), false, 'the row draws the subject back');
  });

  it('words an INCOMING edge with the reverse verb, never the forward one', () => {
    // THE DISCRIMINATING ASSERTION OF THE WHOLE ROW. `duplicate-of` from #i0004
    // to #i0001 means i0001 is the DUPLICATED one; a row that drew the forward
    // label here would assert the exact opposite of the relationship, and
    // `data-direction` — which is published and was drawn by nothing — is not a
    // fix a reader can apply in their head.
    const row = rowFor(panel, 'duplicate-of');
    assert.match(row, /data-direction="incoming"/);
    // "#2250 is a duplicate of this" (#308): the other issue first, then the phrase.
    assert.match(
      row,
      /<span class="ig-relationship-kind"><span class="ig-glyph" aria-hidden="true">\u2261<\/span><span class="ig-relationship-ref">i0004<\/span> <span>is a duplicate of this<\/span><\/span>/,
    );
    assert.equal(/>is a duplicate of</.test(row), false, 'the inbound row took the forward label');
  });

  it('claims no direction for a symmetric kind, at either end', () => {
    // `together-with` states one fact whichever way round it is stored, so
    // there is no reverse verb to take and no direction to publish.
    const row = rowFor(panel, 'together-with');
    assert.equal(/data-direction/.test(row), false, 'a symmetric edge claimed a direction');
    assert.match(row, /<span class="ig-glyph" aria-hidden="true">\u29c9<\/span><span>goes together with<\/span>/);
    assert.match(row, /<span class="ig-relationship-ref">i0003<\/span>/);

    // BOTH ENDS, AND THE FIXTURE HAS TO ALLOW TWO. "At either end" was asserted
    // above against `together-with`, whose members must share ONE slot or layer
    // 1 drops the edge — so the second subject was a unit PARTNER, which
    // `inspectorView` canonicalizes back to the lead. Both renders were the
    // identical panel, and the assertion could not fail however the `to` end
    // was worded. `serialize-with` is symmetric and needs no unit folding, so
    // `i0002` is a genuinely different subject: its row draws the other
    // reference, and a direction read off the stored order would surface here
    // as `data-direction` and as an `inbound` marker in place of the remove.
    const pair = backlogOf(4, { edges: [['serialize-with', 'i0001', 'i0002']] });
    const ends = ['i0001', 'i0002'].map((key) =>
      rowFor(
        inspectorOf(renderWorkspace(pair, { ...WORDS, selection: { kind: 'issue', key } }).markup),
        'serialize-with',
      ),
    );
    const [fromEnd = '', toEnd = ''] = ends;
    assert.match(fromEnd, /<span class="ig-relationship-ref">i0002<\/span>/);
    assert.match(toEnd, /<span class="ig-relationship-ref">i0001<\/span>/, 'the two ends render one panel');
    for (const end of ends) {
      assert.equal(/data-direction/.test(end), false, end);
      assert.match(end, /<span class="ig-glyph" aria-hidden="true">\u21c4<\/span><span>serializes with<\/span>/);
      // NO DIRECTION MEANS NO INBOUND SLOT EITHER. A symmetric edge read as
      // incoming loses its remove control, which is the visible half of the
      // same defect and the half a reader would report.
      assert.match(end, /class="ig-relationship-remove"/, end);
    }
  });

  it('gives an inbound row no remove control, and every other row one', () => {
    // AN INBOUND EDGE'S FIELD IS IN THE OTHER ISSUE'S BODY, so this panel's
    // subject cannot declare it away. Its second line says so, after the other
    // issue's title, as the board's ".ot" does (#308).
    const inbound = rowFor(panel, 'duplicate-of');
    assert.equal(/ig-relationship-remove/.test(inbound), false, 'an inbound row offers a remove');
    // The note keeps its own span, so a long title cannot hide it (review-41, PR 325).
    assert.match(
      inbound,
      /<span class="ig-relationship-other"><span class="ig-relationship-title">Issue i0004<\/span><span class="ig-relationship-note">\u00a0· declared elsewhere<\/span><\/span>/,
    );

    for (const field of ['blocked-by', 'together-with']) {
      assert.match(rowFor(panel, field), /class="ig-relationship-remove"/, field);
    }
  });

  it('#308 names the other issue by its title on the row\u2019s second line', () => {
    assert.match(rowFor(panel, 'blocked-by'), /<span class="ig-relationship-other"><span class="ig-relationship-title">Issue i0002<\/span><\/span>/);
  });

  it('addresses the remove control at its OWN row, and names it as an attribute', () => {
    // THE GLYPH CARRIES NO NAME. `✕` announces as whatever a screen reader's
    // character table calls it, so it is hidden and the host's word is the
    // button's `aria-label` — on the BUTTON, because a span takes the generic
    // role and ARIA prohibits naming one. The row's own description follows
    // the word (#176), so two rows' removes are two different names.
    const row = rowFor(panel, 'together-with');
    // COMPARED AS A STRING, NOT AS A PATTERN. `edgeIdentity` joins with `|`,
    // which is ALTERNATION inside a RegExp — so the same assertion written as
    // `new RegExp(...)` decomposes into several alternatives and passes on the
    // shortest of them. A mutation test caught it: dropping `aria-hidden` from
    // the glyph left the pattern version green. This file already records the
    // same trap once, on the canvas's edge ids.
    assert.ok(
      row.includes(
        `<button type="button" class="ig-relationship-remove" data-ig-command="delete" data-ig-target="${edgeIdentity('together-with', 'i0001', 'i0003')}" aria-label="unlink this row goes together with i0003"><span class="ig-glyph" aria-hidden="true">\u2715</span></button>`,
      ),
      row,
    );
    // EACH ROW NAMES A DIFFERENT EDGE, which is the property a per-row control
    // needs and the one a selection-addressed delete cannot have.
    const targets = [
      ...listOf(panel).matchAll(/data-ig-command="delete" data-ig-target="([^"]+)"/g),
    ].map((match) => match[1]);
    assert.deepEqual(targets, [
      edgeIdentity('blocked-by', 'i0001', 'i0002'),
      edgeIdentity('together-with', 'i0001', 'i0003'),
    ]);
  });

  it('marks the selected row as selected, and gives it no remove', () => {
    // The package's own state name, from `treatmentForState` — the same word the
    // canvas's halo is announced with. A `selected` on the words object would be
    // a second spelling of one the overlay grammar already publishes.
    const selected = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0001', 'i0002') },
      }).markup,
    );
    const row = rowFor(selected, 'blocked-by');
    // The strong fill shows it (RULES); the word stays for a screen reader (#308).
    assert.match(row, /^<li class="ig-relationship"[^>]* data-ig-selected="true">/);
    assert.match(row, /<span class="ig-relationship-state ig-hidden-words" data-ig-state="selected">selected<\/span>/);
    assert.equal(/ig-relationship-remove/.test(row), false);
    // WITH NO ISSUE SUBJECT THERE IS NO "OTHER END", so both are drawn and the
    // kind takes its plain forward wording.
    //
    // AND EACH END IS NAMED. Order alone would leave which reference is which
    // to be inferred, which is exactly what §17b's statement exists to stop —
    // `directionSpec` published these two roles before the statement became
    // this row, and the row publishes them now.
    assert.match(row, /<span>is blocked by<\/span><\/span> <span class="ig-relationship-ref" data-ig-role="from">i0001<\/span> <span class="ig-relationship-ref" data-ig-role="to">i0002<\/span>/);
  });

  it('states an empty list rather than drawing none', () => {
    // AE5. The heading with nothing under it reads as a list that failed to
    // load, rather than as an issue that is genuinely related to nothing.
    const alone = inspectorOf(
      renderWorkspace(backlogOf(3), { ...WORDS, selection: { kind: 'issue', key: 'i0002' } }).markup,
    );
    assert.match(alone, /<p class="ig-inspector-none">nothing is related to this<\/p>/);
    assert.equal(/ig-relationship-list/.test(alone), false, 'an empty list was still drawn');
    // AND NOT TWICE OVER. With nothing selected the panel already says so once,
    // in its own words; adding "nothing is related to this" under it would state
    // one absence in two registers on the render where nothing has been asked.
    const nothing = inspectorOf(renderWorkspace(backlogOf(3), WORDS).markup);
    assert.match(nothing, /pick a row to inspect it/);
    assert.equal(/ig-inspector-none/.test(nothing), false);
  });
});

describe('the create path begins in the panel, and its digits are the keyboard\u2019s', () => {
  const document = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] });
  const selection = { kind: 'issue', key: 'i0001' } as const;
  const draft = { source: 'i0001', target: null, kind: null } as const;

  it('draws + add for an issue, and nothing to add from with no subject', () => {
    // THE CONTROL PUBLISHES ITS SUBJECT, exactly as a row's remove control
    // does. `reduceHost`'s `add` arm read the raw selection while the panel
    // around it is worded from the slot LEAD, so a together-unit partner drew
    // one issue's panel and began a relationship from another.
    assert.ok(
      inspectorOf(renderWorkspace(document, { ...WORDS, selection }).markup).includes(
        '<button type="button" class="ig-inspector-addbutton" data-ig-command="add" data-ig-target="i0001">begin a relationship' +
          '<span class="ig-inspector-addkey" aria-hidden="true">r</span></button>',
      ),
      inspectorOf(renderWorkspace(document, { ...WORDS, selection }).markup),
    );
    // `reduceHost`'s `add` reads `selectedKey`, which answers `null` for an edge
    // selection and for none — so the control would publish an act that cannot
    // complete.
    for (const without of [
      undefined,
      { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0001', 'i0002') } as const,
    ]) {
      assert.equal(
        /data-ig-command="add"/.test(renderWorkspace(document, { ...WORDS, selection: without }).markup),
        false,
      );
    }
  });

  it('numbers the kind list from the table the keyboard reads', () => {
    // AE2, OVER THE MARKUP. Both expectations are derived from `EDGE_FIELDS`,
    // never from `KIND_KEYS` — a comparison against the table the renderer walks
    // would be true however that table was built.
    const panel = inspectorOf(renderWorkspace(document, { ...WORDS, selection, draft }).markup);
    const digits = [...panel.matchAll(/<span class="ig-kind-digit">([^<]*)<\/span>/g)].map(
      (match) => match[1],
    );
    assert.deepEqual(digits, EDGE_FIELDS.map((_, index) => String(index + 1)));
    const kinds = [...panel.matchAll(/data-ig-command="kind" data-ig-value="([^"]+)"/g)].map(
      (match) => match[1],
    );
    assert.deepEqual(kinds, [...EDGE_FIELDS]);
    // AND THE ENTRY IS WORDED BY THE EDGE VOCABULARY, so an entry and the row it
    // becomes read the same. The picker's `kinds` record is a different
    // register — worded to sit inside a clause — and using it here would put two
    // wordings of one kind on one screen.
    // AE5: §17a's ORDER, glyph then word then the digit chip. The kind is what
    // the reader is choosing between, so it is read first and the key follows.
    assert.match(panel, /<span class="ig-glyph" aria-hidden="true">\u2298<\/span><span>is blocked by<\/span><span class="ig-kind-digit">1<\/span>/);
  });

  it('shows one step at a time, and none of it while a canvas drop is in flight', () => {
    const stepped = inspectorOf(renderWorkspace(document, { ...WORDS, selection, draft }).markup);
    // `+ add` BEGINS a draft, and `create/draft.ts` makes `begin` reset the kind
    // and the target — so a reader mid-draft offered it again would silently
    // discard the slot they had just filled.
    assert.equal(/data-ig-command="add"/.test(stepped), false, 'add is drawn beside its own list');

    // TWO CHOOSERS WRITING TO ONE DRAFT is what the shell's own drop guard
    // prevented while it drew both of them; the panel now restates it for the
    // half it draws.
    const dropped = inspectorOf(
      renderWorkspace(document, { ...WORDS, selection, draft, drop: { x: 40, y: 50 } }).markup,
    );
    assert.equal(/ig-kind-list/.test(dropped), false, 'the panel list appeared beside a floating one');

    // The target step is the shell's — a live input over the reader's query,
    // which a markup-only renderer cannot be.
    const typed = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection,
        draft: { source: 'i0001', target: null, kind: 'blocked-by' },
      }).markup,
    );
    assert.equal(/ig-kind-list/.test(typed), false);
    assert.equal(/data-ig-command="add"/.test(typed), false);
  });

  it('draws + add on the relationships header, whatever the list under it holds', () => {
    // AE1/AE8. §17a's reason for the move is the list BETWEEN the heading and
    // the control, so the pin is that the control's place does not depend on
    // it: the same header, with three rows under it and with none.
    const head = /<div class="ig-inspector-relationships-head">.*?<\/div>/;
    for (const [key, note] of [
      ['i0001', 'an issue with relationships'],
      ['i0004', 'an issue with none'],
    ] as const) {
      const panel = inspectorOf(
        renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key } }).markup,
      );
      const header = head.exec(panel)?.[0] ?? '';
      // THE TOTAL RIDES IN THE HEADING (#303, the board's "Relationships 17"), and only where there is one.
      assert.match(
        header,
        key === 'i0001'
          ? /<h3 class="ig-inspector-heading">relationships<span class="ig-relationship-count"> \d+<\/span><\/h3>/
          : /<h3 class="ig-inspector-heading">relationships<\/h3>/,
        note,
      );
      assert.match(header, /class="ig-inspector-addbutton"/, `+ add is outside the header for ${note}`);
    }
    // AND THE EMPTY PANEL STILL SAYS SO. The control moving up must not displace
    // the sentence that states an issue is related to nothing.
    const empty = inspectorOf(
      renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0004' } }).markup,
    );
    assert.match(empty, /<p class="ig-inspector-none">nothing is related to this<\/p>/);
  });

  it('draws the key that begins a relationship on the control, hidden from a reader', () => {
    // AE3. THE PACKAGE DRAWS IT, so a host rendering this markup without
    // mounting gets the hint — the whole point of moving it off `MountWords.keys`.
    const panel = inspectorOf(renderWorkspace(document, { ...WORDS, selection }).markup);
    // ASSERTED AS THE WHOLE ELEMENT, NOT AS `includes(RELATE_KEY)`. The key is
    // one character and this panel already contains "relationships" — a
    // containment test over the markup passes with the hint deleted.
    assert.match(
      panel,
      new RegExp(`<span class="ig-inspector-addkey" aria-hidden="true">${RELATE_KEY}</span></button>`),
    );
    // AND IT IS THE BINDING'S OWN KEY. Compared against the map rather than
    // against a literal, so moving the binding fails here instead of leaving a
    // hint that names a key which no longer does anything.
    assert.equal(
      keyIntent({ key: RELATE_KEY }, { focused: 'i0001', match: null, selectedEdge: null, interaction: 'canvas' }).kind,
      'create',
    );
  });

  it('keeps + add where main draws it, on a panel that is not the draft\u2019s source', () => {
    // AE7. THE `add` ARM ASKS NOTHING ABOUT `drop` OR `draft.kind`, and this
    // pins that as it stands rather than as it might be. On a panel whose
    // subject is NOT the draft's source, `+ add` is drawn at the target step and
    // under a live drop. Whether it SHOULD be is autnmy/issuegraph#147's
    // question; this change moves where controls sit and must not quietly
    // change when they appear, so the case is fixed here in both directions.
    //
    // THE EXISTING FIXTURES CANNOT SEE IT — they select the draft's own source,
    // the one subject this arm refuses — which is why it needs its own.
    const elsewhere = { kind: 'issue', key: 'i0003' } as const;
    for (const [options, note] of [
      [{ draft: { source: 'i0001', target: null, kind: 'blocked-by' } }, 'the target step'],
      [{ draft, drop: { x: 40, y: 50 } }, 'a live drop'],
    ] as const) {
      const panel = inspectorOf(
        renderWorkspace(document, { ...WORDS, selection: elsewhere, ...options }).markup,
      );
      assert.match(panel, /data-ig-command="add"/, `+ add stopped being drawn at ${note}`);
      assert.match(panel, /data-ig-target="i0003"/, `+ add began from the wrong issue at ${note}`);
      // AND STILL NO LIST BESIDE IT: the kind step is the shell's at both.
      assert.equal(/ig-kind-list/.test(panel), false, `a panel list appeared at ${note}`);
    }
  });

  it('heads the numbered kinds with its own word, not the control\u2019s label', () => {
    // AE4. §17a HEADS THE LIST, in the caps treatment the stylesheet declared
    // for three headings while the markup drew two.
    const panel = inspectorOf(renderWorkspace(document, { ...WORDS, selection, draft }).markup);
    assert.match(
      panel,
      new RegExp(`<h3 class="ig-inspector-heading">${WORKSPACE_WORDS.addRelationshipHeading}</h3><ul class="ig-kind-list">`),
    );
    // AND IT IS A SECOND WORD, WHICH IS THE WHOLE REASON THE FIELD EXISTS.
    // `addRelationship` is the CONTROL's label — the frame writes it `+ add` —
    // and this is the section name over the five choices. The fixture words them
    // differently on purpose, so drawing either one where the other belongs
    // fails here rather than passing on a coincidence.
    assert.notEqual(WORKSPACE_WORDS.addRelationshipHeading, WORKSPACE_WORDS.addRelationship);
    assert.equal(
      new RegExp(`<h3 class="ig-inspector-heading">${WORKSPACE_WORDS.addRelationship}</h3>`).test(panel),
      false,
      'the kind list is headed with the control\u2019s label',
    );
    // NO DRAFT, NO HEADING: it belongs to the step, not to the panel.
    const resting = inspectorOf(renderWorkspace(document, { ...WORDS, selection }).markup);
    assert.equal(/ig-kind-list/.test(resting), false);
    assert.equal(
      new RegExp(`<h3 class="ig-inspector-heading">${WORKSPACE_WORDS.addRelationshipHeading}</h3>`).test(resting),
      false,
    );
  });

  it('draws no + add beside a live kind list, on a panel that is not its source', () => {
    // AE2, THE HALF THE ORDERED RETURNS USED TO MAKE UNREPRESENTABLE. The two
    // placements now read one derived value from two sites, so nothing in the
    // types stops a later edit drawing the control on the `kinds` arm. This is
    // the pin standing where that ordering did, and it is asked of the panel a
    // diverged draft reaches rather than only of the draft's own.
    const panel = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0003' },
        draft,
      }).markup,
    );
    assert.match(panel, /ig-kind-list/);
    assert.equal(/data-ig-command="add"/.test(panel), false, 'add is drawn beside a foreign list');
  });

  it('draws the kind step under a panel that is NOT its source, and says whose it is', () => {
    // THE DEFECT THIS PINS, AND IT WAS INTRODUCED BY THE FIX ABOVE IT. `pointed`
    // diverts a click to the draft only once a KIND has been chosen, so at the
    // kind step a click anywhere else moves the selection and leaves
    // `draft.source` where it was — and `R` on a together unit's non-lead member
    // begins a draft from the member while the panel is canonicalized onto the
    // slot's lead, so the two diverge with no click at all. Withholding the list
    // there left the reader a LIVE draft with no pointer route to it: no
    // choices, and no cancel, because the cancel sits with the list. The shell
    // draws no chooser at this step either — its floating one needs a drop and
    // its target search needs a kind — so "the shell's cancel still reaches it"
    // was false.
    const diverged = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0004' },
        draft,
      }).markup,
    );
    assert.match(diverged, /ig-kind-list/, 'the reader cannot see the choices');
    assert.match(
      diverged,
      /<button type="button" class="ig-inspector-cancel" data-ig-command="cancel">abandon the draft<\/button>/,
      'the reader cannot abandon the draft with a pointer',
    );

    // AND IT NAMES THE SOURCE, which is what makes drawing it honest: the panel
    // is headed by `i0004` and the write would go out from `i0001`. The phrase
    // is the host's and the reference is the package's, as the why-rank
    // sentence's unit clause already is.
    assert.match(
      diverged,
      /<p class="ig-inspector-source">the draft starts at <span class="ig-id">i0001<\/span><\/p>/,
    );

    // `+ add` IS NOT DRAWN BESIDE IT. It does not cancel a draft, it RESETS one
    // — `begin` clears the kind and the target — so on a panel that is not the
    // source it silently moves the write to whatever the reader is looking at.
    assert.equal(/data-ig-command="add"/.test(diverged), false, 'a reset wearing the label of a start');
  });

  it('keeps a live draft cancellable on a panel with no subject at all', () => {
    // `reconcileHost` REACHES THIS. It clears a selection whose issue a landed
    // write removed and leaves a draft begun from a DIFFERENT issue standing,
    // because that draft's own references are all still in the document — so
    // the panel resolves to `none` with a live draft under it. Guarding the
    // whole create step on `subject.kind === 'issue'` took the choices and the
    // cancel away there too.
    const orphaned = inspectorOf(renderWorkspace(document, { ...WORDS, draft }).markup);
    assert.match(orphaned, /ig-kind-list/);
    assert.match(orphaned, /data-ig-command="cancel"/);
    assert.match(
      orphaned,
      /<p class="ig-inspector-source">the draft starts at <span class="ig-id">i0001<\/span><\/p>/,
    );
    // `+ add` IS STILL WITHHELD, and for its own reason rather than this one:
    // `reduceHost`'s `add` arm answers `null` with nothing selected, so the
    // control could not complete the act it advertises.
    assert.equal(/data-ig-command="add"/.test(orphaned), false);
  });

  it('offers a way out of the draft it opened, and names no source on its own panel', () => {
    // A DRAFT THE READER CANNOT ABANDON is worse than one they cannot start —
    // `create/keys.ts` says so for the keyboard, and the pointer path lost its
    // own cancel when the step moved out of the shell's chooser.
    const own = inspectorOf(renderWorkspace(document, { ...WORDS, selection, draft }).markup);
    assert.match(
      own,
      /<button type="button" class="ig-inspector-cancel" data-ig-command="cancel">abandon the draft<\/button>/,
    );
    // THE SOURCE LINE IS ONLY FOR THE DIVERGED CASE. On the source's own panel
    // it would name the issue whose heading is directly above it — the same
    // fact twice, in two registers.
    assert.equal(/ig-inspector-source/.test(own), false, 'the panel names its own subject back');
  });
});

describe('a refused relationship is drawn where the reader was building it', () => {
  const document = backlogOf(4, {
    edges: [
      ['blocked-by', 'i0001', 'i0002'],
      ['blocked-by', 'i0001', 'i0003'],
    ],
  });
  const refused = edgeIdentity('blocked-by', 'i0001', 'i0002');

  it('draws the store\u2019s code and the host\u2019s word, and keeps the other rows', () => {
    // AE3. `would-cycle` is the refusal this package family cannot detect for
    // itself — it comes from the host's guard — so it arrives only after the
    // reader has committed to the relationship, and before this the panel they
    // had just used said nothing about it at all.
    const panel = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0001' },
        refusals: [{ edgeId: refused, code: 'would-cycle', mutationId: 'm-refused', carrier: 'i0001', phantom: true }],
      }).markup,
    );
    const capsule = panel.slice(
      panel.indexOf('<li class="ig-relationship-refused"'),
      panel.indexOf('</li>', panel.indexOf('<li class="ig-relationship-refused"')),
    );
    // THE CODE IS THE STORE'S VOCABULARY VERBATIM, so a host styles or counts
    // refusals without matching a sentence.
    assert.match(capsule, /data-ig-code="would-cycle"/);
    assert.match(capsule, /<span class="ig-relationship-reason">that would close a loop<\/span>/);
    // THE WORD IS KEYED OFF THE CODE, not one message for every refusal.
    assert.equal(/that field holds one reference/.test(capsule), false);
    // The relationship it was about is still named, so the reader knows which
    // edit was refused — as a DESCRIPTION, not as a control. See the suite
    // below for the control half.
    assert.match(
      capsule,
      /<span class="ig-relationship-name"><span class="ig-relationship-kind"><span class="ig-glyph" aria-hidden="true">⊘<\/span><span>is blocked by<\/span><\/span> <span class="ig-relationship-ref">i0002<\/span><\/span>/,
    );

    // AND IT IS NOT ALSO AN ORDINARY ROW. A refused edit is not a relationship:
    // listing it beside the real ones would assert one the document does not
    // have, with a `✕` offering to remove something that was never added.
    assert.equal(
      panel.includes(
        `<li class="ig-relationship" data-edge="blocked-by" data-direction="outgoing"><button type="button" class="ig-relationship-select" data-ig-command="select-edge" data-ig-target="${refused}"`,
      ),
      false,
      'the refused edge is listed as an ordinary row as well',
    );
    // The subject's other relationship is untouched.
    const survivor = rowFor(panel, 'blocked-by');
    assert.ok(
      survivor.includes(`data-ig-target="${edgeIdentity('blocked-by', 'i0001', 'i0003')}"`),
      survivor,
    );
  });

  it('draws no capsule when nothing was refused', () => {
    const panel = inspectorOf(
      renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup,
    );
    assert.equal(/ig-relationship-refused/.test(panel), false);
    assert.equal(/data-ig-code/.test(panel), false);
  });

  it('still says so for a refusal the host\u2019s document does not carry', () => {
    // §17b's rule has two halves — never snapped back, and never silently
    // dropped — and the second one fails quietly. The store draws a refused
    // create as a phantom so a surface can mark it, but that reaches the
    // renderer only through the HOST's projection: a host projecting landed
    // edges alone hands us a code and nothing to word it against.
    const panel = inspectorOf(
      renderWorkspace(backlogOf(4), {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0001' },
        refusals: [{ edgeId: edgeIdentity('blocked-by', 'i0001', 'i0009'), code: 'unknown-issue', mutationId: 'm-refused', carrier: 'i0001', phantom: true }],
      }).markup,
    );
    assert.match(panel, /<li class="ig-relationship-refused" data-ig-code="unknown-issue">/);
    assert.match(panel, /that issue is not in this backlog/);
  });

  it('draws a refusal about another pair on nobody\u2019s panel but its own', () => {
    // THE OTHER HALF OF "NEVER SILENTLY DROPPED", and the one it was traded
    // for. `refusals` is one list for the whole surface, and an unmatched
    // refusal was appended to EVERY panel — so a `would-cycle` between two
    // issues the reader is not looking at was stated under the heading of one
    // that has nothing to do with it.
    //
    // THE FIXTURE HAS EDGES, WHICH THE FIRST VERSION OF THIS TEST DID NOT. A
    // document with no relationships cannot tell "the panel drew nothing
    // because the refusal was filtered" from "the panel drew nothing because
    // there was nothing to draw"; `i0001` here has a row of its own, so the
    // capsule's absence is about the capsule.
    const elsewhere = edgeIdentity('blocked-by', 'i0005', 'i0006');
    const panel = inspectorOf(
      renderWorkspace(
        backlogOf(6, {
          edges: [
            ['blocked-by', 'i0001', 'i0002'],
            ['blocked-by', 'i0005', 'i0006'],
          ],
        }),
        {
          ...WORDS,
          selection: { kind: 'issue', key: 'i0001' },
          refusals: [{ edgeId: elsewhere, code: 'would-cycle', mutationId: 'm-refused', carrier: 'i0005', phantom: true }],
        },
      ).markup,
    );
    assert.equal(/ig-relationship-refused/.test(panel), false, 'another pair\u2019s refusal');
    assert.equal(/that would close a loop/.test(panel), false);
    // The subject's own row is still there, so the filter narrowed rather than
    // emptied.
    assert.ok(rowFor(panel, 'blocked-by').includes(edgeIdentity('blocked-by', 'i0001', 'i0002')));
  });

  it('states a refusal carried by a together unit\u2019s PARTNER on the unit\u2019s panel', () => {
    // THE DIVERGENCE THE PANEL CANNOT SEE FROM AN EDGE. `inspectorView` folds a
    // together unit onto its slot's LEAD and words the whole panel from it, so
    // a reader working from a PARTNER — `R` on a non-lead member begins a draft
    // from that member — makes an edit whose edge names the partner while the
    // panel around them is headed by the lead. Asked "does this edge name my
    // subject", the answer is no, and the reason the edit was refused was
    // stated on no panel at all.
    //
    // THE REFUSED EDGE NAMES NEITHER END OF THE PANEL'S SUBJECT, deliberately:
    // this pins the carrier rather than a coincidence of endpoints. The unit's
    // members are what the panel speaks for, and `unitPartners` is
    // `inspectorView`'s own record of them.
    const unit = backlogOf(6, {
      edges: [['blocked-by', 'i0001', 'i0004']],
      unitOf: { i0002: 'i0001' },
    });
    const partnerEdge = edgeIdentity('blocked-by', 'i0002', 'i0003');
    const options = {
      ...WORDS,
      refusals: [{ edgeId: partnerEdge, code: 'would-cycle' as const, mutationId: 'm-refused', carrier: 'i0002', phantom: true }],
    };
    for (const key of ['i0001', 'i0002']) {
      // EITHER SELECTION, ONE PANEL. Both canonicalize onto the lead, so this
      // is the same render twice — which is exactly the point: the reader who
      // selected the partner and the reader who selected the lead are looking
      // at one panel, and the refusal belongs on it whichever way they got there.
      const panel = inspectorOf(
        renderWorkspace(unit, { ...options, selection: { kind: 'issue', key } }).markup,
      );
      assert.match(panel, /<li class="ig-relationship-refused" data-ig-code="would-cycle"/, key);
      assert.match(panel, /that would close a loop/, key);
    }
    // AND NOWHERE ELSE. `i0004` is at the other end of the lead's own
    // relationship, so its panel lists a row and is not empty for a reason
    // unrelated to the filter.
    const elsewhere = inspectorOf(
      renderWorkspace(unit, { ...options, selection: { kind: 'issue', key: 'i0004' } }).markup,
    );
    assert.equal(/ig-relationship-refused/.test(elsewhere), false, 'a partner\u2019s refusal on another panel');
    assert.ok(rowFor(elsewhere, 'blocked-by').includes(edgeIdentity('blocked-by', 'i0001', 'i0004')));
  });

  it('reports the LAST refusal on an edge, in the order the list arrives', () => {
    // ONE ROW STATES ONE REASON, and the reader can be refused twice on one
    // relationship. The last is the one they just caused; the first is one they
    // have read and moved past. The collapse is `Map`'s repeated-key rule over
    // this list, so the list's ORDER is load-bearing — which is why the option
    // is a list and not a map a caller has already collapsed.
    const document_ = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] });
    const landed_ = edgeIdentity('blocked-by', 'i0001', 'i0002');
    const both = [
      { edgeId: landed_, code: 'unknown-edge' as const, mutationId: 'm-refused', carrier: 'i0001', phantom: false },
      { edgeId: landed_, code: 'duplicate-edge' as const, mutationId: 'm-refused', carrier: 'i0001', phantom: false },
    ];
    const panel = inspectorOf(
      renderWorkspace(document_, {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0001' },
        refusals: both,
      }).markup,
    );
    const row = rowFor(panel, 'blocked-by');
    assert.match(row, /data-ig-code="duplicate-edge"/);
    assert.match(row, /that relationship is already declared/);
    assert.equal(/that relationship is already gone/.test(panel), false, 'the older reason');
    // REVERSED, THE OTHER ONE WINS — so this measures the rule rather than the
    // fixture's happening to end on the code being asserted.
    const reversed = inspectorOf(
      renderWorkspace(document_, {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0001' },
        refusals: [...both].reverse(),
      }).markup,
    );
    assert.match(rowFor(reversed, 'blocked-by'), /data-ig-code="unknown-edge"/);
  });

  it('draws no capsule at all where there is no subject to draw one for', () => {
    // WITH NOTHING SELECTED THE PANEL SAYS SO, AND SAYS NOTHING ELSE. An
    // unfiltered append put the capsule under "pick a row to inspect it" — and
    // because the list was then non-empty, it also suppressed the stated empty
    // line that renders exactly when there is nothing to list.
    const document = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] });
    const refusals = [
      { edgeId: edgeIdentity('blocked-by', 'i0001', 'i0002'), code: 'would-cycle' as const, mutationId: 'm-refused', carrier: 'i0001', phantom: true },
    ];
    const nothing = inspectorOf(renderWorkspace(document, { ...WORDS, refusals }).markup);
    assert.equal(/ig-relationship-refused/.test(nothing), false, 'a capsule with nothing selected');
    assert.match(nothing, /pick a row to inspect it/);

    // AND NOT FOR AN EDGE SELECTION EITHER, unless the refusal is about the one
    // edge on show: the panel is one relationship, and a refusal about a
    // different one is not part of it.
    const otherEdge = inspectorOf(
      renderWorkspace(backlogOf(6, {
        edges: [
          ['blocked-by', 'i0001', 'i0002'],
          ['blocked-by', 'i0005', 'i0006'],
        ],
      }), {
        ...WORDS,
        selection: { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0001', 'i0002') },
        refusals: [
          { edgeId: edgeIdentity('blocked-by', 'i0005', 'i0006'), code: 'would-cycle' as const, mutationId: 'm-refused', carrier: 'i0005', phantom: true },
        ],
      }).markup,
    );
    assert.equal(/ig-relationship-refused/.test(otherEdge), false);
  });
});

describe('a refusal about a relationship that EXISTS keeps the relationship', () => {
  // The codes that mark a landed edge — `duplicate-edge`, `unchanged-kind`,
  // `symmetric-edge` — refuse an edit ABOUT an edge rather than an edge into
  // being. `store/validity.ts` marks the original for a retype or flip whose
  // result has the identity it started from, and `project` folds a refused
  // duplicate create onto the edge it duplicates.
  const document = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] });
  const landed = edgeIdentity('blocked-by', 'i0001', 'i0002');
  const panel = inspectorOf(
    renderWorkspace(document, {
      ...WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      refusals: [{ edgeId: landed, code: 'duplicate-edge', mutationId: 'm-refused', carrier: 'i0001', phantom: false }],
    }).markup,
  );

  it('keeps the row, its selector and its remove control', () => {
    // THE DEFECT THIS PINS. With the capsule replacing the row for every code,
    // "that relationship is already declared" took the declared relationship
    // off the panel — so the reader was told about an edge and left with no
    // control on any surface that could remove it.
    const row = rowFor(panel, 'blocked-by');
    assert.ok(row.includes(`data-ig-command="select-edge" data-ig-target="${landed}"`), row);
    assert.ok(
      row.includes(`class="ig-relationship-remove" data-ig-command="delete" data-ig-target="${landed}"`),
      row,
    );
    assert.equal(/ig-relationship-refused/.test(panel), false, 'the row was replaced by a capsule');
  });

  it('attaches the reason and the store\u2019s code to that row', () => {
    const row = rowFor(panel, 'blocked-by');
    assert.match(row, /<li class="ig-relationship" data-edge="blocked-by" data-direction="outgoing" data-ig-code="duplicate-edge">/);
    assert.match(row, /<span class="ig-relationship-reason">that relationship is already declared<\/span>/);
  });

  it('still replaces the row for a refusal about an edge that does not exist', () => {
    // The other half of the same question, on one fixture, so the two answers
    // cannot drift: `phantom` is what separates them and nothing else is.
    const phantom = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0001' },
        refusals: [{ edgeId: landed, code: 'would-cycle', mutationId: 'm-refused', carrier: 'i0001', phantom: true }],
      }).markup,
    );
    assert.match(phantom, /<li class="ig-relationship-refused" data-ig-code="would-cycle"/);
    assert.equal(
      /class="ig-relationship-remove"/.test(phantom),
      false,
      'a remove control for an edge that was never added',
    );
  });

  it('gives a phantom capsule no select-edge, while the landed refusal keeps one', () => {
    // THE OTHER CONTROL ON THE SAME CAPSULE. `phantom` withheld the `✕` from the
    // start and the capsule went on reusing the row's HEAD, which is itself a
    // `select-edge` — so a refused create whose phantom survives normalization
    // published a live selector for an edge the LANDED document does not carry.
    // Under `mountWorkspace` that click selects the phantom and the next
    // render's `reconcileHost` drops the selection again, so the control closes
    // the inspector instead of inspecting anything.
    //
    // ONE FIXTURE, BOTH ANSWERS, so `phantom` stays the only thing separating
    // them: the same edge, the same subject, the same list.
    const phantom = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0001' },
        refusals: [{ edgeId: landed, code: 'would-cycle', mutationId: 'm-refused', carrier: 'i0001', phantom: true }],
      }).markup,
    );
    assert.equal(
      /data-ig-command="select-edge"/.test(phantom),
      false,
      'a selector for an edge the document does not carry',
    );
    // AND THE DESCRIPTION SURVIVES, so this withheld the control rather than the
    // fact: a capsule that names no relationship tells the reader nothing about
    // which edit was refused.
    assert.match(phantom, /<span class="ig-relationship-name">/);
    assert.match(phantom, /<span class="ig-relationship-ref">i0002<\/span>/);
    // The landed half is unchanged on the very same fixture.
    assert.ok(
      rowFor(panel, 'blocked-by').includes(
        `data-ig-command="select-edge" data-ig-target="${landed}"`,
      ),
    );
  });
});

describe('the styles are installed once, and every token resolves', () => {
  it('writes the theme rule exactly once, however many leaves want it', () => {
    // Both composed leaves emit their own copy of the viewer stylesheet and the
    // theme rule. Taking either wholesale would install the custom properties
    // two or three times over — harmless to render and impossible to debug when
    // a host overrides one.
    const styles = renderWorkspace(backlogOf(3), {
      ...WORDS,
      audit: { document: { issues: [], edges: [] }, graph: graphFor([]) },
    }).styles;
    assert.equal(styles.match(/--ig-bg:/g)?.length, 1);
  });

  it('writes the theme onto the selector it was given', () => {
    const styles = renderWorkspace(backlogOf(3), { ...WORDS, themeSelector: '.host' }).styles;
    assert.match(styles, /\.host \{/);
  });

  it('installs every sheet its zones need, and the audit\'s only when there is one', () => {
    // A zone whose stylesheet was left out is unstyled on a host that installs
    // what this hands back — which is the whole contract of returning `styles`.
    const document = backlogOf(3);
    const bare = renderWorkspace(document, WORDS).styles;
    for (const marker of ['.ig-workspace', '.ig-ladder', '.ig-viewer']) {
      assert.ok(bare.includes(marker), marker);
    }
    // KEYED ON THE HEADER'S OWN CLASS, not on the severity attribute: the
    // left-bar rule belongs to THIS stylesheet and ships unconditionally, so a
    // test written against the attribute asserts nothing about which sheets
    // were installed and fails on a correct render.
    assert.equal(bare.includes('.ig-audit-count'), false);

    const audited = renderWorkspace(document, {
      ...WORDS,
      audit: { document: { issues: [], edges: [] }, graph: graphFor([]) },
    }).styles;
    assert.ok(audited.includes('.ig-audit-count'));
  });
});

describe('the workspace reports what it drew and hides nothing', () => {
  it('carries both composed leaves\' diagnostics', () => {
    const result = renderWorkspace(backlogOf(6), WORDS);
    assert.deepEqual([...result.diagnostics], []);
  });

  it('emits no diagnostic for a windowed-out together-with, and counts it instead', () => {
    // The viewer would otherwise report a connector it could not draw — about a
    // row nobody asked to see. Reported as a property of the WINDOW.
    const document = backlogOf(20, {
      unitOf: { i0004: 'i0003' },
      edges: [['together-with', 'i0003', 'i0004']],
    });
    const result = renderWorkspace(document, { ...WORDS, rail: { start: 10, count: 4 } });
    assert.deepEqual([...result.diagnostics], []);
    assert.equal(result.view.rail.undrawn, 1);
  });

  it('reports every occurrence, and the zones add nothing', () => {
    // BOTH HALVES, because they are what replaced a dedupe that was correct
    // when it was added and wrong two commits later.
    //
    // Half one: a single pass emits one diagnostic PER OCCURRENCE, so two
    // identical self-edges are two facts about how malformed the input is —
    // a count a host acts on, and one a `Set` silently halved.
    const twice = {
      ...backlogOf(4),
      edges: [
        { field: 'blocked-by' as const, from: 'i0001', to: 'i0001' },
        { field: 'blocked-by' as const, from: 'i0001', to: 'i0001' },
      ],
    };
    const result = renderWorkspace(twice, WORDS);
    assert.equal(
      result.diagnostics.filter((one) => one.includes('self-edge')).length,
      2,
      result.diagnostics.join(' | '),
    );

    // Half two, and it is what makes dropping the dedupe safe rather than a
    // regression: the zones receive an already-normalized document, so they
    // contribute nothing and there is no cross-zone duplication left to guard
    // against. Asserted as EQUALITY with the one pass that drops things.
    const single = {
      ...backlogOf(4),
      edges: [{ field: 'blocked-by' as const, from: 'i0001', to: 'ghost' }],
    };
    const one = renderWorkspace(single, WORDS);
    assert.equal(one.diagnostics.length, 1, one.diagnostics.join(' | '));
    assert.match(one.diagnostics[0] ?? '', /ghost/);
  });

  it('is pure: the same inputs twice give the same markup', () => {
    const document = backlogOf(30, { edges: [['blocked-by', 'i0001', 'i0002']] });
    const once = renderWorkspace(document, { ...WORDS, rail: { start: 3, count: 9 } });
    const twice = renderWorkspace(document, { ...WORDS, rail: { start: 3, count: 9 } });
    assert.equal(once.markup, twice.markup);
  });
});

describe('a hold in the inspector carries its cause, and its subject is a control', () => {
  const withHold = (hold: Omit<ViewerHold, 'family'>): ViewerDocument => {
    const base = backlogOf(3, { held: ['i0002'] });
    return {
      ...base,
      order: {
        ...base.order,
        slots: base.order.slots.map((slot) =>
          slot.lead === 'i0002' ? { ...slot, holds: [{ family: 'graph' as const, ...hold }] } : slot,
        ),
      },
      cycles: [],
    };
  };
  const select = selectionReducer({ kind: 'none' }, { kind: 'select-issue', key: 'i0002' });

  it('publishes data-code and data-subject, and a select-issue control naming the holder', () => {
    const { markup } = renderWorkspace(
      withHold({ reason: 'blocked-by i0001 is open', code: 'blocked-by-open', subject: 'i0001' }),
      { words: WORKSPACE_WORDS, selection: select },
    );
    assert.match(
      markup,
      /<li class="ig-inspector-hold" data-family="graph" data-code="blocked-by-open" data-subject="i0001">blocked-by i0001 is open<button type="button" class="ig-inspector-hold-subject" data-ig-command="select-issue" data-ig-target="i0001">i0001<\/button><\/li>/,
    );
  });

  it('omits both attributes and the control when the host stated no cause', () => {
    const { markup } = renderWorkspace(withHold({ reason: 'a blocker is open' }), {
      words: WORKSPACE_WORDS,
      selection: select,
    });
    assert.match(markup, /<li class="ig-inspector-hold" data-family="graph">a blocker is open<\/li>/);
    assert.doesNotMatch(markup, /ig-inspector-hold-subject/);
    assert.doesNotMatch(markup, /data-code=/);
  });

  it('publishes the attribute but no control for a subject the document does not carry', () => {
    const { markup } = renderWorkspace(
      withHold({
        reason: 'blocked-by 99 is unresolvable (fail-safe: blocking)',
        code: 'blocked-by-unresolvable',
        subject: '99',
      }),
      { words: WORKSPACE_WORDS, selection: select },
    );
    assert.match(
      markup,
      /<li class="ig-inspector-hold" data-family="graph" data-code="blocked-by-unresolvable" data-subject="99">blocked-by 99 is unresolvable \(fail-safe: blocking\)<\/li>/,
    );
    assert.doesNotMatch(markup, /ig-inspector-hold-subject/);
  });

  it('publishes the attribute but no control when the subject is the inspected issue itself', () => {
    // A self-block is a groomed-graph defect the reader still reports; the
    // reducer would toggle a re-selection to none, closing the inspector.
    const { markup } = renderWorkspace(
      withHold({ reason: 'blocked-by i0002 is open', code: 'blocked-by-open', subject: 'i0002' }),
      { words: WORKSPACE_WORDS, selection: select },
    );
    assert.match(
      markup,
      /<li class="ig-inspector-hold" data-family="graph" data-code="blocked-by-open" data-subject="i0002">blocked-by i0002 is open<\/li>/,
    );
    assert.doesNotMatch(markup, /ig-inspector-hold-subject/);
  });

  it('publishes the attribute but no control for a partner in the inspected together unit', () => {
    // `inspectorView` canonicalizes a member to its lead, so a control naming
    // the partner would change nothing visible, then clear the selection.
    const base = backlogOf(3, { held: ['i0002'], unitOf: { i0003: 'i0002' } });
    const unit = {
      ...base,
      order: {
        ...base.order,
        slots: base.order.slots.map((slot) =>
          slot.lead === 'i0002'
            ? {
                ...slot,
                holds: [
                  {
                    family: 'graph' as const,
                    reason: 'together member i0003 is not ready (blocked-by i0001 is open)',
                    code: 'together-member-unready',
                    subject: 'i0003',
                  },
                ],
              }
            : slot,
        ),
      },
      cycles: [],
    };
    const { markup } = renderWorkspace(unit, { words: WORKSPACE_WORDS, selection: select });
    assert.match(markup, /data-code="together-member-unready" data-subject="i0003"/);
    assert.doesNotMatch(markup, /ig-inspector-hold-subject/);
  });

  it('the control reduces to the subject being selected, through the shared reducer', () => {
    assert.deepEqual(selectionReducer(select, { kind: 'select-issue', key: 'i0001' }), {
      kind: 'issue',
      key: 'i0001',
    });
  });
});

describe('§17a\'s header names the backlog, whatever else it knows', () => {
  it('renders the zone with no host facts and no audit at all', () => {
    // THE DEFECT THIS CLOSES. The zone used to be `overlay === null ? "" :
    // zone("header", …)`, so the header WAS the audit header and a workspace
    // with no audit input had none — while §17a's header carries five facts of
    // which the audit count is one.
    const result = renderWorkspace(backlogOf(4), WORDS);
    assert.match(result.markup, /data-zone="header"/);
    assert.match(result.markup, /class="ig-workspace-header"/);
  });

  it('omits each fact the host did not state, rather than inventing one', () => {
    const result = renderWorkspace(backlogOf(4), WORDS);
    assert.equal(/ig-workspace-identity/.test(result.markup), false);
    assert.equal(/ig-workspace-firstpass/.test(result.markup), false);
    assert.equal(/class="ig-audit"/.test(result.markup), false);
  });

  it('names the backlog and offers the first pass when the host states them', () => {
    const document: ViewerDocument = {
      ...backlogOf(4),
      host: { identity: 'acme/widgets', firstPass: 'First pass' },
    };
    const result = renderWorkspace(document, WORDS);
    assert.match(result.markup, /<span class="ig-workspace-identity">acme\/widgets<\/span>/);
    // PUBLISHED AND NOT WIRED, like `refresh` beside it: whether a backlog has a
    // first pass to run is the host's answer, and running it is the host's job.
    assert.match(result.markup, /data-ig-command="first-pass"/);
  });

  it('drops an empty string as absent, so no chip is drawn with nothing in it', () => {
    const document: ViewerDocument = {
      ...backlogOf(4),
      host: { identity: '', firstPass: '' },
    };
    const result = renderWorkspace(document, WORDS);
    assert.equal(/ig-workspace-identity/.test(result.markup), false);
    assert.equal(/ig-workspace-firstpass/.test(result.markup), false);
  });
});

describe('the workspace splits the host facts between the header and the rail', () => {
  /**
   * #135's ruling, as an executable statement of it.
   *
   * THE ADOPTION PAIR AND THE FRESHNESS STAMP GO UP, the order's own tally and
   * the NOW row STAY. Both halves are asserted here, in both directions, because
   * either alone passes on a fact that is drawn twice — which is one of the two
   * failures the issue named (the other being a fact dropped on the way past,
   * which the totals at the end of this test are what catch).
   */
  const HOSTED: ViewerDocument = {
    ...backlogOf(8),
    host: {
      identity: 'acme/widgets',
      concurrencyCap: 2,
      counts: { ranked: 8, readyNow: 8, held: 0 },
      adoption: { counts: { declaring: 64, total: 312 } },
      running: [{ key: 'i0003', phase: 'Review', elapsed: '12m' }],
      freshness: { asOf: '14:32', age: '2m ago', refresh: 'refresh' },
    },
  };

  /** The zone spans, read off the markup in the order `renderWorkspace` emits them. */
  function zones(markup: string): { header: string; rail: string } {
    const headerAt = markup.indexOf('data-zone="header"');
    const railAt = markup.indexOf('data-zone="rail"');
    const canvasAt = markup.indexOf('data-zone="canvas"');
    assert.ok(headerAt !== -1 && railAt > headerAt, 'the header zone does not precede the rail');
    assert.ok(canvasAt > railAt, 'the rail zone does not precede the canvas');
    return { header: markup.slice(headerAt, railAt), rail: markup.slice(railAt, canvasAt) };
  }

  it('heads the rail once, with the order’s own count and cap, over the row being worked (#366)', () => {
    const { rail } = zones(renderWorkspace(HOSTED, WORDS).markup);
    const head = /<span class="ig-order-count">([^<]*)<\/span>/.exec(rail)?.[1];
    assert.equal(head, `8 ${WORDS.words.workOrderRanked} · 2 ${WORDS.words.workOrderAtATime}`);
    assert.equal(rail.includes('ig-header'), false, 'the viewer draws a second header under the host’s');
    assert.equal(/data-count="(?:ranked|ready|held)"/.test(rail), false, 'the rail says its counts twice');
    assert.match(rail, /<li class="ig-now-row" data-ig-group="i0003"/);
    const picked = zones(renderWorkspace(HOSTED, { ...WORDS, selection: { kind: 'issue', key: 'i0003' } }).markup).rail;
    assert.match(picked, /<li class="ig-now-row" data-ig-group="i0003" aria-current="true"/);
  });

  it('draws the adoption pair and the freshness stamp in §17a’s header, and only there', () => {
    const { header, rail } = zones(renderWorkspace(HOSTED, WORDS).markup);
    // THE FRAME'S ORDER, TOTAL FIRST. §16a words the same pair the other way
    // round; see `adoptionCountsSpec` for why the two surfaces differ.
    assert.match(header, /class="ig-workspace-counts"/);
    // COUNTS, NOT KEYS (#254): the numbers take the count class, so they are
    // set in the body sans rather than the mono an issue key keeps.
    assert.match(
      header,
      /<span class="ig-workspace-count">312<\/span> in the backlog · <span class="ig-workspace-count">64<\/span> carry relationships/,
    );
    assert.match(header, /class="ig-workspace-freshness" data-stale="false"/);
    assert.match(header, /read at <span class="ig-id">14:32<\/span> · 2m ago/);
    assert.match(header, /data-ig-command="refresh"/);

    // The other direction, which is the half that fails when a fact is stated
    // twice rather than moved.
    assert.equal(/data-count="adoption"/.test(rail), false, 'layer 1 still draws the adoption chip');
    assert.equal(/class="ig-freshness"/.test(rail), false, 'layer 1 still draws the stamp');
    assert.equal(/data-ig-command="refresh"/.test(rail), false, 'the refresh control is drawn twice');
  });

  it('carries the stale flag as an attribute, and words it nowhere', () => {
    const stale: ViewerDocument = {
      ...HOSTED,
      host: { ...HOSTED.host, freshness: { asOf: '14:32', stale: true, refresh: 'refresh' } },
    };
    const { header } = zones(renderWorkspace(stale, WORDS).markup);
    assert.match(header, /class="ig-workspace-freshness" data-stale="true"/);
    // §17a's stamp is `as of 14:32 ↻` and says no more; layer 1's appends a
    // literal ` · stale`, which is §16's wording and not this surface's.
    assert.equal(header.includes('stale<'), false, 'the header worded the state the sheet draws');
  });

  it('leaves the rail’s panel header out entirely when the order states no tally', () => {
    // `hostHeader` returns null once nothing is left for it, which is what makes
    // the move a subtraction rather than a new option. Nothing is dropped: the
    // two facts are in the header above, asserted here so the empty rail header
    // cannot be mistaken for a loss.
    const noTally: ViewerDocument = {
      ...HOSTED,
      host: {
        identity: 'acme/widgets',
        adoption: { counts: { declaring: 64, total: 312 } },
        freshness: { asOf: '14:32', refresh: 'refresh' },
      },
    };
    const { header, rail } = zones(renderWorkspace(noTally, WORDS).markup);
    assert.equal(/class="ig-header"/.test(rail), false);
    assert.match(header, /class="ig-workspace-counts"/);
    assert.match(header, /class="ig-workspace-freshness"/);
  });

  it('leaves the adoption NOTE and the condition with the rail', () => {
    // THE REASON `chrome: false` WAS NOT THE LEVER. That switch also takes
    // these two, neither of which §17a's header replaces, so the flip could
    // only have been made by dropping them.
    const noted: ViewerDocument = {
      ...HOSTED,
      host: {
        ...HOSTED.host,
        adoption: { counts: { declaring: 64, total: 312 }, note: { text: 'nothing declares yet' } },
        condition: {
          kind: 'importing',
          headline: 'reading the backlog',
          caution: 'ranks will change as the rest arrive',
          progress: '412 of ~1,200 issues',
        },
      },
    };
    const { header, rail } = zones(renderWorkspace(noted, WORDS).markup);
    assert.match(rail, /nothing declares yet/);
    assert.match(rail, /reading the backlog/);
    assert.equal(header.includes('nothing declares yet'), false, 'the note followed the counts up');
  });

  it('draws one header per workspace, and none of the viewer’s own', () => {
    const result = renderWorkspace(HOSTED, WORDS);
    assert.equal(result.markup.includes('class="ig-header"'), false);
    assert.equal((result.markup.match(/class="ig-workspace-header"/g) ?? []).length, 1);
    assert.equal((result.markup.match(/data-ig-command="refresh"/g) ?? []).length, 1);
  });
});

/**
 * The recovery card's rules that only the RENDERER can be asked about.
 *
 * Each of these was measured surviving the mount suite: a mutation that broke
 * it left all 883 tests green, so the behaviour was shipped on the strength of
 * a comment. They are pinned here rather than in `mount.test.ts` because each
 * is a property of what `renderWorkspace` draws from a given input.
 */
describe('§17b: the recovery card narrows, discloses and never doubles', () => {
  const CONFLICT: WorkspaceRecovery = {
    kind: 'conflict',
    mutationId: 'm1',
    edgeId: 'blocked-by|i0001|i0002',
    carrier: 'i0001',
    write: { op: 'create', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
    refreshError: null,
    diff: {
      // ONE SIDE ON THIS PANEL AND ONE FAR AWAY. Without the far one, dropping
      // the narrowing entirely changes nothing an assertion could see.
      upstreamOnly: [
        { id: 'blocked-by|i0001|i0003', kind: 'blocked-by', from: 'i0001', to: 'i0003' },
        { id: 'blocked-by|i0005|i0006', kind: 'blocked-by', from: 'i0005', to: 'i0006' },
      ],
      mineOnly: [],
      mineRemoved: [],
      issuesChanged: [],
      carrierReversed: [],
    },
  };

  // SIX ISSUES WITH THE PANEL'S EDGE AMONG THEM, so a narrowing assertion has
  // both a near reference and a far one to tell apart.
  const BACKLOG = backlogOf(6, {
    edges: [
      ['blocked-by', 'i0001', 'i0002'],
      ['blocked-by', 'i0005', 'i0006'],
    ],
  });

  const drawn = (options: Parameters<typeof renderWorkspace>[1]): string =>
    renderWorkspace(BACKLOG, options).markup;

  it('shows only the part of a difference this panel is entitled to', () => {
    // MEASURED: dropping `diffWithin` at the call site left every test green,
    // and a panel then drew upstream changes about issues elsewhere in the
    // backlog — which also makes `diffEmpty` meaningless, since it can only be
    // true of a NARROWED difference.
    const markup = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      diffOpen: 'm1',
      log: [CONFLICT],
    });
    // READ OFF THE INSPECTOR'S DIFF REGION, NOT THE WHOLE SURFACE. `i0005` is
    // also a rail row on this backlog, so a document-wide search finds it
    // either way and the assertion would be vacuous in the direction that
    // matters. The log draws the same difference whole, for no panel.
    const inspector = markup.slice(markup.indexOf('data-zone="inspector"'));
    const region = /<div class="ig-recovery-diff"[\s\S]*?<\/div><\/li>/.exec(inspector)?.[0];
    assert.ok(region !== undefined, 'the difference region was not drawn');
    assert.ok(region.includes('i0003'), 'the panel’s own upstream change is missing');
    assert.equal(
      region.includes('i0005'),
      false,
      'a change about an issue this panel does not speak for was drawn',
    );
  });

  it('discloses the difference as a region, not as a pressed button', () => {
    // `aria-pressed` announces a two-state button and says nothing about the
    // region that appeared; a disclosure needs `aria-expanded` and a control
    // that names what it opened.
    const shut = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      log: [CONFLICT],
    });
    assert.match(shut, /data-ig-command="view-diff"[^>]*aria-expanded="false"/);
    // The middle zone's switch is a pressed button by design, so the check reads the disclosure alone.
    assert.equal(/data-ig-command="view-diff"[^>]*aria-pressed/.test(shut), false, 'a disclosure announced as a toggle');

    const open = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      diffOpen: 'm1',
      log: [CONFLICT],
    });
    assert.match(open, /aria-expanded="true"/);
    // THE CONTROL NAMES THE REGION, and the region carries that id — an
    // `aria-controls` pointing at nothing is worse than none at all.
    const controls = /aria-controls="([^"]+)"/.exec(open)?.[1];
    assert.ok(controls !== undefined, 'the control names no region');
    assert.ok(open.includes(`id="${controls}"`), 'the region it names is not there');
  });

  it('draws a carrier-less write once in the Inspector, even on the panel filtered to its edge', () => {
    // MEASURED: two identical cards, two tab stops, and two buttons carrying
    // one write's id. `statedHere`'s EDGE arm matches on `edgeId` and ignores
    // the carrier, so a second region for carrier-less writes drew it again.
    const markup = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'edge', edgeId: 'blocked-by|i0001|i0002' },
      log: [
        {
          kind: 'failed',
          mutationId: 'm2',
          edgeId: 'blocked-by|i0001|i0002',
          carrier: null,
          write: { op: 'create', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
          reason: 'the tracker was unreachable',
        },
      ],
    });
    const inspector = markup.slice(markup.indexOf('data-zone="inspector"'));
    assert.equal((inspector.match(/class="ig-recovery"/g) ?? []).length, 1);
    assert.equal((inspector.match(/data-ig-target="m2"/g) ?? []).length, 2, 'retry and discard, once each');
  });

  it('draws a carrier-less write in the log, and on no issue panel', () => {
    // A write about issues this backlog does not hold has no panel, and the
    // log is where it keeps its Retry and Discard.
    const markup = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      log: [
        {
          kind: 'failed',
          mutationId: 'm3',
          edgeId: 'blocked-by|gone|alsogone',
          carrier: null,
          write: { op: 'create', edge: { id: 'blocked-by|gone|alsogone', kind: 'blocked-by', from: 'gone', to: 'alsogone' } },
          reason: 'the tracker was unreachable',
        },
      ],
    });
    const header = markup.slice(markup.indexOf('data-zone="header"'), markup.indexOf('data-zone="rail"'));
    assert.equal((header.match(/class="ig-recovery"/g) ?? []).length, 1, 'the log does not draw the write');
    assert.equal((markup.match(/class="ig-recovery"/g) ?? []).length, 1, 'an issue panel drew the write too');
    // AND IT KEEPS ITS CONTROLS, which is the whole reason it is drawn at all.
    assert.equal((header.match(/data-ig-target="m3"/g) ?? []).length, 2);
  });

  it('says a conflicted delete removes something, rather than that nothing differs', () => {
    const markup = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      diffOpen: 'm4',
      log: [
        {
          kind: 'conflict',
          mutationId: 'm4',
          edgeId: 'blocked-by|i0001|i0002',
          carrier: 'i0001',
          write: { op: 'create', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
          refreshError: null,
          diff: {
            upstreamOnly: [],
            mineOnly: [],
            mineRemoved: [
              { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' },
            ],
            issuesChanged: [],
            carrierReversed: [],
          },
        },
      ],
    });
    // Each placement is checked on its own: the log draws the card too, so a
    // whole-page check would pass with the Inspector's difference missing.
    const header = markup.slice(markup.indexOf('data-zone="header"'), markup.indexOf('data-zone="rail"'));
    const inspector = markup.slice(markup.indexOf('data-zone="inspector"'));
    for (const [placement, zone] of [['Inspector', inspector], ['log', header]] as const) {
      assert.ok(zone.includes(WORKSPACE_WORDS.recovery.mineRemoved), `the ${placement} card does not say the edit removes something`);
      assert.equal(
        zone.includes(WORKSPACE_WORDS.recovery.diffEmpty),
        false,
        `the ${placement} card claimed nothing differs about an edit that removes a relationship`,
      );
    }
  });

  it('draws the same card in the log and in the Inspector for a failed write on the selected issue', () => {
    const markup = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      log: [
        {
          kind: 'failed',
          mutationId: 'm5',
          edgeId: 'blocked-by|i0001|i0002',
          carrier: 'i0001',
          write: { op: 'create', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
          reason: 'the tracker was unreachable',
        },
      ],
    });
    const header = markup.slice(markup.indexOf('data-zone="header"'), markup.indexOf('data-zone="rail"'));
    const inspector = markup.slice(markup.indexOf('data-zone="inspector"'));
    const card = (zone: string): string | undefined =>
      /<li class="ig-recovery"[\s\S]*?<\/li>/.exec(zone)?.[0];
    const logged = card(header);
    assert.ok(logged !== undefined, 'the log drew no card');
    assert.equal(card(inspector), logged, 'the log card differs from the Inspector card');
  });

  it('marks the log\u2019s copy of a write the Inspector states, and only that one: one card per failed write', () => {
    // THE REDESIGN LEAD'S RULING. The Inspector draws the card beside the issue
    // the reader is working on; the log's copy is marked, and the sheet hides
    // it wherever the Inspector is drawn. Every other failed write, and every
    // write with no carrier, stays in the log unmarked.
    const failed = (mutationId: string, from: string, to: string, carrier: string | null): WorkspaceRecovery => ({
      kind: 'failed',
      mutationId,
      edgeId: `blocked-by|${from}|${to}`,
      carrier,
      write: { op: 'create', edge: { id: `blocked-by|${from}|${to}`, kind: 'blocked-by', from, to } },
      reason: 'the tracker was unreachable',
    });
    const log = [failed('m1', 'i0001', 'i0002', 'i0001'), failed('m2', 'i0003', 'i0004', 'i0003'), failed('m3', 'i0005', 'i0006', null)];
    const entry = (markup: string, mutationId: string): string =>
      new RegExp(`<li class="ig-log-recovery" data-mutation="${mutationId}"[^>]*>`).exec(markup)?.[0] ?? '';
    const inspectorCards = (markup: string): readonly string[] =>
      [...markup.slice(markup.indexOf('data-zone="inspector"')).matchAll(/data-ig-target="(m\d)"/g)].map((match) => match[1] ?? '');

    const onFirst = drawn({ words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0001' }, log });
    assert.match(entry(onFirst, 'm1'), /data-ig-inspected="true"/, 'the log did not mark the write the Inspector draws');
    assert.ok(inspectorCards(onFirst).includes('m1'), 'the Inspector did not draw the selected issue\u2019s write');
    assert.equal(entry(onFirst, 'm2').includes('data-ig-inspected'), false, 'another issue\u2019s write was marked');
    assert.equal(entry(onFirst, 'm3').includes('data-ig-inspected'), false, 'a write with no carrier was marked');
    assert.equal(inspectorCards(onFirst).includes('m2'), false);

    // SWITCHING THE SELECTION MOVES THE CARD: now the Inspector states m2, and
    // the log takes m1 back.
    const onThird = drawn({ words: WORKSPACE_WORDS, selection: { kind: 'issue', key: 'i0003' }, log });
    assert.match(entry(onThird, 'm2'), /data-ig-inspected="true"/);
    assert.equal(entry(onThird, 'm1').includes('data-ig-inspected'), false, 'the old selection\u2019s write stayed marked');
    assert.equal(entry(onThird, 'm3').includes('data-ig-inspected'), false);

    // NOTHING SELECTED: the log keeps every card.
    const none = drawn({ words: WORKSPACE_WORDS, log });
    assert.equal(/data-ig-inspected/.test(none), false, 'a write was marked with no Inspector subject');
  });

  it('names each write that did not save above its log card, and names none in the Inspector', () => {
    const words = WORKSPACE_WORDS.log;
    const markup = drawn({
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      log: [
        {
          kind: 'failed',
          mutationId: 'm6',
          edgeId: 'blocked-by|i0001|i0002',
          carrier: 'i0001',
          write: { op: 'delete', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
          reason: 'the tracker was unreachable',
        },
      ],
    });
    const header = markup.slice(markup.indexOf('data-zone="header"'), markup.indexOf('data-zone="rail"'));
    const inspector = markup.slice(markup.indexOf('data-zone="inspector"'));
    const line = /<li class="ig-log-recovery" data-mutation="m6"[^>]*><div class="ig-log-write">([\s\S]*?)<\/div><ul class="ig-recovery-list"><li class="ig-recovery"/.exec(header)?.[1];
    assert.ok(line !== undefined, 'the log drew no line naming the write above its card');
    // #304: a delete names the edge it takes out, then "not removed".
    const spans = [...line.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map((match) => match[1]);
    assert.deepEqual(spans.slice(0, 4), [issueNumber('i0001'), treatmentFor('blocked-by').label, issueNumber('i0002'), words.notRemoved]);
    assert.match(line, /<span class="ig-log-status" data-ig-state="failed">/);
    assert.equal(inspector.includes('ig-log-write'), false, 'the Inspector card gained the log naming line');
  });
});

describe('the log names each unsettled write as the relationship it leaves (#304)', () => {
  const headerOf = (markup: string): string =>
    markup.slice(markup.indexOf('data-zone="header"'), markup.indexOf('data-zone="rail"'));
  const savingEntries = (options: Parameters<typeof renderWorkspace>[1]): string[] =>
    [
      ...headerOf(renderWorkspace(backlogOf(3), options).markup).matchAll(
        /<li class="ig-log-entry" data-ig-state="pending"[^>]*>[\s\S]*?<\/li>/g,
      ),
    ].map((match) => match[0]);
  const spansOf = (entry: string): string[] => [...entry.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map((match) => match[1] ?? '');
  const words = WORKSPACE_WORDS.log;
  const blocked: Extract<WorkspaceLoggedWrite, { readonly op: 'create' }>['edge'] = {
    id: 'blocked-by|i0001|i0002',
    kind: 'blocked-by',
    from: 'i0001',
    to: 'i0002',
  };
  const lineOf = (write: WorkspaceLoggedWrite): string[] => {
    const [entry] = savingEntries({ words: WORKSPACE_WORDS, orderStatus: 'held', log: [{ kind: 'pending', mutationId: 'm', write }] });
    assert.ok(entry !== undefined, 'the log drew no saving entry');
    return spansOf(entry);
  };

  it('reads a saving create as the board does: "#2252 is blocked by #2240 saving", no operation word', () => {
    assert.deepEqual(lineOf({ op: 'create', edge: blocked }), [issueNumber('i0001'), treatmentFor('blocked-by').label, issueNumber('i0002'), words.saving]);
  });

  it('reads a saving reversal as the edge turned round', () => {
    assert.deepEqual(lineOf({ op: 'flip', edge: blocked }), [issueNumber('i0002'), treatmentFor('blocked-by').label, issueNumber('i0001'), words.saving]);
  });

  it('reads a saving retype as the edge under its new kind', () => {
    assert.deepEqual(lineOf({ op: 'retype', edge: blocked, nextKind: 'duplicate-of' }), [
      issueNumber('i0001'),
      treatmentFor('duplicate-of').label,
      issueNumber('i0002'),
      words.saving,
    ]);
  });

  it('reads a saving delete as the edge it takes out, then "removing"', () => {
    assert.deepEqual(lineOf({ op: 'delete', edge: blocked }), [issueNumber('i0001'), treatmentFor('blocked-by').label, issueNumber('i0002'), words.removing]);
  });

  it('reads a create that did not save as the relationship, then "not saved" in the failed state', () => {
    const header = headerOf(
      renderWorkspace(backlogOf(3), {
        words: WORKSPACE_WORDS,
        log: [{ kind: 'failed', mutationId: 'm7', edgeId: blocked.id, carrier: 'i0001', write: { op: 'create', edge: blocked }, reason: 'refused' }],
      }).markup,
    );
    const line = /<div class="ig-log-write">([\s\S]*?)<\/div>/.exec(header)?.[1];
    assert.ok(line !== undefined, 'the log drew no line naming the failed write');
    assert.deepEqual(spansOf(line).slice(0, 4), [issueNumber('i0001'), treatmentFor('blocked-by').label, issueNumber('i0002'), words.notSaved]);
    assert.match(line, /<span class="ig-log-status" data-ig-state="failed">/);
  });

  it('names a saving delete whose edge is gone by its raw id, as one piece of escaped text', () => {
    const rawId = 'blocked-by|<b>i0001</b>|i0009';
    const [entry] = savingEntries({
      words: WORKSPACE_WORDS,
      orderStatus: 'held',
      log: [{ kind: 'pending', mutationId: 'm-gone', write: { op: 'delete', edge: rawId } }],
    });
    assert.ok(entry !== undefined, 'the log drew no saving entry');
    assert.ok(entry.includes('blocked-by|&lt;b&gt;i0001&lt;/b&gt;|i0009'), 'the raw id is not one escaped text');
    assert.equal(/<b>/.test(entry), false, 'the raw id was decoded as markup');
    assert.equal(/class="ig-id"/.test(entry), false, 'the raw id was split into issue refs');
  });

  it('draws no entry list when no write is saving or unsaved, and keeps the change line', () => {
    const header = headerOf(renderWorkspace(backlogOf(3), { words: WORKSPACE_WORDS }).markup);
    assert.match(header, /<div class="ig-workspace-log"><div class="ig-change-summary"[^>]*><div class="ig-change-line" role="status">/);
    assert.equal(header.includes(words.label), false, 'an empty list of writes was drawn');
  });
});

/**
 * §17b's flip, on the published surface rather than only on the mount.
 *
 * THE STATEMENT IS NOT UNDER TEST HERE, and that is the finding this block was
 * written after. `relationshipDescription`'s `subject === null` arm already
 * draws the kind and both references in stored order for an edge selection, so
 * the sentence §17b asks for has shipped since the panel had rows at all. What
 * had not shipped is the control beside it: `renderPicker` drew the flip, the
 * mount composed the picker, and a host wiring `renderWorkspace`'s published
 * attributes got nothing. These cases pin the control and leave the sentence to
 * the row tests above, so the panel keeps ONE statement.
 */
describe("§17b's flip control is published markup, not mount chrome", () => {
  /**
   * A backlog whose one edge is of the kind under test.
   *
   * `together-with` NEEDS THE UNIT, and the exception is layer 1's rather than
   * this suite's: `normalizeDocument` drops a `together-with` the order does not
   * group, because no row could draw it. Without the unit the fixture hands
   * every case a document whose edge does not survive normalization, the
   * selection resolves to `none`, and the symmetric cases pass by the panel
   * being empty rather than by the control being withheld.
   */
  const edgeOf = (field: EdgeField) =>
    backlogOf(4, {
      edges: [[field, 'i0001', 'i0002']],
      ...(field === 'together-with' ? { unitOf: { i0002: 'i0001' } } : {}),
    });
  const selectionOf = (field: EdgeField) => ({
    kind: 'edge' as const,
    edgeId: edgeIdentity(field, 'i0001', 'i0002'),
  });

  /**
   * THE WHOLE VOCABULARY, so a sixth field gets a case for free. The split is
   * read off the format rather than listed here, which is the same rule the
   * picker's own suite states: a local list of directed kinds would be the
   * second implementation that goes quietly wrong when the format grows.
   */
  for (const field of EDGE_FIELDS) {
    const directed = !isSymmetricEdgeField(field);

    it(`${directed ? 'offers' : 'withholds'} the flip for ${field}`, () => {
      const panel = inspectorOf(
        renderWorkspace(edgeOf(field), { ...WORDS, selection: selectionOf(field) }).markup,
      );
      assert.equal(
        panel.includes('data-ig-command="flip"'),
        directed,
        directed
          ? 'a directed selection published no flip'
          : 'a symmetric selection published a flip there is no direction to reverse',
      );
      // THE SENTENCE IS PRESENT EITHER WAY. A symmetric kind loses the control
      // and keeps the statement — the absence is of an act, never of the fact.
      assert.match(panel, new RegExp(`>${labelFrom(treatmentFor(field), true)}<`));
    });
  }

  it('puts the flip in the selected row, beside the statement it reverses', () => {
    const panel = inspectorOf(
      renderWorkspace(edgeOf('blocked-by'), {
        ...WORDS,
        selection: selectionOf('blocked-by'),
      }).markup,
    );
    const row = rowFor(panel, 'blocked-by');
    // IN THE ROW, not beside the list. Frame 17b draws the control at the end
    // of the statement's own line; a control one element away from the sentence
    // it acts on is the ambiguity §17b exists to remove.
    assert.match(row, /data-ig-command="flip"/);
    // AND AT THE ROW'S END, which membership alone does not say. The frame puts
    // `⇅ flip` last on the statement's line, and the flip reaches that position
    // by being drawn last rather than by a margin — so the position IS the
    // draw order, and this is the assertion that sees it move.
    assert.match(row, /<button type="button" class="ig-relationship-flip" data-ig-command="flip">[^<]*<\/button><\/li>$/);
    // The statement it reverses names both its ends, so "which way round" is
    // read rather than inferred from their order.
    assert.match(row, /data-ig-role="from">i0001</);
    assert.match(row, /data-ig-role="to">i0002</);
    // ON A BUTTON. A span carries no tab stop and no native activation, so a
    // command on one is reachable by pointer and by nothing else.
    assert.match(row, /<button type="button" class="ig-relationship-flip" data-ig-command="flip">/);
    // THE STATE MARKER KEEPS ITS PLACE. It names the state the canvas is
    // drawing a halo for; dropping it for directed kinds would leave the
    // marker appearing only on symmetric selections.
    assert.match(row, /data-ig-state="selected"/);
  });

  it('still offers the flip on a selected row a refusal landed on', () => {
    // A REACHABLE COMPOSITION NOTHING ELSE COVERS: one `li` carrying the head,
    // a stated refusal, the `selected` marker AND the flip. `duplicate-edge`,
    // `unchanged-kind` and `symmetric-edge` all mark an edge that is still
    // LANDED, so a refused retype of the very edge the reader has selected puts
    // all four in one row.
    //
    // THE FLIP MUST SURVIVE IT, and stay last. The refusal is about an edit
    // that did not happen; the relationship is still there and still reversible,
    // and withdrawing the corrective act at the moment an edit was refused is
    // exactly when a reader most needs it.
    const edgeId = edgeIdentity('blocked-by', 'i0001', 'i0002');
    const panel = inspectorOf(
      renderWorkspace(edgeOf('blocked-by'), {
        ...WORDS,
        selection: selectionOf('blocked-by'),
        refusals: [{ edgeId, code: 'unchanged-kind', mutationId: 'm-refused', carrier: 'i0001', phantom: false }],
      }).markup,
    );
    const row = rowFor(panel, 'blocked-by');
    assert.match(row, /ig-relationship-reason/, 'the refusal was not stated on the row');
    assert.match(row, /data-ig-state="selected"/);
    assert.match(row, /<button type="button" class="ig-relationship-flip" data-ig-command="flip">[^<]*<\/button><\/li>$/);
  });

  it('draws no flip on a row the reader has not selected', () => {
    // THE REDUCER TAKES ITS EDGE FROM THE SELECTION, so a flip on an unselected
    // row would publish a command about a different edge — or, with an issue
    // selected, about none at all. A control that cannot complete the act it
    // advertises is not drawn.
    const panel = inspectorOf(
      renderWorkspace(edgeOf('blocked-by'), {
        ...WORDS,
        selection: { kind: 'issue', key: 'i0001' },
      }).markup,
    );
    assert.equal(/data-ig-command="flip"/.test(panel), false);
  });

  it('states the relationship once, and words every readable byte from the vocabulary', () => {
    const panel = inspectorOf(
      renderWorkspace(edgeOf('blocked-by'), {
        ...WORDS,
        selection: selectionOf('blocked-by'),
      }).markup,
    );
    // ONE STATEMENT. This is the assertion that fails if a second direction
    // sentence is ever added beside the row — the defect this issue exists to
    // remove, reintroduced by its own fix.
    assert.equal(panel.match(/class="ig-relationship-kind"/g)?.length, 1);

    const treatment = treatmentFor('blocked-by');
    const allowed = new Set([
      treatment.glyph,
      labelFrom(treatment, true),
      'i0001',
      'i0002',
      treatmentForState('selected').label,
      WORKSPACE_WORDS.flip,
    ]);
    // TEXT AND READABLE ATTRIBUTES ALIKE (#156), as the picker's total claim.
    const row = rowFor(panel, 'blocked-by');
    const readable = [...textNodes(row), ...readableAttributes(row)];
    assert.ok(readable.length > 0, 'the row rendered no readable text at all');
    assert.deepEqual(
      readable.filter((text) => !allowed.has(text)),
      [],
      'the row rendered a word neither the host nor the vocabulary supplied',
    );
    // AND THE HOST'S WORD IS ACTUALLY THERE, so the total claim above cannot
    // pass by the control being absent.
    assert.ok(readable.includes(WORKSPACE_WORDS.flip));
  });

  it('reads directedness from one source, not two', () => {
    // KTD4. The control's EXISTENCE and the row's WORDING both hang off
    // `treatmentFor(field)`; `picker/view.ts` hangs its own answer off
    // `isSymmetricEdgeField`. Nothing else in the repository pins the two to
    // agree, and a package whose stated objection is "not a wrong answer, a
    // second answer" should not have two oracles for one question unpinned.
    for (const field of EDGE_FIELDS) {
      assert.equal(
        treatmentFor(field).symmetric,
        isSymmetricEdgeField(field),
        `the vocabulary and the format disagree about whether ${field} is symmetric`,
      );
    }
  });
});

/**
 * #177's scale case: the selection detail survives an audit the size §17f draws.
 *
 * The zone puts a GLOBAL findings list above a SELECTION-SCOPED detail and
 * draws the list first, so an unbounded audit pushed the thing a reader had
 * just clicked below the fold. §17f's own case is a 312-issue backlog, which
 * makes a long audit the ordinary size rather than a corner.
 *
 * WHAT THIS CAN AND CANNOT ASSERT. `node --test` has no layout engine, so the
 * offset the defect is measured in is not observable here. What is observable
 * is the mechanism that bounds it: the panel is drawn with the same share
 * whatever the finding count, and the detail is still rendered beside it rather
 * than displaced or dropped. Those two together are what make the offset
 * count-independent, which is the property #177 asked for.
 */
describe('the inspector zone at the audit sizes §17f produces', () => {
  // NO LAYOUT HERE, AND THE ISSUE'S OWN DONE-WHEN ASKS FOR ONE. #177 wants the
  // selection detail pinned as REACHABLE at scale, which is a measured offset,
  // and `node --test` has no layout engine. What these two hold instead is the
  // structure that offset follows from: the panel is drawn first, the detail is
  // still drawn, and neither the draw order nor the share moves with the
  // finding count. The measurement itself is in the commit message.

  /** `pairs` two-cycles, which gives one finding per cycle and two marked rows. */
  function auditOf(pairs: number) {
    const refs = Array.from({ length: pairs * 2 }, (_, at) => `i${String(at + 1).padStart(4, '0')}`);
    const blockedBy: Record<string, readonly string[]> = {};
    const edges = [];
    for (let pair = 0; pair < pairs; pair += 1) {
      const [one, two] = [refs[pair * 2] as string, refs[pair * 2 + 1] as string];
      blockedBy[one] = [two];
      blockedBy[two] = [one];
      edges.push(
        { id: edgeIdentity('blocked-by', one, two), kind: 'blocked-by' as const, from: one, to: two },
        { id: edgeIdentity('blocked-by', two, one), kind: 'blocked-by' as const, from: two, to: one },
      );
    }
    return {
      document: {
        issues: refs.map((ref) => ({ ref, title: `issue ${ref}`, state: 'open' as const })),
        edges,
      },
      graph: graphFor(refs, blockedBy),
    };
  }

  it('draws the panel over the CANVAS, leaving the inspector its whole column', () => {
    // THIS TEST USED TO ASSERT THE OPPOSITE, and that assertion was the defect
    // #209 reports. The audit was concatenated into the INSPECTOR zone ahead of
    // the selection, and #177 then had to bound it at half that column to stop
    // it pushing the selection below the fold — a bound for a problem that
    // should not have existed.
    //
    // `RULINGS.md` §3: *"The panel is not a fourth zone. It is a transient
    // overlay ... floating over the canvas."* So there is nothing to share and
    // nothing to bound against a sibling: the inspector keeps its column at any
    // finding count, which is what the old test could only approximate.
    const audit = auditOf(30);
    const result = renderWorkspace(backlogOf(312), {
      ...WORDS,
      audit,
      auditOpen: true,
      rail: { start: 0, count: 12 },
    });
    assert.ok((result.view.audit?.count ?? 0) >= 30, 'the fixture produced too few findings');

    // THE WORKSPACE'S OWN CHILD (#334), which the sheet places over the
    // canvas's grid area at this width; the panel is inside it, where the
    // bound and the scrolling are declared.
    const overlay = overlayOf(result.markup);
    assert.ok(overlay.includes('ig-audit-panel'), 'the panel is not inside the overlay that carries the bound');
    assert.equal(canvasOf(result.markup).includes('ig-audit-overlay'), false, 'the overlay is still inside the canvas zone');

    const zone = inspectorOf(result.markup);
    assert.ok(zone.includes('class="ig-inspector"'), 'the zone lost the selection detail entirely');
    assert.equal(
      zone.includes('ig-audit-overlay'),
      false,
      'the audit is back in the inspector column, which is the defect #209 reports',
    );
  });

  it('names the open panel from the header count, and names nothing while it is shut (#334)', () => {
    const audit = auditOf(3);
    const open = renderWorkspace(backlogOf(312), { ...WORDS, audit, auditOpen: true, surfaceId: 'w9' }).markup;
    assert.match(open, /<button type="button" class="ig-audit-toggle" aria-expanded="true" aria-controls="ig-audit-panel-w9"/);
    assert.match(open, /<div class="ig-audit-overlay" id="ig-audit-panel-w9">/);
    const shut = renderWorkspace(backlogOf(312), { ...WORDS, audit, surfaceId: 'w9' }).markup;
    assert.match(shut, /class="ig-audit-toggle" aria-expanded="false"/);
    assert.equal(shut.includes('aria-controls="ig-audit-panel'), false, 'a shut panel is named but not drawn');
  });

  it('leaves the count closed and naming nothing when an open panel has nothing to list (review-41, PR 336)', () => {
    const quiet = renderWorkspace(backlogOf(3), { ...WORDS, audit: auditOf(0), auditOpen: true, surfaceId: 'w9' }).markup;
    assert.equal(quiet.includes('class="ig-audit-overlay"'), false, 'the fixture drew a panel, so this proves nothing');
    assert.match(quiet, /class="ig-audit-toggle" aria-expanded="false"/);
    assert.equal(quiet.includes('aria-controls="ig-audit-panel'), false, 'the count names a panel that is not drawn');
  });

  it('draws an unreadable relationship as a note in the panel, inside the overlay (#296)', () => {
    // THE EXPORT'S PANEL holds every problem, unreadable relationships
    // included, under its one title; it was a block of its own ahead of the
    // panel, under a heading of its own.
    const audit = auditOf(3);
    const result = renderWorkspace(backlogOf(312), {
      ...WORDS,
      auditOpen: true,
      audit: {
        ...audit,
        encodingRefused: [{ ref: 'i0007', diagnostic: 'bad YAML', sourceLine: 'blocked-by: [1' }],
      },
      issueUrl: (ref) => `https://example.invalid/${ref}`,
    });
    const zone = overlayOf(result.markup);
    assert.equal(/class="ig-audit-refused"/.test(result.markup), false, 'a refused block is still drawn');
    const panelAt = zone.indexOf('ig-audit-panel');
    const noteAt = zone.indexOf('data-ig-audit-kind="encoding-refused"');
    assert.ok(panelAt >= 0 && noteAt > panelAt, 'the unreadable note is not in the panel');
    // AND THE HOST'S OWN VALUES REACHED THE NOTE — the words, the drawn keys and
    // the URL resolver each arrive through a different argument.
    assert.ok(zone.includes(WORDS.words.audit.titles['encoding-refused']), 'the words did not reach the note');
    assert.ok(zone.includes('https://example.invalid/i0007'), 'the resolver did not reach the note');
    // THE NOTE'S OWN CLASS, NOT THE COMMAND: `reveal-issue` is published by the
    // loop's remedy too, so only this class proves `known` reached the note.
    assert.ok(zone.includes('ig-audit-refused-rewrite'), 'the known set did not reach the note');
  });

  it('draws no region at all when the audit found nothing to show', () => {
    // THE REGION IS A WRAPPER, so it must not become a bounded empty box in a
    // column whose space belongs to the selection — the call `renderAuditPanel`
    // makes about a list of nothing, one level up.
    const clean = renderWorkspace(backlogOf(12), {
      ...WORDS,
      audit: { document: { issues: [], edges: [] }, graph: { cycles: [], duplicateCanonical: () => null } },
    });
    assert.equal(clean.markup.includes('ig-audit-overlay'), false, clean.markup);
    // AND THE AMBIENT HEADER IS STILL DRAWN AT ZERO: it is the control, and a
    // control that appears with bad news is one the eye has to re-find.
    assert.ok(clean.markup.includes('ig-audit-count'), 'the ambient count went away with the list');
  });

  it('carries the panel\'s share in the stylesheet, not in the markup', () => {
    // THE COUNT-INDEPENDENCE ITSELF, AND THE ONE PART OF IT THAT IS OBSERVABLE
    // HERE. The bound is a stylesheet rule, so the only way a finding count
    // could widen it is an inline style on the panel — which is what this reads
    // for at both ends of the range. It is a narrow assertion and that is the
    // honest size of it: a review round caught an earlier version also
    // comparing the two stylesheets, which are the same string for every input
    // because nothing interpolates a count into them, so it was green by
    // construction rather than about this change.
    const small = renderWorkspace(backlogOf(312), { ...WORDS, audit: auditOf(1), auditOpen: true });
    const large = renderWorkspace(backlogOf(312), { ...WORDS, audit: auditOf(30), auditOpen: true });
    assert.ok((large.view.audit?.count ?? 0) > (small.view.audit?.count ?? 0), 'the two fixtures did not differ');
    for (const markup of [small.markup, large.markup]) {
      assert.match(markup, /<section class="ig-audit-panel"/);
      assert.equal(
        /<section class="ig-audit-panel"[^>]*style=/.test(markup),
        false,
        'the panel grew an inline style, so its share is no longer the stylesheet\'s alone',
      );
    }
  });
});

describe('\u00a716f \u2014 the rail passes the host\u2019s open rows to the viewer', () => {
  // THE EDITOR DERIVES NO PROVENANCE. The host supplies it on the document, as
  // `mount.ts` says of the order and the holds too \u2014 so `backlogOf` carries
  // none, and a rail built from it draws no `aria-expanded` at all. That is
  // correct (there is nothing to expand), and it is also why the seam has to be
  // driven with a document that DOES state provenance: a test over the plain
  // fixture would pass while the option went nowhere.
  const withProvenance = (): ViewerDocument => {
    const base = backlogOf(6);
    return {
      ...base,
      issues: base.issues.map((issue) => ({
        ...issue,
        provenance: { kind: 'declared-tier', priority: 2 } as const,
      })),
    };
  };

  const openRows = (markup: string): string[] =>
    [...markup.matchAll(/<li class="ig-slot" data-ig-key="([^"]+)"([^>]*)>/g)]
      .filter((row) => /aria-expanded="true"/.test(row[2] as string))
      .map((row) => row[1] as string);

  it('opens the row the host named, and only that row', () => {
    const document = withProvenance();
    const key = drawnKeys(renderWorkspace(document, WORDS).markup)[1] as string;
    assert.ok(key !== undefined, 'the premise: the rail draws rows');

    assert.deepEqual(openRows(renderWorkspace(document, WORDS).markup), []);
    assert.deepEqual(
      openRows(renderWorkspace(document, { ...WORDS, expanded: [key] }).markup),
      [key],
    );
  });

  it('a rail with no provenance publishes no expand affordance at all', () => {
    // A control for something that does not exist is worse than none: the key
    // would report success and open an empty region.
    //
    // SCOPED TO THE ROWS, and the first spelling of this was not. The workspace
    // already carries an `aria-expanded` on the isolated-list chip, so a test
    // over the whole markup answered about a button instead of about the rail
    // and failed against correct code. An attribute name is not an address.
    const markup = renderWorkspace(backlogOf(6), { ...WORDS, expanded: ['i0002'] }).markup;
    const rows = markup.match(/<li class="ig-slot"[^>]*>/g) ?? [];
    assert.ok(rows.length > 0, 'the premise: the rail drew rows to check');
    assert.deepEqual(rows.filter((row) => /aria-expanded/.test(row)), []);
  });
});

describe('the "not in the order" group follows the whole order, not the window', () => {
  // THE DEFECT: the linear projection drew its footer group INSIDE the root, and
  // the rail composes `spacer + root + spacer` — so the group sat directly under
  // the VISIBLE rows, mid-scroll, with the rest of the order still below it. The
  // window also sliced the footer's slots with the rows, so a held slot was
  // drawn only when its position happened to fall inside the window.
  //
  // THE FIXTURE MAKES BOTH FAILURES REACHABLE: a footer slot positioned INSIDE
  // the sequence (`i0010`, well past the first window), one exclusion
  // (`i0040`), one edge so the ladder has isolated issues and the rail draws its
  // own footer, and an order much larger than the window.
  const TRACKER: ViewerHold = { family: 'tracker', reason: 'Another worker already has it.' };
  const base = backlogOf(40, { edges: [['blocked-by', 'i0001', 'i0002']] });
  let rank = 0;
  const document: ViewerDocument = {
    ...base,
    order: {
      slots: base.order.slots
        .filter((slot) => slot.lead !== 'i0040')
        .map((slot) => {
          if (slot.lead === 'i0010') return { ...slot, rank: null, ready: false, holds: [TRACKER] };
          rank += 1;
          return { ...slot, rank };
        }),
      excluded: [{ key: 'i0040', canonical: 'i0001', reason: 'duplicate-of' }],
    },
  };
  const words = {
    words: { ...WORKSPACE_WORDS, rail: { isolated: 'carrying no edges', show: 'reveal', hide: 'fold away' } },
  };

  /** The rail zone alone: it runs from its own marker to the canvas zone's. */
  function railOf(markup: string): string {
    const at = markup.indexOf('data-zone="rail"');
    assert.notEqual(at, -1, 'no rail zone');
    return markup.slice(at, markup.indexOf('data-zone="canvas"', at));
  }

  /** Where each landmark of the rail zone sits, so their order can be asserted. */
  function landmarks(rail: string) {
    return {
      root: rail.indexOf('<section class="ig-viewer'),
      after: rail.indexOf('data-edge="after"'),
      footer: rail.indexOf('<section class="ig-footer"'),
      railFooter: rail.indexOf('<div class="ig-rail-footer">'),
    };
  }

  /** The group's section, whole — it holds no nested section. */
  function groupOf(rail: string): string {
    const at = rail.indexOf('<section class="ig-footer"');
    return rail.slice(at, rail.indexOf('</section>', at));
  }

  it('composes the group after the trailing spacer, at a window that is not the last', () => {
    const result = renderWorkspace(document, { ...words, rail: { start: 3, count: 5 } });
    const rail = railOf(result.markup);
    const at = landmarks(rail);

    // The window really is mid-order, or the ordering below proves nothing.
    assert.ok(result.view.rail.after > 0, 'the window reached the end of the order');
    assert.notEqual(at.after, -1, 'no trailing spacer at a non-final window');
    assert.notEqual(at.footer, -1, 'the group was not drawn at all');
    assert.notEqual(at.railFooter, -1, 'the rail footer was not drawn, so the order below proves nothing');
    assert.ok(at.root < at.after, 'the window root is not before the trailing spacer');
    assert.ok(at.after < at.footer, 'the group sits inside the window, above the rest of the order');
    assert.ok(at.footer < at.railFooter, 'the group is below the rail footer');
    assert.equal(rail.split('<section class="ig-footer"').length - 1, 1, 'the group is drawn twice');
  });

  it('draws every footer slot and every exclusion in the group, wherever they sit', () => {
    // `i0010` is at raw position 9, outside a window over 3..7: it is drawn
    // anyway, because the group holds the whole document's footer.
    for (const start of [0, 3, 20, 9_000]) {
      const result = renderWorkspace(document, { ...words, rail: { start, count: 5 } });
      const group = groupOf(railOf(result.markup));
      assert.match(group, /data-ig-key="i0010"/, `the held slot is missing at start ${String(start)}`);
      assert.match(group, /data-ig-key="i0040"/, `the exclusion is missing at start ${String(start)}`);
      assert.equal(drawnKeys(result.markup).includes('i0010'), false, 'a footer slot was drawn as a ranked row');
    }
  });

  it('composes the group after the order and before the rail footer at the final window too', () => {
    const result = renderWorkspace(document, { ...words, rail: { start: 9_000, count: 5 } });
    const rail = railOf(result.markup);
    const at = landmarks(rail);

    assert.equal(result.view.rail.after, 0);
    assert.equal(at.after, -1, 'a trailing spacer with nothing to space');
    assert.ok(at.root < at.footer, 'the group is above the order');
    assert.ok(at.footer < at.railFooter, 'the group is below the rail footer');
    // And outside the window root, in its own wrapper, not merely after its rows.
    assert.match(rail, /<div class="ig-viewer ig-linear"[^>]*data-ig-detached="footer"[^>]*><section class="ig-footer"/);
  });

  it('sizes the spacers in rows of the sequence, which the footer slot is not', () => {
    const result = renderWorkspace(document, { ...words, rail: { start: 3, count: 5 } });
    const spacers = [
      ...result.markup.matchAll(/<div class="ig-rail-spacer" data-edge="([^"]+)"[^>]*style="--ig-rail-rows:(\d+)"/g),
    ].map((match): [string | undefined, number] => [match[1], Number(match[2])]);
    // 39 slots less the one footer slot is a sequence of 38: 3 before, 5 drawn, 30 after.
    assert.deepEqual(spacers, [
      ['before', 3],
      ['after', 30],
    ]);
  });

  it('marks a footer row with its audit severity wherever the group is drawn', () => {
    // The rows were marked when they lived in the root; detaching them must not
    // strip the bar off the one row it describes. `i0010` is outside the window.
    const refs = ['i0010', 'i0011'];
    const audit: AuditInput = {
      document: {
        issues: refs.map((ref) => ({ ref, title: `issue ${ref}`, state: 'open' })),
        edges: [
          { id: edgeIdentity('blocked-by', 'i0010', 'i0011'), kind: 'blocked-by', from: 'i0010', to: 'i0011' },
          { id: edgeIdentity('blocked-by', 'i0011', 'i0010'), kind: 'blocked-by', from: 'i0011', to: 'i0010' },
        ],
      },
      graph: graphFor(refs, { i0010: ['i0011'], i0011: ['i0010'] }),
    };
    const result = renderWorkspace(document, { ...words, audit, rail: { start: 20, count: 5 } });
    const group = groupOf(railOf(result.markup));
    assert.match(group, new RegExp(`${KEY_ATTRIBUTE}="i0010"[^>]*${AUDIT_SEVERITY_ATTRIBUTE}="`));
  });
});

/** The layout under 640's tabs, and the Related groups list they show. */
describe('the narrow tabs and the Related groups list', () => {
  it('R11: the Related groups list escapes a hostile key and title instead of drawing them as markup', () => {
    // The issue: "Every node goes through `renderMarkup`, so no issue title is concatenated into markup."
    // The key holds a closing tag, so a list built by joining strings would open a new element in the page.
    const hostileKey = 'TASK-1"<&</li><li id=injected>';
    const document = blockedHub([hostileKey, 'TASK-2'], () => '<img src=x onerror=alert(1)>');
    const { markup } = renderWorkspace(document, {
      words: WORKSPACE_WORDS,
      selection: { kind: 'issue', key: 'HUB' },
      narrowView: 'canvas',
      canvas: 'neighbourhood',
    });
    const canvas = canvasOf(markup);
    assert.ok(canvas.includes('&lt;/li&gt;&lt;li id=injected&gt;'), 'the hostile relationship was not drawn');
    assert.equal(markup.includes('<li id=injected>'), false, 'an issue key opened an element');
    assert.equal(/<img\b/i.test(markup), false, 'an issue title opened an element');
  });

  it('R2: a surfaceId holding markup is escaped in every zone id the tabs name', () => {
    // The issue: "`renderWorkspace` always draws a `role="tablist"` whose tabs carry `aria-selected` and `aria-controls` naming rendered zone ids, and stamps `data-tab` on the root."
    // The zone ids are built from the host's `surfaceId`, so the zone frame now writes a
    // caller value into an attribute; a value that closes the quote must stay text.
    const surfaceId = '"><b>';
    const { markup } = renderWorkspace(backlogOf(4), { words: WORKSPACE_WORDS, surfaceId });
    assert.equal(markup.includes('<b>'), false, 'the surfaceId opened an element');
    assert.ok(markup.includes('id="ig-zone-rail-&quot;&gt;&lt;b&gt;"'), 'the rail zone id is missing or unescaped');
    assert.ok(markup.includes('id="ig-zone-canvas-&quot;&gt;&lt;b&gt;"'), 'the canvas zone id is missing or unescaped');
    const tabs = [...markup.matchAll(/<button\b[^>]*role="tab"[^>]*>/g)].map((match) => match[0]);
    assert.equal(tabs.length, 3, 'the tablist does not draw Order, Related groups and Sub-issues');
    for (const tab of tabs) {
      const controls = /aria-controls="([^"]+)"/.exec(tab);
      assert.ok(controls !== null, `a tab names no zone: ${tab}`);
      for (const id of (controls[1] ?? '').split(' ')) {
        assert.ok(markup.includes(`id="${id}"`), `aria-controls names ${id}, which no element carries`);
      }
    }
  });

  it('R2 KTD2 KTD3 renderWorkspace: the one selected tab is the one the mode derives, and each tab controls the one zone it shows', () => {
    const attr = (tag: string, name: string): string | undefined => tag.split(` ${name}="`)[1]?.split('"')[0];
    const tabsOf = (markup: string): string[] =>
      markup
        .split('<')
        // The middle zone's switch sends the same command, so the tabs are told apart by their class.
        .filter((tag) => tag.startsWith('button') && tag.includes('class="ig-narrow-tab"'))
        .map((tag) => tag.slice(0, tag.indexOf('>')));
    const zoneFor: Readonly<Record<string, string>> = { order: 'rail', related: 'canvas', 'sub-issues': 'canvas' };
    const tabbed = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] });
    // A render naming no view or mode is the order tab. Order with the tree mode is the state a
    // reader leaves after Sub-issues then Order, and a stored tab could disagree with it.
    const cases = [
      [{}, 'order'],
      [{ narrowView: 'order', canvas: 'neighbourhood' }, 'order'],
      [{ narrowView: 'order', canvas: 'tree' }, 'order'],
      [{ narrowView: 'canvas', canvas: 'neighbourhood' }, 'related'],
      [{ narrowView: 'canvas', canvas: 'tree' }, 'sub-issues'],
    ] as const;
    for (const surfaceId of [undefined, 'left']) {
      for (const [state, tab] of cases) {
        const label = `${String(surfaceId)} ${JSON.stringify(state)}`;
        const { markup } = renderWorkspace(tabbed, {
          words: WORKSPACE_WORDS,
          selection: { kind: 'issue', key: 'i0001' },
          ...state,
          ...(surfaceId === undefined ? {} : { surfaceId }),
        });
        // The issue: "`renderWorkspace` always draws a `role="tablist"` whose tabs carry `aria-selected` and `aria-controls` naming rendered zone ids, and stamps `data-tab` on the root."
        assert.ok(markup.includes('role="tablist"'), `no tablist for ${label}`);
        assert.equal(attr(markup.slice(0, markup.indexOf('>')), 'data-tab'), tab, label);
        const tabs = tabsOf(markup);
        assert.deepEqual(tabs.map((each) => attr(each, 'data-ig-value')).sort(), ['order', 'related', 'sub-issues'], label);
        assert.ok(tabs.every((each) => attr(each, 'role') === 'tab'), label);
        assert.deepEqual(
          tabs.filter((each) => attr(each, 'aria-selected') === 'true').map((each) => attr(each, 'data-ig-value')),
          [tab],
          label,
        );
        for (const each of tabs) {
          const value = attr(each, 'data-ig-value') ?? '';
          const ids = (attr(each, 'aria-controls') ?? '').split(' ').filter((id) => id !== '');
          assert.ok(ids.length > 0, `${label}: ${value} controls nothing`);
          for (const id of ids) {
            const parts = markup.split(` id="${id}"`);
            assert.equal(parts.length, 2, `${label}: ${value} names ${id}, which is not exactly one element`);
            const before = parts[0] ?? '';
            const after = parts[1] ?? '';
            const opening = before.slice(before.lastIndexOf('<')) + after.slice(0, after.indexOf('>'));
            assert.ok(
              opening.includes(`data-zone="${zoneFor[value] ?? ''}"`),
              `${label}: ${value} names ${id}, which is not the ${zoneFor[value] ?? '?'} zone`,
            );
          }
        }
      }
    }
  });

  it("#303 R9 with nothing selected the Related groups tab is the groups the canvas drew, and an unrelated issue is worded as the Inspector words it", () => {
    const related = { words: WORKSPACE_WORDS, narrowView: 'canvas', canvas: 'neighbourhood' } as const;
    const document = backlogOf(6, { edges: [['blocked-by', 'i0001', 'i0002'], ['serialize-with', 'i0003', 'i0004']] });
    // RULES, Graphs, Dense neighbourhoods: "With nothing selected, Related groups shows the groups, never every issue at once."
    const groups = canvasOf(renderWorkspace(document, related).markup);
    assert.equal(groups.includes('class="ig-related"'), false, 'a list was drawn over the groups');
    assert.match(groups, /<section class="ig-ladder" data-tier="groups">/);
    assert.equal(groups.match(/class="ig-capsule-cell"/g)?.length, 2, 'the tab does not show each group');
    assert.equal(groups.includes('data-projection="graph"'), false, 'every issue was drawn at once');

    // With no group to show, the sentence stands in for them, worded by the
    // case (#315, Design 82b78fd): nothing related at all...
    const unrelated = canvasOf(renderWorkspace(backlogOf(3), related).markup);
    assert.ok(unrelated.includes(WORKSPACE_WORDS.narrow.nothingRelated), 'a document with nothing related is not worded so');
    assert.equal(unrelated.includes(WORKSPACE_WORDS.narrow.noSelection), false, 'nothing related is worded as a picked group');
    // ...or a picked group the canvas draws, where the next step is to select.
    const picked = canvasOf(
      renderWorkspace(document, { ...related, scale: { focus: 'i0001', query: '', isolatedOpen: false } }).markup,
    );
    assert.ok(picked.includes(WORKSPACE_WORDS.narrow.noSelection), 'a picked group is not worded as one');
    assert.equal(picked.includes(WORKSPACE_WORDS.narrow.nothingRelated), false, 'a picked group is worded as nothing related');

    const lone = canvasOf(
      renderWorkspace(document, { ...related, selection: { kind: 'issue', key: 'i0005' } }).markup,
    );
    assert.ok(lone.includes(WORKSPACE_WORDS.noRelationships), 'an unrelated issue is not worded as the Inspector words it');
    assert.equal(lone.includes(WORKSPACE_WORDS.narrow.noSelection), false, 'a selected issue is worded as nothing selected');
  });

  it('R9 R10 #303 the Related groups list draws each neighbour as the order draws it, under its kind’s head read from the selection’s end', () => {
    const backlog = backlogOf(6, {
      edges: [
        ['blocked-by', 'i0001', 'i0002'],
        ['duplicate-of', 'i0004', 'i0001'],
        ['serialize-with', 'i0001', 'i0003'],
        ['blocked-by', 'i0005', 'i0006'],
      ],
      held: ['i0002'],
    });
    const listed = (key: string): readonly (readonly [string, readonly string[]])[] => {
      const canvas = canvasOf(
        renderWorkspace(backlog, { ...WORDS, selection: { kind: 'issue', key }, narrowView: 'canvas', canvas: 'neighbourhood' }).markup,
      );
      const list = canvas.slice(canvas.indexOf('<div class="ig-related">'));
      return list
        .split('<div class="ig-relationship-group"')
        .slice(1)
        .map((group) => [
          /<span class="ig-related-kind">[\s\S]*?<span>([^<]+)<\/span><\/span>/.exec(group)?.[1] ?? '',
          [...group.matchAll(/<li class="ig-(?:slot|footer-row)" data-ig-key="([^"]+)"/g)].map((match) => match[1] ?? ''),
        ] as const);
    };
    // The heads are the kind's words from the selection's end: what the selection does, or has done to it.
    const head = (field: EdgeField, outgoing: boolean): string => {
      const phrase = labelFrom(treatmentFor(field), outgoing) ?? '';
      return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}`;
    };
    // RULES, Graphs, Dense neighbourhoods: "order rows (rank, readiness, title, number and tag) under the
    // same heads with their icons, at every count" — three relationships, three heads.
    assert.deepEqual(listed('i0001'), [
      [head('blocked-by', true), ['i0002']],
      [head('serialize-with', true), ['i0003']],
      [head('duplicate-of', false), ['i0004']],
    ]);
    assert.deepEqual(listed('i0005'), [[head('blocked-by', true), ['i0006']]]);
    assert.deepEqual(listed('i0006'), [[head('blocked-by', false), ['i0005']]]);

    // Each row is the rail's: the same rank cell, station, title and held line, and no relationship named on it.
    const { markup } = renderWorkspace(backlog, { ...WORDS, selection: { kind: 'issue', key: 'i0001' }, narrowView: 'canvas', canvas: 'neighbourhood' });
    const canvas = canvasOf(markup);
    // The list alone, up to the graph's own root that follows it in the zone.
    const fromList = canvas.slice(canvas.indexOf('<div class="ig-related">'));
    const list = fromList.slice(0, fromList.indexOf('<section class="ig-viewer'));
    const rowOf = (zone: string, key: string): string => {
      const at = zone.indexOf(`data-ig-key="${key}"`);
      return zone.slice(zone.lastIndexOf('<li', at), zone.indexOf('</li>', at));
    };
    const rail = markup.slice(markup.indexOf('data-zone="rail"'), markup.indexOf('data-zone="canvas"'));
    // Up to the number, after which the rail's row names its one relationship and this one names none.
    const strip = (row: string): string => row.slice(0, row.indexOf('</span>', row.indexOf('class="ig-id"'))).replace(/ data-recede="true"| tabindex="-?\d"| aria-current="\w+"/g, '');
    assert.equal(strip(rowOf(list, 'i0003')), strip(rowOf(rail, 'i0003')), 'the list spelled its own order row');
    assert.match(rowOf(list, 'i0002'), /<span class="ig-rank" data-held="true">—<\/span>/);
    assert.match(rowOf(list, 'i0002'), /a blocker is open/);
    assert.equal(/data-edge="/.test(list.replace(/<svg[\s\S]*?<\/svg>/g, '')), false, 'a row named the relationship its head names');
    // One tab stop in the list, on its first row.
    assert.equal(list.match(/tabindex="0"/g)?.length, 1);
    assert.match(rowOf(list, 'i0002'), /tabindex="0"/);
  });

  it('#303 the rendered list groups each kind with its count, five rows, then "Show N more", as the Inspector does', () => {
    // 13 relationships on i0001: 7 blocked-by it declares and 6 serialize-with.
    const hub = backlogOf(14, { edges: relatedHubEdges(13) });
    const options = {
      ...WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      narrowView: 'canvas',
      canvas: 'neighbourhood',
    } as const;
    const listIn = (markup: string): string => {
      const canvas = canvasOf(markup);
      const at = canvas.indexOf('<div class="ig-related">');
      assert.notEqual(at, -1, 'no Related groups list');
      return canvas.slice(at);
    };
    const groupsIn = (list: string) =>
      list
        .split('<div class="ig-relationship-group"')
        .slice(1)
        .map((group) => ({
          key: /data-ig-group-key="([^"]+)"/.exec(group)?.[1],
          count: /<span class="ig-relationship-count">(\d+)<\/span>/.exec(group)?.[1],
          rows: (group.match(/<li class="ig-slot"/g) ?? []).length,
          more: /<button[^>]*data-ig-command="show-group" data-ig-value="([^"]+)">([^<]*)<\/button>/.exec(group)?.slice(1),
        }));
    // RULES, Graphs, Dense neighbourhoods: "five each before the rest fold under 'Show 4 more'. Under 640 the list does the same."
    assert.deepEqual(groupsIn(listIn(renderWorkspace(hub, options).markup)), [
      { key: 'blocked-by:outgoing', count: '7', rows: 5, more: ['blocked-by:outgoing', 'Show 2 more'] },
      { key: 'serialize-with:none', count: '6', rows: 5, more: ['serialize-with:none', 'Show 1 more'] },
    ]);
    const opened = groupsIn(listIn(renderWorkspace(hub, { ...options, shownGroups: ['blocked-by:outgoing'] }).markup));
    assert.deepEqual(opened.map(({ key, rows, more }) => [key, rows, more === undefined]), [
      ['blocked-by:outgoing', 7, true],
      ['serialize-with:none', 5, false],
    ]);
  });

  it('#303 the narrow list opens with the selected issue and its total, the board’s "Around #2290 17"', () => {
    // The Inspector's "Relationships N" is not drawn under 640, so the list carries the total.
    const hub = backlogOf(14, { edges: relatedHubEdges(13) });
    const canvas = canvasOf(
      renderWorkspace(hub, { ...WORDS, selection: { kind: 'issue', key: 'i0001' }, narrowView: 'canvas', canvas: 'neighbourhood' })
        .markup,
    );
    const list = canvas.slice(canvas.indexOf('<div class="ig-related">'));
    assert.match(
      list,
      /^<div class="ig-related"><div class="ig-relationship-group-head"><span>centred on <span class="ig-id">[^<]*i0001<\/span><\/span><span class="ig-relationship-count">13<\/span><\/div>/,
    );
  });

  it('#303 past 60 issues around the selection the list stands in for the graph: no refusal, its one line, "Selected: #3104 · 74 related"', () => {
    // The board's #3104: 58 block it, it blocks 12, 4 serialize with it — 74 related, past 60.
    const keys = keysOf(75);
    const at = (index: number): string => keys[index] ?? assert.fail(`no key ${String(index)}`);
    const range = (from: number, count: number): number[] => Array.from({ length: count }, (_, offset) => from + offset);
    const larger = backlogOf(75, {
      edges: [
        ...range(1, 58).map((index) => ['blocked-by', at(0), at(index)] as const),
        ...range(59, 12).map((index) => ['blocked-by', at(index), at(0)] as const),
        ...range(71, 4).map((index) => ['serialize-with', at(index), at(0)] as const),
      ],
    });
    const { markup } = renderWorkspace(larger, { ...WORDS, selection: { kind: 'issue', key: at(0) } });
    const canvas = canvasOf(markup);
    // "There is no refusal state and no empty canvas."
    assert.equal(canvas.includes('data-projection="graph"'), false, 'the graph was drawn past its budget');
    assert.equal(canvas.includes('class="ig-refusal"'), false, 'the canvas refused');
    assert.match(canvas, /<section class="ig-ladder" data-tier="listed">/);
    // "The legend switches go."
    assert.equal(canvas.includes('data-switch="true"'), false, 'the legend switch was drawn over the list');
    assert.match(canvas, /<div class="ig-legend"><span class="ig-legend-keys"/, 'the readiness marks did not stay');
    // The one line, in the host's words, over the list.
    // The issue as the board writes it; a key that is not all digits is drawn as written.
    const line = WORKSPACE_WORDS.listedByRelationship(74, 'i0001');
    assert.ok(canvas.includes(`<p class="ig-related-over">${line}</p><div class="ig-related" data-over="true">`), 'no line over the list');
    // "The head reads 'Selected: #3104 · 74 related'."
    const caption = /<p class="ig-canvas-caption">([\s\S]*?)<\/p>/.exec(canvas)?.[1] ?? assert.fail('no caption');
    assert.equal(
      caption.replace(/<[^>]+>/g, ''),
      `${WORKSPACE_WORDS.canvas?.selected ?? ''}: i0001 · 74 ${WORKSPACE_WORDS.canvas?.related ?? ''}`,
    );
    // The board's groups: five each, then "Show 53 more", "Show 7 more".
    const groups = canvas
      .split('<div class="ig-relationship-group"')
      .slice(1)
      .map((group) => [
        /data-ig-group-key="([^"]+)"/.exec(group)?.[1],
        /<span class="ig-relationship-count">(\d+)<\/span>/.exec(group)?.[1],
        (group.match(/<li class="ig-slot"/g) ?? []).length,
        /data-ig-command="show-group"[^>]*>([^<]*)<\/button>/.exec(group)?.[1] ?? null,
      ]);
    assert.deepEqual(groups, [
      ['blocked-by:outgoing', '58', 5, 'Show 53 more'],
      ['blocked-by:incoming', '12', 5, 'Show 7 more'],
      ['serialize-with:none', '4', 4, null],
    ]);
    assert.match(canvas, /<div class="ig-relationship-group-head"><span>centred on <span class="ig-id">i0001<\/span><\/span><span class="ig-relationship-count">74<\/span><\/div>/);
    // "The limit stays in code, not in the words."
    // The words around the list are the host's alone: no sentence of the package's states the limit.
    assert.equal(/limit|too many to draw/i.test(canvas), false, 'the package wrote its own refusal over the list');
  });

  it('#303 q349 under 640 a selected relationship leaves the list around the issue it was picked from, its row selected under its kind', () => {
    // 13 relationships on i0001: 7 blocked-by it declares and 6 serialize-with.
    const hub = backlogOf(14, { edges: relatedHubEdges(13) });
    // The sixth blocked-by i0001 declares, past the fold of five: "#2290 is blocked by #2283".
    const picked = 'i0012';
    const canvas = canvasOf(
      renderWorkspace(hub, {
        ...WORDS,
        selection: { kind: 'edge', edgeId: `blocked-by|i0001|${picked}` },
        narrowView: 'canvas',
        canvas: 'neighbourhood',
      }).markup,
    );
    const list = canvas.slice(canvas.indexOf('<div class="ig-related">'));
    // "The list stays as it was ... 'Around #2290 · 17', every group with its count." Never "Around #from 1".
    assert.match(
      list,
      /^<div class="ig-related"><div class="ig-relationship-group-head"><span>centred on <span class="ig-id">i0001<\/span><\/span><span class="ig-relationship-count">13<\/span><\/div>/,
    );
    const groups = list
      .split('<div class="ig-relationship-group"')
      .slice(1)
      .map((group) => [
        /data-ig-group-key="([^"]+)"/.exec(group)?.[1],
        /<span class="ig-relationship-count">(\d+)<\/span>/.exec(group)?.[1],
        [...group.matchAll(/<li class="ig-slot" data-ig-key="([^"]+)"[^>]*aria-current="true"/g)].map((match) => match[1]),
      ]);
    // "The relationship's row is the selected row (fill-strong), under the head that names its kind." Its
    // group draws whole, so the row past the fold is drawn.
    assert.deepEqual(groups, [
      ['blocked-by:outgoing', '7', [picked]],
      ['serialize-with:none', '6', []],
    ]);
    assert.equal(list.split('<div class="ig-relationship-group"')[1]?.match(/<li class="ig-slot"/g)?.length, 7);
  });

  it('#303 q350 several issues selected past 60: one block per issue in rank order, the set’s head and line counting each issue around it once', () => {
    const keys = keysOf(75);
    const at = (index: number): string => keys[index] ?? assert.fail(`no key ${String(index)}`);
    const range = (from: number, count: number): number[] => Array.from({ length: count }, (_, offset) => from + offset);
    const larger = backlogOf(75, {
      edges: [
        // i0001 is blocked by 58; i0002 by one of those and three more; i0003 only by i0001, inside the set.
        ...range(4, 58).map((index) => ['blocked-by', at(0), at(index)] as const),
        ...[4, 62, 63, 64].map((index) => ['blocked-by', at(1), at(index)] as const),
        ['blocked-by', at(2), at(0)],
      ],
    });
    // Added out of rank order.
    const selection = { kind: 'issues', keys: [at(2), at(1), at(0)] } as const;
    const canvas = canvasOf(renderWorkspace(larger, { ...WORDS, selection }).markup);
    assert.match(canvas, /<section class="ig-ladder" data-tier="listed">/);
    // "Line: '78 issues relate to the 3 selected, ...'": 58 + 3, the shared blocker once, no selected issue.
    const line = WORKSPACE_WORDS.listedAroundSelected(61, 3);
    assert.ok(canvas.includes(`<p class="ig-related-over">${line}</p><div class="ig-related" data-over="true">`), 'no line over the list');
    // "Head: 'Selected: 3 issues · 78 related'."
    const caption = /<p class="ig-canvas-caption">([\s\S]*?)<\/p>/.exec(canvas)?.[1] ?? assert.fail('no caption');
    assert.equal(
      caption.replace(/<[^>]+>/g, ''),
      `${WORKSPACE_WORDS.canvas?.selected ?? ''}: ${WORKSPACE_WORDS.canvas?.selectedIssues(3) ?? ''} · 61 ${WORKSPACE_WORDS.canvas?.related ?? ''}`,
    );
    // "One block per selected issue, in rank order, each under 'Around #3401' with its own count ...
    // An issue with nothing around it outside the set gets no block."
    const heads = [...canvas.matchAll(/<div class="ig-relationship-group-head"><span>centred on <span class="ig-id">([^<]+)<\/span><\/span><span class="ig-relationship-count">(\d+)<\/span><\/div>/g)].map(
      (match) => [match[1], match[2]],
    );
    assert.deepEqual(heads, [
      [at(0), '58'],
      [at(1), '4'],
    ]);
    // Each block folds at five, and opens alone: its "Show N more" names its own block's group.
    const more = [...canvas.matchAll(/data-ig-command="show-group" data-ig-value="([^"]+)">([^<]*)<\/button>/g)].map((match) => [match[1], match[2]]);
    assert.deepEqual(more, [[`${at(0)} blocked-by:outgoing`, 'Show 53 more']]);
  });

  it('#303 within the budget the line is never drawn, and under 640 the list is the list as always', () => {
    const hub = backlogOf(14, { edges: relatedHubEdges(13) });
    const wide = canvasOf(renderWorkspace(hub, { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup);
    assert.equal(wide.includes('ig-related'), false, 'the list was drawn beside a graph that fits');
    const narrow = canvasOf(
      renderWorkspace(hub, { ...WORDS, selection: { kind: 'issue', key: 'i0001' }, narrowView: 'canvas', canvas: 'neighbourhood' }).markup,
    );
    assert.equal(narrow.includes('ig-related-over'), false, 'the line was drawn over the list as always');
    assert.equal(narrow.includes('data-over'), false);
  });

  it('R17 the narrow tabs are named by the host narrow words, in the order Order, Related groups, Sub-issues', () => {
    const narrow = {
      ...WORKSPACE_WORDS.narrow,
      order: 'the queue',
      related: 'what touches it',
      subIssues: 'its children',
      closeSheet: 'fold the sheet away',
      noSelection: 'choose something first',
    };
    const { markup } = renderWorkspace(backlogOf(4), { words: { ...WORKSPACE_WORDS, narrow } });
    const tabs = [...markup.matchAll(/<button\b([^>]*\brole="tab"[^>]*)>([\s\S]*?)<\/button>/g)].map(
      ([, attributes = '', inner = '']) => [
        /data-ig-value="([^"]+)"/.exec(attributes)?.[1],
        inner.replace(/<[^>]+>/g, '').trim(),
      ],
    );
    // "New required `WorkspaceWords.narrow` words (`order`, `related`, `subIssues`, `closeSheet`, `noSelection`), because the package invents no English."
    assert.deepEqual(tabs, [
      ['order', 'the queue'],
      ['related', 'what touches it'],
      ['sub-issues', 'its children'],
    ]);
    for (const invented of ['>Order<', '>Related groups<', '>Sub-issues<']) {
      assert.equal(markup.includes(invented), false, `the package wrote its own ${invented}`);
    }
    // @ts-expect-error -- a host that supplies no narrow words does not compile
    const unworded: WorkspaceWords = { ...WORKSPACE_WORDS, narrow: undefined };
    assert.ok(unworded !== null);
  });

});

describe('the rail recedes as the whole document says', () => {
  const recedeInput = backlogOf(20, { edges: [['blocked-by', 'i0015', 'i0016'], ['blocked-by', 'i0001', 'i0002']] });
  const wholeDocument = normalizeDocument(recedeInput).document;
  type RailRange = { readonly start: number; readonly count: number };
  type RailSelection = NonNullable<Parameters<typeof renderWorkspace>[1]['selection']>;
  const bareMarkup = (rail: RailRange): string => renderWorkspace(recedeInput, { words: WORKSPACE_WORDS, rail }).markup;
  const selectedMarkup = (rail: RailRange, selection: RailSelection): string =>
    renderWorkspace(recedeInput, { words: WORKSPACE_WORDS, rail, selection }).markup;
  /** The rail zone alone: it runs from its own marker to the canvas zone's. */
  const railZoneOf = (markup: string): string => {
    const start = markup.indexOf('data-zone="rail"');
    const end = markup.indexOf('data-zone="canvas"');
    assert.ok(start !== -1 && end > start, 'the rail zone was not found before the canvas');
    return markup.slice(start, end);
  };
  /** The recede stamp of each drawn rail row by its key, footer group included. */
  const railRowStamps = (markup: string): Map<string, string | null> => {
    const stamps = new Map<string, string | null>();
    for (const [tag] of railZoneOf(markup).matchAll(/<li class="(?:ig-slot|ig-footer-row)[^"]*"[^>]*>/g)) {
      const key = /data-ig-key="([^"]*)"/.exec(tag)?.[1];
      if (key !== undefined && !stamps.has(key)) stamps.set(key, /data-recede="([^"]*)"/.exec(tag)?.[1] ?? null);
    }
    assert.ok(stamps.size > 0, 'the rail drew no row');
    return stamps;
  };
  const outsideWindow: RailRange = { start: 0, count: 5 };
  const outsideRelationship = edgeIdentity('blocked-by', 'i0015', 'i0016');
  const outsideCases = [
    {
      name: 'the issue i0015',
      selection: { kind: 'issue', key: 'i0015' } as const,
      receding: recedingOf(wholeDocument, { key: 'i0015', edge: null }),
    },
    {
      name: 'the relationship blocked-by i0015 to i0016',
      selection: { kind: 'edge', edgeId: outsideRelationship } as const,
      receding: recedingOf(wholeDocument, { key: null, edge: outsideRelationship }),
    },
  ];

  it('renderWorkspace stamps no rail row for a selection the whole document does not resolve', () => {
    const bare = railZoneOf(bareMarkup(outsideWindow));
    assert.ok(bare.includes('class="ig-slot"'), 'the rail drew no row, so this proves nothing');
    assert.equal(bare.includes('data-recede'), false, 'the rail carries a recede stamp with nothing selected');
    // Without this the loop below passes on a rail that never recedes.
    assert.match(
      railZoneOf(selectedMarkup(outsideWindow, { kind: 'issue', key: 'i0015' })),
      /data-recede="true"/,
      'selecting i0015 outside the rail window receded no drawn row',
    );

    // The issue: "The editor rail's rows recede as the whole document says, including when the selected issue is outside the rail window"
    // None of these names an issue or a relationship of the whole document, so
    // the whole document recedes nothing and no drawn row is stamped.
    const unresolved: readonly RailSelection[] = [
      { kind: 'issue', key: 'i9999' },
      { kind: 'issue', key: '"><script>alert(1)</script>' },
      // blocked-by is directed, so the swapped identity names no relationship.
      { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0016', 'i0015') },
      { kind: 'edge', edgeId: 'blocked-by|nope|nope2' },
      { kind: 'edge', edgeId: `${outsideRelationship}"` },
    ];
    for (const selection of unresolved) {
      const drawn = railZoneOf(selectedMarkup(outsideWindow, selection));
      assert.ok(drawn.includes('class="ig-slot"'), `${JSON.stringify(selection)}: the rail drew no row`);
      assert.equal(drawn.includes('data-recede'), false, `${JSON.stringify(selection)} stamped a rail row`);
      assert.equal(drawn.includes('<script>'), false, `${JSON.stringify(selection)} was written into the rail unescaped`);
    }
  });

  it('keeps a selected in-window issue and its neighbour, recedes the other rail rows, and stamps nothing with nothing selected', () => {
    // The issue: "With nothing selected, list markup is byte-identical to before"
    const bare = railRowStamps(bareMarkup(outsideWindow));
    assert.deepEqual([...bare.values()].filter((stamp) => stamp !== null), [], 'a rail row receded with nothing selected');

    const markup = selectedMarkup(outsideWindow, { kind: 'issue', key: 'i0002' });
    assert.equal(railZoneOf(markup).includes('data-recede="false"'), false, 'a rail row carries a "false" stamp');
    const stamps = railRowStamps(markup);
    const receding = recedingOf(wholeDocument, { key: 'i0002', edge: null });
    // The issue: "The editor rail's rows recede as the whole document says, including when the selected issue is outside the rail window"
    for (const [key, stamp] of stamps) {
      assert.equal(stamp, receding.keys.has(key) ? 'true' : null, `the rail row of ${key} disagrees with the whole document`);
    }
    // i0002 is selected and i0001 is blocked by it; nothing ties i0003 to either.
    assert.equal(stamps.get('i0002'), null, 'the selected rail row receded');
    assert.equal(stamps.get('i0001'), null, 'the rail row of the neighbour i0001 receded');
    assert.equal(stamps.get('i0003'), 'true', 'the rail row of i0003, which touches nothing selected, was kept');
  });

  it('recedes as the whole document says wherever the rail window sits, and recedes nothing with nothing selected', () => {
    // The issue: "The editor rail's rows recede as the whole document says, including when the selected issue is outside the rail window"
    // Windows before the selected issue i0015, holding it, across it and from it.
    const windows: readonly RailRange[] = [outsideWindow, { start: 10, count: 10 }, { start: 12, count: 5 }, { start: 15, count: 5 }];
    const unselected = bareMarkup(outsideWindow);
    const seen = new Map<string, string | null>();
    for (const { name, selection, receding } of outsideCases) {
      for (const rail of windows) {
        const markup = selectedMarkup(rail, selection);
        const stamps = railRowStamps(markup);
        const where = `${name}, rail from ${String(rail.start)}`;
        for (const [key, stamp] of stamps) {
          assert.equal(stamp, receding.keys.has(key) ? 'true' : null, `${where}: row ${key}`);
          if (selection.kind === 'issue') seen.set(key, stamp);
        }
        const values = [...stamps.values()];
        assert.ok(values.includes('true'), `${where}: no stamped row, so this proves nothing`);
        if (rail === outsideWindow) {
          // The selection adds no row to the window: the rail draws exactly the rows it draws with nothing selected.
          assert.deepEqual(drawnKeys(markup), drawnKeys(unselected), `${where}: the selection changed which rows the rail draws`);
          assert.equal(
            stamps.has('i0015') || stamps.has('i0016'),
            false,
            `${where}: the window drew i0015 or i0016, so it does not leave the selection out`,
          );
        } else {
          assert.ok(values.includes(null), `${where}: no unstamped row, so this proves nothing`);
        }
      }
    }
    assert.equal(seen.get('i0015'), null, 'no window drew the selected issue unstamped');
    assert.equal(seen.get('i0016'), null, 'no window drew the neighbour i0016 unstamped');
    assert.equal(seen.get('i0013'), 'true', 'the row of i0013, which i0015 does not touch, was kept');
    assert.equal(seen.get('i0001'), 'true', 'the row of i0001, which i0015 does not touch, was kept');

    for (const rail of windows) {
      const stamps = railRowStamps(bareMarkup(rail));
      assert.deepEqual(
        [...stamps.values()].filter((stamp) => stamp !== null),
        [],
        `a rail from ${String(rail.start)} carries a recede stamp with nothing selected`,
      );
    }
  });
});

it('Compare open on a conflict drawn in the log and the Inspector gives each control its own region', () => {
  // ONE WRITE, TWO CARDS. The selected issue carries the conflict, so the log
  // and the Inspector both draw its card, and with Compare open both draw a
  // difference region. If the two regions shared an id, each `aria-controls`
  // would name two elements and the log's control could open the Inspector's.
  const conflict: WorkspaceLogEntry = {
    kind: 'conflict',
    mutationId: 'm-twice',
    edgeId: 'blocked-by|i0001|i0002',
    carrier: 'i0001',
    write: { op: 'create', edge: { id: 'blocked-by|i0001|i0002', kind: 'blocked-by', from: 'i0001', to: 'i0002' } },
    refreshError: null,
    diff: {
      upstreamOnly: [{ id: 'blocked-by|i0001|i0003', kind: 'blocked-by', from: 'i0001', to: 'i0003' }],
      mineOnly: [],
      mineRemoved: [],
      issuesChanged: [],
      carrierReversed: [],
    },
  };
  const { markup } = renderWorkspace(backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] }), {
    words: WORKSPACE_WORDS,
    selection: { kind: 'issue', key: 'i0001' },
    diffOpen: 'm-twice',
    log: [conflict],
  });

  const headerAt = markup.indexOf('data-zone="header"');
  const railAt = markup.indexOf('data-zone="rail"');
  const inspectorAt = markup.indexOf('data-zone="inspector"');
  assert.ok(headerAt !== -1 && railAt > headerAt && inspectorAt > railAt, 'the zones are not in order');
  const header = markup.slice(headerAt, railAt);
  const inspector = markup.slice(inspectorAt);

  const controlled = (zone: string): string[] =>
    [...zone.matchAll(/<[^>]*data-ig-command="view-diff"[^>]*>/g)].map(
      ([tag]) => /aria-controls="([^"]+)"/.exec(tag)?.[1] ?? '',
    );
  const fromLog = controlled(header);
  const fromInspector = controlled(inspector);
  assert.equal(fromLog.length, 1, 'the log card has no open Compare control');
  assert.equal(fromInspector.length, 1, 'the Inspector card has no open Compare control');
  const [logRegion = '', inspectorRegion = ''] = [fromLog[0], fromInspector[0]];
  assert.notEqual(logRegion, '', 'the log control names no region');
  assert.notEqual(inspectorRegion, '', 'the Inspector control names no region');
  assert.notEqual(logRegion, inspectorRegion, 'both controls name the same region');

  // EACH CONTROL NAMES EXACTLY ONE ELEMENT, and it is the one in its own placement.
  for (const region of [logRegion, inspectorRegion]) {
    assert.equal(markup.split(`id="${region}"`).length - 1, 1, `${region} is not exactly one element`);
  }
  assert.ok(header.includes(`id="${logRegion}"`), 'the log control opens a region outside the log');
  assert.ok(inspector.includes(`id="${inspectorRegion}"`), 'the Inspector control opens a region outside the Inspector');

  // AND NO OTHER ELEMENT ON THE SURFACE SHARES AN ID WHILE THE DIFFERENCE IS OPEN.
  const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'two elements share an id');
});

describe('the middle zone switch between Related groups and Sub-issues', () => {
  const switchIn = (markup: string): string => {
    const canvas = markup.slice(markup.indexOf('data-zone="canvas"'));
    return (
      /<div class="ig-canvas-toolbar"><div class="ig-canvas-switch" role="group" aria-label="view picker">([\s\S]*?)<\/div>/.exec(canvas)?.[1] ??
      assert.fail('the canvas zone draws no switch at the head of its toolbar')
    );
  };
  const optionsOf = (markup: string): { readonly attributes: string; readonly word: string }[] =>
    [...switchIn(markup).matchAll(/<button ([^>]*)>([^<]*)<\/button>/g)].map((match) => ({
      attributes: match[1] ?? '',
      word: match[2] ?? '',
    }));
  const attribute = (attributes: string, name: string): string | undefined =>
    new RegExp(`${name}="([^"]*)"`).exec(attributes)?.[1];

  it('R1 draws both options in the narrow words, each sending the narrow tab command, pressed by the canvas mode', () => {
    const cases = [
      ['neighbourhood', ['true', 'false']],
      ['tree', ['false', 'true']],
    ] as const;
    for (const [canvas, pressed] of cases) {
      const options = optionsOf(renderWorkspace(backlogOf(4), { words: WORKSPACE_WORDS, canvas }).markup);
      assert.deepEqual(options.map((option) => option.word), [WORKSPACE_WORDS.narrow.related, WORKSPACE_WORDS.narrow.subIssues]);
      assert.deepEqual(options.map((option) => attribute(option.attributes, 'data-ig-command')), ['narrow-tab', 'narrow-tab']);
      assert.deepEqual(options.map((option) => attribute(option.attributes, 'data-ig-value')), ['related', 'sub-issues']);
      assert.deepEqual(options.map((option) => attribute(option.attributes, 'aria-pressed')), [...pressed], canvas);
    }
  });

  it('R2 presses the option for the canvas mode whatever the narrow view, because the order is beside it at 640 and wider', () => {
    const options = optionsOf(
      renderWorkspace(backlogOf(4), { words: WORKSPACE_WORDS, narrowView: 'order', canvas: 'tree' }).markup,
    );
    assert.deepEqual(options.map((option) => attribute(option.attributes, 'aria-pressed')), ['false', 'true']);
  });

  it('R4 is a group of pressed buttons that names no panel, so it leaves no ARIA reference to resolve', () => {
    const drawn = switchIn(renderWorkspace(backlogOf(4), { words: WORKSPACE_WORDS }).markup);
    assert.equal(drawn.includes('aria-controls'), false, 'the switch names a panel it does not show');
    assert.equal(drawn.includes('role="tab"'), false, 'the switch draws tabs, which need a panel to name');
  });

  it('R4 names the switch and the narrow tablist with the one host word for the choice between views', () => {
    const { markup } = renderWorkspace(backlogOf(4), { words: WORKSPACE_WORDS });
    const label = `aria-label="${WORKSPACE_WORDS.narrow.view}"`;
    assert.ok(markup.includes(`<div class="ig-canvas-switch" role="group" ${label}>`), 'the switch is an unnamed group');
    assert.ok(markup.includes(`<div class="ig-narrow-tabs" role="tablist" ${label}>`), 'the narrow tablist is unnamed');
  });
});

describe('the Inspector draws each kind\u2019s group with its count and five rows before "Show N more" (#303)', () => {
  // RULES, Graphs, Dense neighbourhoods. i0001 is blocked by nine issues.
  const blockers = keysOf(12).slice(1, 10);
  const document = backlogOf(12, { edges: blockers.map((to) => ['blocked-by', 'i0001', to] as const) });
  const panelWith = (shownGroups: readonly string[]): string =>
    inspectorOf(renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0001' }, shownGroups }).markup);
  const rows = (panel: string): number => (panel.match(/<li class="ig-relationship" /g) ?? []).length;

  it('heads the group in the kind\u2019s words with its count, and draws five of its nine rows', () => {
    const panel = panelWith([]);
    assert.match(
      panel,
      /<div class="ig-relationship-group" data-ig-group-key="blocked-by:outgoing"><div class="ig-relationship-group-head"><span>Is blocked by<\/span><span class="ig-relationship-count">9<\/span><\/div>/,
    );
    assert.equal(rows(panel), 5, 'the group did not fold past its first five');
    assert.match(
      panel,
      /<button type="button" class="ig-relationship-more" data-ig-command="show-group" data-ig-value="blocked-by:outgoing">Show 4 more<\/button>/,
    );
  });

  it('heads the relationships with their total over the groups, as the board does', () => {
    assert.match(
      panelWith([]),
      /<h3 class="ig-inspector-heading">relationships<span class="ig-relationship-count"> 9<\/span><\/h3>/,
    );
  });

  it('draws all nine once the reader opened the group, and offers no "Show more"', () => {
    const panel = panelWith(['blocked-by:outgoing']);
    assert.equal(rows(panel), 9);
    assert.equal(panel.includes('ig-relationship-more'), false, 'an opened group still offers to show more');
  });
});

describe('the Inspector lists flat up to 8 and by kind past 8, in the legend’s words (#303)', () => {
  /** i0001 with 8 relationships of every listed kind and direction, and a sub-issue. */
  const EIGHT: readonly (readonly [EdgeField, string, string])[] = [
    ['blocked-by', 'i0001', 'i0002'],
    ['blocked-by', 'i0001', 'i0003'],
    ['blocked-by', 'i0004', 'i0001'],
    ['blocked-by', 'i0010', 'i0001'],
    ['serialize-with', 'i0005', 'i0001'],
    ['duplicate-of', 'i0006', 'i0001'],
    ['duplicate-of', 'i0001', 'i0007'],
    ['decomposed-from', 'i0001', 'i0008'],
    // i0009 is a sub-issue of i0001: the Sub-issues tree's, never a relationship.
    ['decomposed-from', 'i0009', 'i0001'],
  ];
  const panelFor = (edges: readonly (readonly [EdgeField, string, string])[]): string =>
    inspectorOf(renderWorkspace(backlogOf(12, { edges }), { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup);
  const rowsOf = (panel: string): string[] =>
    [...panel.matchAll(/<li class="ig-relationship" data-edge="([^"]+)"(?: data-direction="([^"]+)")?/g)].map(
      ([, field = '', direction = 'none']) => `${field}:${direction}`,
    );
  const headsOf = (panel: string): string[] =>
    [...panel.matchAll(/<div class="ig-relationship-group-head"><span>([^<]+)<\/span><span class="ig-relationship-count">(\d+)<\/span>/g)].map(
      ([, words = '', count = '']) => `${words} ${count}`,
    );

  it('draws 8 as one list with no heads and no fold, in the legend’s order of kinds, then outgoing before incoming', () => {
    const panel = panelFor(EIGHT);
    assert.equal(panel.includes('ig-relationship-group'), false, 'a group head under 9 relationships');
    assert.equal(panel.includes('data-ig-command="show-group"'), false);
    assert.equal(panel.match(/<ul class="ig-relationship-list">/g)?.length, 1);
    assert.deepEqual(rowsOf(panel), [
      'blocked-by:outgoing',
      'blocked-by:outgoing',
      'blocked-by:incoming',
      'blocked-by:incoming',
      'serialize-with:none',
      'duplicate-of:outgoing',
      'duplicate-of:incoming',
      'decomposed-from:outgoing',
    ]);
    // "The h3 total ('Relationships N') stays in both."
    assert.match(panel, /<h3 class="ig-inspector-heading">relationships<span class="ig-relationship-count"> 8<\/span><\/h3>/);
  });

  it('groups 9 by kind, each head the row’s phrase in sentence case with its count, never "Duplicated by" nor "Decomposed into"', () => {
    const panel = panelFor([...EIGHT, ['blocked-by', 'i0011', 'i0001']]);
    assert.deepEqual(headsOf(panel), [
      'Is blocked by 2',
      'Blocks 3',
      'Serializes with 1',
      'Is a duplicate of 1',
      'Is a duplicate of this 1',
      'Was decomposed from 1',
    ]);
    assert.equal(headsOf(panel).some((head) => /^(Duplicated by|Decomposed into) /.test(head)), false);
    assert.equal(panel.includes('i0009'), false, 'a sub-issue was listed as a relationship');
    assert.match(panel, /<h3 class="ig-inspector-heading">relationships<span class="ig-relationship-count"> 9<\/span><\/h3>/);
  });

  it('shows a selected relationship alone, with no head', () => {
    const document = backlogOf(12, { edges: [...EIGHT, ['blocked-by', 'i0011', 'i0001']] });
    const panel = inspectorOf(
      renderWorkspace(document, {
        ...WORDS,
        selection: { kind: 'edge', edgeId: edgeIdentity('blocked-by', 'i0011', 'i0001') },
      }).markup,
    );
    assert.equal(panel.includes('ig-relationship-group'), false);
    assert.deepEqual(rowsOf(panel), ['blocked-by:none']);
  });
});

describe('an issue a query placed (#303)', () => {
  const placed = (priority: number | undefined): ViewerDocument => {
    const base = backlogOf(3, { edges: [['blocked-by', 'i0001', 'i0002']] });
    return {
      ...base,
      issues: base.issues.map((issue) =>
        issue.key === 'i0001'
          ? { ...issue, priority, provenance: { kind: 'matched-query' as const, index: 1, label: 'label:P0' } }
          : issue,
      ),
    };
  };

  it('names the query in the Inspector’s position line, in the board’s words', () => {
    const panel = inspectorOf(renderWorkspace(placed(undefined), { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup);
    assert.match(panel, /Matched ordering query 1, <span class="ig-copy-key">label:P0<\/span>/);
  });

  it('draws its node with its number alone when it declares no priority, and never the query text', () => {
    const canvas = canvasOf(renderWorkspace(placed(undefined), { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup);
    const graph = canvas.slice(canvas.indexOf('<section class="ig-viewer'), canvas.indexOf('<section class="ig-ladder'));
    assert.match(graph, /data-ig-key="i0001"/, 'the node was not drawn, so this proves nothing');
    assert.equal(graph.includes('label:P0'), false, 'the query text was drawn on a node');
    const prioritized = canvasOf(renderWorkspace(placed(0), { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup);
    assert.match(prioritized, /<span class="ig-badge" data-priority="tier">P0<\/span>/);
  });
});

describe('the log offers "Show #n" for a write the graph is not drawing (#308, Design a78fb15)', () => {
  // i0001 is blocked by i0002; i0003 serializes with i0004, outside i0001's neighbourhood.
  const document = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002'], ['serialize-with', 'i0003', 'i0004']] });
  const entry = (edgeId: string, carrier: string): WorkspaceLogEntry => ({
    kind: 'pending',
    mutationId: `m-${carrier}`,
    carrier,
    edgeId,
    write: { op: 'create', edge: makeEdge('serialize-with', carrier, 'i0004') },
  });
  const header = (selection: WorkspaceSelection, log: readonly WorkspaceLogEntry[]): string =>
    renderWorkspace(document, { ...WORDS, selection, log }).markup;

  it('selects the carrying issue from a row whose line the graph does not draw', () => {
    const away = header({ kind: 'issue', key: 'i0001' }, [entry('serialize-with|i0003|i0004', 'i0003')]);
    assert.match(away, /<button type="button" class="ig-log-show" data-ig-command="reveal-issue" data-ig-target="i0003">show i0003<\/button>/);
  });

  it('offers Show on every row past 60, where the list stands in for the graph and draws no line (review-41, PR 327)', () => {
    // i0001 with 61 neighbours: the listed tier.
    const big = backlogOf(62, { edges: relatedHubEdges(61) });
    const [first] = big.edges;
    assert.ok(first !== undefined);
    const markup = renderWorkspace(big, {
      ...WORDS,
      selection: { kind: 'issue', key: 'i0001' },
      log: [
        {
          kind: 'pending',
          mutationId: 'm-near',
          carrier: 'i0001',
          edgeId: edgeIdentity(first.field, first.from, first.to),
          write: { op: 'delete', edge: edgeIdentity(first.field, first.from, first.to) },
        },
      ],
    }).markup;
    assert.match(markup, /class="ig-log-show"[^>]*data-ig-target="i0001"/);
  });

  it('offers nothing on a row the graph already draws', () => {
    const drawn = header({ kind: 'issue', key: 'i0001' }, [entry('blocked-by|i0001|i0002', 'i0001')]);
    assert.doesNotMatch(drawn, /ig-log-show/);
  });

  it('offers Show with nothing selected, where the graph draws the groups and no line', () => {
    const groups = header({ kind: 'none' }, [entry('serialize-with|i0003|i0004', 'i0003')]);
    assert.match(groups, /class="ig-log-show"[^>]*data-ig-target="i0003"/);
  });
});



describe('the workspace rail is always at rail density (#343)', () => {
  it('asks the rail for dense rows whatever the width, and leaves the canvas to its own box', () => {
    // The rail is virtualized on one pitch, a dense row and its hairline, so a
    // wide row would name the wrong rank on scroll. Under 640 the order is the
    // view and wider than the 430 crossover, so the container alone would have
    // drawn wide rows; the rail asks for dense ones outright.
    const markup = renderWorkspace(backlogOf(6, { edges: [['blocked-by', 'i0001', 'i0002']] }), { ...WORDS, selection: { kind: 'issue', key: 'i0001' } }).markup;
    const rail = markup.slice(markup.indexOf('data-zone="rail"'), markup.indexOf('data-zone="canvas"'));
    assert.match(rail, /<section class="ig-viewer ig-linear"[^>]*data-density="dense"/);
    const canvas = markup.slice(markup.indexOf('data-zone="canvas"'), markup.indexOf('data-zone="inspector"'));
    assert.equal(canvas.includes('data-density'), false, 'the canvas viewer was handed the rail density');
  });
});

describe('the folded order\u2019s strip and panel head (#313, Design 7b8fcbc)', () => {
  const document = backlogOf(3);
  const markupOf = (orderPanel: boolean): string =>
    renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0001' }, orderPanel }).markup;

  it('draws the strip\u2019s one button, named and titled by the host, pressed while the panel is open', () => {
    const shut = markupOf(false);
    assert.match(shut, /<div class="ig-order-strip"><div class="ig-order-strip-head"><button type="button" class="ig-order-toggle" data-ig-command="order-open" aria-label="show the order" title="show the order" aria-expanded="false"/);
    assert.match(markupOf(true), /class="ig-order-toggle"[^>]*aria-expanded="true"/);
    assert.match(shut, / data-order-panel="shut"/);
    assert.match(markupOf(true), / data-order-panel="open"/);
  });

  it('heads the panel with its title, the order\u2019s count and a close button', () => {
    assert.match(
      markupOf(true),
      /<div class="ig-order-head"><h2 class="ig-order-title">the order<\/h2><span class="ig-order-count">3 placed in line<\/span><button type="button" class="ig-order-close" data-ig-command="order-close" aria-label="close the order" title="close the order">/,
    );
  });

  it('counts the issues the order ranks and the host\u2019s run cap, and leaves the cap out with none (#330)', () => {
    const count = (runCap: number | null): string | undefined =>
      /<span class="ig-order-count">([^<]*)<\/span>/.exec(
        renderWorkspace(document, { ...WORDS, selection: { kind: 'issue', key: 'i0001' }, runCap }).markup,
      )?.[1];
    assert.equal(count(2), '3 placed in line \u00b7 2 run together');
    assert.equal(count(null), '3 placed in line');
  });

  it('draws the head with nothing selected, at the wide layout\u2019s two columns (#330)', () => {
    assert.match(renderWorkspace(document, WORDS).markup, /<div class="ig-order-head"><h2 class="ig-order-title">the order<\/h2>/);
  });

  it('makes the open panel a dialog named by its title, and leaves the shut order a plain zone (review-219, PR 328)', () => {
    assert.match(markupOf(true), /<section class="ig-zone" data-zone="rail" id="[^"]+" role="dialog" aria-label="the order">/);
    assert.match(markupOf(false), /<section class="ig-zone" data-zone="rail" id="[^"]+">/);
  });
});

describe('every readable byte of the workspace comes from the host (#156)', () => {
  // THE ANTI-COINCIDENCE HALF of the picker's contract. "Every readable byte is
  // a host word" passes vacuously on a render that echoes the fixture's words
  // by coincidence; this holds each document fixed, swaps the WHOLE vocabulary,
  // and asserts no word of the first one is left, in text or in a readable
  // attribute. A survivor is the package's own word.
  const edge = edgeIdentity('blocked-by', 'i0001', 'i0002');
  const document_ = backlogOf(4, { edges: [['blocked-by', 'i0001', 'i0002']] });
  const states: readonly (readonly [string, WorkspaceSelection | undefined])[] = [
    ['nothing selected', undefined],
    ['an issue selected', { kind: 'issue', key: 'i0001' }],
    ['a relationship selected', { kind: 'edge', edgeId: edge }],
  ];
  const english = new Set(vocabularyStrings(WORKSPACE_WORDS));
  const other = vocabularyStrings(OTHER_WORKSPACE_WORDS);

  for (const [name, selection] of states) {
    it(`leaves none of the first vocabulary's words with ${name}`, () => {
      const { markup } = renderWorkspace(document_, {
        words: OTHER_WORKSPACE_WORDS,
        ...(selection === undefined ? {} : { selection }),
      });
      const readable = [...textNodes(markup), ...readableAttributes(markup)];
      assert.deepEqual(
        readable.filter((text) => english.has(text)),
        [],
        'a word survived the vocabulary swap, so the package wrote it',
      );
      // AND THE SECOND VOCABULARY IS ACTUALLY DRAWN, so the claim above cannot
      // pass by the render drawing no host word at all.
      assert.ok(
        readable.some((text) => other.includes(text)),
        'the render drew none of the second vocabulary',
      );
    });
  }
});

// #34419: the rail hands the host's words for an empty order to the viewer, and keeps the viewer's own
// sentence when the host gives none.
describe('the empty work order', () => {
  const empty: ViewerDocument = { issues: [], edges: [], order: { slots: [], excluded: [] }, cycles: [] };

  it('says the host’s words when the host gives them', () => {
    const result = renderWorkspace(empty, {
      words: {
        ...WORKSPACE_WORDS,
        emptyOrder: { title: 'No issues to work on right now', detail: ['Add ', { code: 'ready-for-work' }, ' to an issue.'] },
      },
    });
    assert.match(result.markup, /<p class="ig-empty-order-title">No issues to work on right now<\/p>/);
    assert.match(result.markup, /Add <code class="ig-code">ready-for-work<\/code> to an issue\./);
    assert.doesNotMatch(result.markup, /Nothing is in the order right now/);
  });

  it('keeps the viewer’s own sentence when the host gives none', () => {
    const result = renderWorkspace(empty, WORDS);
    assert.match(result.markup, /Nothing is in the order right now\./);
    assert.doesNotMatch(result.markup, /ig-empty-order/);
  });
});
