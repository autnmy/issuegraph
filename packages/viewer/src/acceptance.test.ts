import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { edgeIdentity } from '@issuegraph/core';

import { normalizeDocument } from './document.ts';
import * as surface from './index.ts';
import {
  EDGE_TOKENS,
  SURFACE_TOKENS,
  TEXT_TOKENS,
  contrastRatio,
} from './testing/contrast.ts';
import { fixtureDocument, hostedFixtureDocument } from './testing/fixtures.ts';

const { COLOR_TOKENS, defaultTheme, extendTheme, renderViewer } = surface;

/**
 * The issue's own "done when", executable.
 *
 * Everything below is asserted through the PUBLIC surface only — no internal
 * import — because the acceptance criterion is about what a consumer gets, and
 * a test reaching past the exports would pass on a package nobody can use.
 */

/** The second theme the README documents. Kept here so the two cannot drift. */
export const paperTheme = extendTheme(defaultTheme, {
  colors: {
    '--ig-bg': '#FBFAF7',
    '--ig-surface': '#FFFFFF',
    '--ig-surface-2': '#F2F0EA',
    '--ig-line': '#D9D4C7',
    '--ig-hairline': '#D9D4C7',
    '--ig-text': '#1B1A17',
    '--ig-text-body': '#3B3A35',
    '--ig-text-muted': '#5E5B52',
    '--ig-accent': '#0A5B8A',
    '--ig-link': '#0A5B8A',
    '--ig-link-hover': '#084A70',
    '--ig-focus': '#0A5B8A',
    '--ig-station-ready': '#0A5B8A',
    '--ig-station-pending': '#5E5B52',
    '--ig-station-held': '#8A857A',
    '--ig-edge-blocked-by': '#A32020',
    '--ig-edge-serialize-with': '#7A5A00',
    '--ig-edge-together-with': '#0A5B8A',
    '--ig-edge-duplicate-of': '#6B2E9E',
    '--ig-edge-decomposed-from': '#A31257',
    // DARK, because a state hue is drawn at reduced opacity and contrast is a
    // property of what LANDS on the surface. The dark theme's light pinks
    // composite to about 1.3:1 on white; these clear the 3:1 non-text bar at
    // the most aggressive ghost a consumer draws them at.
    '--ig-state-invalid': '#5A0000',
    '--ig-state-failed': '#3D0F00',
    '--ig-state-conflict': '#5C4300',
    // The light ground a failed tag's word sits on.
    '--ig-state-failed-fill': '#F6E3DC',
    // The light ground an attention note's title sits on.
    '--ig-state-conflict-fill': '#F7EDD3',
    // The paper accent, for work in flight.
    '--ig-state-progress': '#0A5B8A',
    // The export's light fill-strong: its dark ink at 8% over the ground.
    '--ig-fill-strong': 'rgb(25 28 34 / 0.08)',
    // The two state hues again, for the dot that marks each state.
    '--ig-state-failed-mark': '#3D0F00',
    '--ig-state-conflict-mark': '#5C4300',
  },
});

describe('done when: the viewer renders all three projections from a fixture', () => {
  for (const projection of ['linear', 'graph', 'tree'] as const) {
    it(`renders the ${projection} projection`, () => {
      const result = renderViewer(fixtureDocument, { projection });

      assert.match(result.markup, new RegExp(`data-projection="${projection}"`));
      assert.deepEqual([...result.diagnostics], []);
      // Legible, not merely non-empty: the fixture's work is named, and where
      // lines are drawn, the key to them is on the page.
      assert.match(result.markup, /Backfill the ledger/);
      assert.equal(result.markup.includes('class="ig-legend"'), projection === 'graph');
    });
  }

  it('answers the order question from the spine alone — the seam test', () => {
    // "Strip layers 2 and 3 and the viewer still renders a correct, legible
    // order." Nothing is attached here: no editor, no chrome, no data source.
    const { markup } = renderViewer(fixtureDocument, { projection: 'linear' });

    assert.match(markup, /class="ig-rank"[^>]*>1</);
    assert.match(markup, /class="ig-rank"[^>]*>2</);
    assert.match(markup, /class="ig-rank"[^>]*>—</);
    assert.match(markup, /blocked by 102, which is open/);
  });
});

describe('done when: a second theme renders correctly through custom properties only', () => {
  it('changes every colour without moving a byte of markup', () => {
    for (const projection of ['linear', 'graph', 'tree'] as const) {
      const dark = renderViewer(fixtureDocument, { projection });
      const paper = renderViewer(fixtureDocument, { projection, theme: paperTheme });

      assert.equal(paper.markup, dark.markup, `${projection} markup depends on the theme`);
      for (const token of COLOR_TOKENS) {
        assert.ok(
          paper.styles.includes(`${token}: ${paperTheme.colors[token]};`),
          `${token} did not reach the second theme's stylesheet`,
        );
      }
    }
  });

  it('renders the second theme legibly, not merely differently', () => {
    // "Correctly" has to mean more than "the bytes changed". The documented
    // second theme is held to the same accessibility bar as the default, or the
    // theming capability is proved with a palette nobody could read.
    for (const token of TEXT_TOKENS) {
      for (const surfaceToken of SURFACE_TOKENS) {
        const ratio = contrastRatio(paperTheme.colors[token], paperTheme.colors[surfaceToken]);
        assert.ok(ratio >= 4.5, `${token} on ${surfaceToken} measures ${ratio.toFixed(2)}:1`);
      }
    }
    for (const token of EDGE_TOKENS) {
      for (const surfaceToken of SURFACE_TOKENS) {
        const ratio = contrastRatio(paperTheme.colors[token], paperTheme.colors[surfaceToken]);
        assert.ok(ratio >= 3, `${token} on ${surfaceToken} measures ${ratio.toFixed(2)}:1`);
      }
    }
  });

  it('supplies the second theme as nothing but custom properties', () => {
    const paper = renderViewer(fixtureDocument, { theme: paperTheme });
    const dark = renderViewer(fixtureDocument);
    const themeBlock = paper.styles.slice(paper.styles.lastIndexOf(':root {'));

    assert.equal(
      paper.styles.replace(themeBlock, ''),
      dark.styles.replace(dark.styles.slice(dark.styles.lastIndexOf(':root {')), ''),
      'the structural stylesheet changed with the theme',
    );
    for (const line of themeBlock.split('\n').slice(1, -2)) {
      assert.match(line.trim(), /^--ig-/);
    }
  });
});

describe('done when: nothing can reach a network or a mutation', () => {
  it('exports no function that could', () => {
    // The surface is the claim's other half: `purity.test.ts` measures the
    // sources, and this pins that no export invites a caller to do it for us.
    const forbidden = ['fetch', 'save', 'write', 'mutate', 'update', 'delete', 'post', 'auth'];
    for (const name of Object.keys(surface)) {
      for (const word of forbidden) {
        assert.equal(
          name.toLowerCase().includes(word),
          false,
          `${name} reads as a mutation or a fetch`,
        );
      }
    }
  });

  it('renders with the browser globals removed', () => {
    const removed = ['document', 'window', 'fetch'];
    const saved = new Map(
      removed.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const),
    );
    for (const name of removed) {
      Object.defineProperty(globalThis, name, { value: undefined, configurable: true, writable: true });
    }
    try {
      for (const projection of ['linear', 'graph', 'tree'] as const) {
        assert.ok(renderViewer(fixtureDocument, { projection }).markup.length > 0);
      }
    } finally {
      for (const [name, descriptor] of saved) {
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, descriptor);
      }
    }
  });
});

describe('the public surface', () => {
  it('exports exactly what the package documents', () => {
    // A published package can add an export later and can never take one back,
    // so the surface is pinned rather than left to grow by accident.
    //
    // `clustersOf`, `element` and `renderMarkup` were added for
    // `@issuegraph/editor`, which composes this package through its public
    // surface and never reaches past it. Each replaced a second implementation
    // out there — a components/cycle/depth pass whose input space would drift
    // from this one, and a hand-rolled escaper over untrusted document text.
    assert.deepEqual(Object.keys(surface).sort(), [
      'CLUSTER_ONLY_BUDGET',
      'COLOR_TOKENS',
      // The attribute a host reads to hear a control the viewer publishes and
      // does not wire — refresh, the projection toggle, expand and collapse.
      'COMMAND_ATTRIBUTE',
      // The relationship count past which a selection is dense, so the
      // editor's legend switch and its Inspector groups turn at one number (#303).
      'DENSE_RELATIONSHIPS',
      // The class every drawn mark carries and the attribute it publishes its
      // PLACEMENT on. Both joined for `@issuegraph/editor`, which decides which
      // marks an edge owes and cannot place one: a mark needs a position, and
      // this is the layer that computed the layout. The vocabulary that crosses
      // is positional — `companion`, never `conflict` — so nothing here learns
      // that one consumer is an editor.
      'EDGE_MARK_CLASS',
      'EDGE_TREATMENTS',
      'EFFECT_TOKENS',
      'GRAPH_NODE_BUDGET',
      'KEY_ATTRIBUTE',
      // The legend's field order, so §17a's Inspector lists a node's
      // relationships in the order the legend names them (#303).
      'LEGEND_ORDER',
      'MARK_PLACEMENT_ATTRIBUTE',
      'METRIC_TOKENS',
      // WHAT A SELECTION RECEDES and the strength it draws at, so a host that
      // draws over the canvas recedes the same lines the canvas does.
      'RECEDE_ALPHA',
      'ROW_BADGE_BUDGET',
      'THEME_TOKENS',
      'TYPE_TOKENS',
      // ONE ANSWER FOR TWO CAPSULES. `clusterReach` resolves the single fact a
      // capsule prints under its name, and `clusterReachLabel` words it, so
      // §16's capsule here and §17f's in the editor cannot describe one
      // component differently on the same screen. The union is what stops a
      // stuck component printing a chain depth beside its cycle at all — see
      // `ClusterReach`.
      'clusterReach',
      'clusterReachLabel',
      'clustersOf',
      'dashArrayFor',
      'defaultTheme',
      'element',
      'extendTheme',
      // `glyphAndLabel`, `identity` and `provenanceClause` joined for the same
      // reason and on the same terms: §17a's inspector states the qualified
      // reference, the provenance sentence and a relationship's glyph-and-word
      // pair, and layer 2 spelling any of them itself would give a single fact
      // two renderings, free to drift from the rail's. The pairing is the one
      // whose second copy fails silently rather than visibly: it is what makes
      // the glyph `aria-hidden` and the word the accessible name, so a local
      // reimplementation that omits half of it looks identical on screen.
      'glyphAndLabel',
      // The half of that pairing a GLYPH-ONLY control needs. §17a's remove
      // button carries its name as an `aria-label` and its `✕` as a silent
      // mark, so the pairing above does not fit it — and publishing only the
      // pairing is what made layer 2 write the class and the `aria-hidden` out
      // by hand, which is the copy the pairing exists to prevent.
      'hiddenGlyph',
      'identity',
      'initialNavigationState',
      // WHICH SLOTS THE FOOTER OWNS, for the editor's rail: it windows the
      // sequence and carries the footer's slots whole, so it has to ask the
      // same question the projection asks. A second spelling of "any tracker
      // hold" out there is a rail and a projection free to disagree about
      // whether a slot is a row or a footer entry.
      'isFooterSlot',
      // THE ONE ANSWER TO "may this string go in an href". A consumer left to
      // write it themselves gets the easy half — an allowlist of schemes — and
      // misses the half that matters: the URL parser strips every ASCII tab,
      // newline and carriage return from ANYWHERE in the input before it reads
      // a scheme, so `java<TAB>script:` reaches the browser as `javascript:`
      // while a raw scan sees no scheme at all and reads the value as relative.
      // A second copy of this fails OPEN, in the host's own origin.
      'isLinkable',
      // THE SELECTION SET's gesture rules and stored form, so a host editor
      // builds a set by the same rules the mount does, never a copy of them.
      'isNarrowBox',
      // The `#` a bare issue number carries wherever a reader sees it (#296),
      // for `@issuegraph/editor`, which draws refs the way the rail does.
      'issueNumber',
      // The one construction of "which verb, read from which end". The rail
      // badge and the inspector row draw one edge one zone apart, and a
      // consumer left to write the ternary itself has a second copy whose
      // failure is an INVERTED word rather than a missing one: an inbound
      // `duplicate-of` worded forwards asserts the reverse of the fact.
      'labelFrom',
      // The order's rows for a list that stands in for the graph: the editor's
      // Related groups list draws a selection's neighbours with the rail's own
      // row rather than a second spelling of one (#303).
      'listedRowsScene',
      'mountViewer',
      'navigate',
      'nextSelection',
      'normalizeDocument',
      // A phrase about one other issue and where its number goes ("#2250 is a
      // duplicate of this"), for the Inspector row beside the order row (#308).
      'otherFirst',
      'phraseFrom',
      'provenanceClause',
      // The order's dots need their key beside them where no graph is drawn: the
      // editor's list, its groups and its tree (#373).
      'readinessLegend',
      'recedingOf',
      'reconcile',
      // WHAT BOTH BUDGETS COUNT, for the editor's scale ladder: it decides the
      // same three tiers against the same two constants, so it has to count the
      // same issues the canvas counts. A second spelling of "related" out there
      // is a workspace tier and a canvas free to disagree about whether one
      // document can be drawn (issuegraph #133).
      'relatedKeys',
      'renderMarkup',
      'renderViewer',
      // THE LOADING PLACEHOLDER, pure so a host can render it server-side in a
      // route's loading state, and its spec so the editor can place it inside
      // its own zones without a second copy of the row geometry.
      'renderViewerSkeleton',
      'resolveTheme',
      'sameSelection',
      'skeletonSpec',
      'storedSelectionOf',
      // An SVG-namespace spec, for the editor's note icons (#296): `element`
      // alone builds an icon that draws nothing once mounted.
      'svg',
      'themeCss',
      'treatmentFor',
      'viewerSelectionOf',
      'viewerStylesheet',
    ]);
  });

  it('exports RECEDE_ALPHA at 0.5 and a recedingOf that keeps issue 102, its neighbour and both their lines', () => {
    // "A pure `recedingOf(document, { key, edge })` and `RECEDE_ALPHA = 0.5` in new packages/viewer/src/recede.ts, both exported from `@issuegraph/viewer`."
    assert.equal(surface.RECEDE_ALPHA, 0.5);
    const document = normalizeDocument(fixtureDocument).document;
    const result = surface.recedingOf(document, { key: '102' });

    const keptLines = new Set([edgeIdentity('blocked-by', '101', '102'), edgeIdentity('decomposed-from', '102', '101')]);
    assert.deepEqual(result.keys, new Set([...document.byKey.keys()].filter((key) => key !== '101' && key !== '102')));
    assert.deepEqual(
      result.edges,
      new Set(
        document.edges
          .map((edge) => edgeIdentity(edge.field, edge.from, edge.to))
          .filter((identity) => !keptLines.has(identity)),
      ),
    );
  });
});

describe('done when (#243): with listOnly the order preview draws only its list', () => {
  const projections = ['linear', 'graph', 'tree'] as const;

  it('draws the list whatever projection is set, with no Graph option and no Expand, keeping the label, counts, freshness and Reload', () => {
    for (const projection of projections) {
      // `compact` and `switchable` are the options that would draw the toggle and the size control.
      const result = renderViewer(hostedFixtureDocument, { projection, switchable: true, compact: true, listOnly: true });
      assert.equal(result.scene.projection, 'linear', `${projection} with listOnly drew ${result.scene.projection}`);
      assert.ok(result.markup.includes('data-projection="linear"'));
      assert.ok(!result.markup.includes('ig-toggle'), `${projection} with listOnly drew the List/Graph toggle`);
      assert.ok(!result.markup.includes('ig-size'), `${projection} with listOnly drew Expand`);
      for (const kept of ['ig-header-label', 'ig-counts', 'ig-freshness', 'ig-refresh']) {
        assert.ok(result.markup.includes(kept), `${projection} with listOnly lost ${kept}`);
      }
    }
  });

  it('with listOnly absent, every projection renders as before', () => {
    for (const projection of projections) {
      const before = renderViewer(hostedFixtureDocument, { projection, switchable: true, compact: true });
      const absent = renderViewer(hostedFixtureDocument, { projection, switchable: true, compact: true, listOnly: false });
      assert.equal(before.scene.projection, projection);
      assert.equal(absent.markup, before.markup);
    }
    // CONTROL: the same options without listOnly do draw the toggle and, on the graph, Expand,
    // so their absence above is listOnly's doing.
    const graph = renderViewer(hostedFixtureDocument, { projection: 'graph', switchable: true, compact: true }).markup;
    assert.ok(graph.includes('ig-toggle') && graph.includes('ig-size'));
  });

  it('the viewer README tells a host to set listOnly while its page is under 640px', async () => {
    const { readFile } = await import('node:fs/promises');
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    assert.match(readme, /`listOnly`[^\n]*640/);
  });
});
