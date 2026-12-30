# @issuegraph/viewer

Render an [Issuegraph](https://github.com/autnmy/issuegraph) document as a **work order** — the ordered spine with readiness stations, the five edge treatments, and three projections over one normalised document.

The innermost UI layer, and the whole of its contract:

```
in     { issues, edges, order, cycles, host? } + a projection choice
out    onSelect, onHover
never  fetching, mutation, auth, persistence, or a host's vocabulary
```

```sh
npm install @issuegraph/viewer
```

Framework-free and bundler-free. One runtime dependency ([`@issuegraph/core`](../core), for the format's field names), no CSS import, and an entry that loads on a bare Node runtime.

## Two entry points

```ts
import { renderViewer, mountViewer } from '@issuegraph/viewer';

// Pure: markup and styles, for server rendering and for tests.
const { markup, styles, scene, diagnostics } = renderViewer(document, { projection: 'graph' });

// The DOM shell: the same tree as nodes, plus the two callbacks.
const handle = mountViewer(container, document, {
  projection: 'linear',
  onSelect: (key) => console.log('selected', key),
  onHover: (key) => console.log('hovered', key),
});

handle.setProjection('tree');   // the subject survives; only the representation changes
handle.destroy();               // removes every listener it added
```

`mountViewer` reaches no global — it builds into `container.ownerDocument` — which is why the package loads where there is no DOM.

## The document

Plain and JSON-safe, so it crosses a wire. It is structurally a projection of what [`@issuegraph/derive`](../derive) returns, which a host maps across in a few lines:

```ts
const document = {
  issues: [{ key: '102', title: 'Backfill the ledger', url: '…', open: true, priority: 3 }],
  edges: [{ field: 'blocked-by', from: '101', to: '102' }],
  order: {
    slots: [{ rank: 1, lead: '102', members: ['102'], ready: true, holds: [] }],
    excluded: [{ key: '106', canonical: '105', reason: 'duplicate-of' }],
  },
  cycles: [],
};
```

**The order is an input, never something this computes.** `@issuegraph/derive` owns the derivation; a second implementation here would be a mirror whose input space drifts. Everything the viewer draws was given to it — including titles and deep links, because knowing a tracker's URL shape is exactly the knowledge this layer must not carry.

**So is the cycle answer.** `cycles` is the `blocked-by` cycles the document contains, as the host's reader found them — a host fed by [`@issuegraph/reader`](../reader) passes `Model.cycles` verbatim, and a hand-built document passes `[]`. The graph refusal's `cycle` badge on a component capsule is that answer relayed, never a walk over the edges here: this document carries only the edges it can draw (a `together-with` the order does not group is dropped), so a local walk is a picture of the graph, not the graph, and it disagreed with the reader's on a cycle running through a together unit while both were on one screen. It is required rather than optional because a badge that is simply absent reads as "no cycle"; `[]` says none, and omission is a type error. A member the document does not carry is dropped from the cycle with a diagnostic.

`normalizeDocument` never throws on a document of the declared shape. A hand-built document is untrusted input, so a dangling edge is dropped with a diagnostic rather than taking the render down. A missing field is not a document: `order` absent has always thrown, and `cycles` absent throws the same way — a plain-JavaScript host migrating from `0.1.x` adds the field.

**A deep link is checked, not just escaped.** `url` is the one field that becomes an executable surface in the DOM, so only `http:`, `https:`, `mailto:` and relative values are linked — a `javascript:` or `data:` value is dropped with a diagnostic. Escaping the attribute would not have stopped it.

## The host-facts port

Roughly half of what the design draws is not derivable from the graph. The format excludes run state on purpose (SPEC §2, §6.8), so who is working what, how many may run at once, and how fresh the mirror is are facts only the **host** holds. `ViewerDocument.host` is the typed way in, and every field of it is optional: **a host that supplies nothing renders exactly the pure-graph view** — pinned by a test that compares the markup byte for byte.

| what the design shows | where it enters | what the viewer does |
|---|---|---|
| `6 ranked · 4 ready now · cap 2 · 4 held` | `host.counts` and `host.concurrencyCap` | prints the host's numbers in a summary line; renders nothing when both are absent |
| `<title>`, then `#110 · Being worked · Review, 12m` | `host.running[]` — `{ key, phase, elapsed }` | one NOW row per job above the order (linear) and above the stage (graph): an order row with the progress dot and no rank, from the issue's own title and identity |
| `as of 14:32 · 2m ago` · `stale` · refresh | `host.freshness` — `{ asOf, age?, stale?, refresh? }` | the stamp verbatim, `data-stale`, and a `button[data-ig-command="refresh"]` only when a label is supplied |
| `claimed` · `parked` in the footer | `TrackerHold.label` on a slot's hold | a chip before the hold's sentence, and the words in the footer title |
| `Assigned` `to maya-chen` in the footer | `TrackerHold.detail` beside its `label` | muted words right after the tag, verbatim and with no separator, and in the row's accessible name (after the reason, joined by ` · `); drawn only when the hold has a `label` |
| `matched ordered query 1 · label:P0` | `ViewerIssue.provenance` (`matched-query`) | already shipped |
| `◐ preview-only` | `ViewerIssue.previewOnly` — `{ note }` | a badge and the host's note, one line under provenance |
| `◆ signals disagree` | `ViewerIssue.disagreement` — `{ used, ignored: { carrier, value } }` | a badge and `ranked by … · … declares ~~value~~`, only the losing value struck |
| `owner/repo#N ↗` | `ViewerIssue.url` | already shipped |
| write pending / failed / conflict | `@issuegraph/editor`'s `EdgeOverlay` | the editor's, drawn as overlays; the viewer needs no edit awareness |

**The counts are the host's numbers, and the viewer counts nothing.** The document this layer holds may be a window (the editor's rail slices the slots) or a slice (a host showing the next twenty-five), and a count over its slots would state the reader's scroll position as a fact about the order. The host has the whole order; it counts. For the same reason nothing here is a viewer constant — no cap, no clock, no repository name — and every string the host supplies is printed as the host wrote it.

**The two hold families are distinct types.** `ViewerHold` is `GraphHold | TrackerHold`, discriminated on `family`. A graph hold — an open `blocked-by`, a serialize peer being worked — renders inline at its would-be rank; a tracker hold — claimed, parked — renders in the footer. Only the tracker arm carries `label`, so a document cannot label a graph hold: the family is the whole of what it is. A `{ family: 'tracker', reason }` written before the label existed still type-checks.

**The NOW row is a pointer identity, never a focus one.** The running issue may also hold a slot, and exactly one element per key carries `data-ig-key`. So the row announces itself through `data-ig-group`, like the `together-with` enclosure does: a click selects the issue and `onSelect` fires with its key, a hover reports it, and the keyboard order is untouched. A running job whose key the document does not carry is dropped with a diagnostic, and a running issue is never counted as isolated.

**The refresh control is published, not wired.** Refreshing a mirror is fetching, which this layer never does. The button carries `data-ig-command="refresh"` — the same attribute `@issuegraph/editor` reads for its own controls, whose reducer answers a command it does not know by changing nothing — so a host that already listens for the editor's commands hears this one through the same listener. The demo does exactly that.

`normalizeDocument` validates the port the way it validates everything else: a cap or a count that is not a non-negative integer is dropped (the counts whole), a running key the document does not carry or names twice is dropped, and a freshness with an empty `asOf` is dropped whole — each with one diagnostic.

## The three projections

| projection | question it answers |
|---|---|
| `linear` | what gets worked next — the order as rows. Complete at any size. |
| `graph` | what surrounds this issue — the spine at the left, one column for what is outside the order, and lines between them. Bounded; see below. |
| `tree` | where this work came from — the `decomposed-from` hierarchy. |

**On a narrow page, the list alone (#243).** A host sets `listOnly` while its page is under 640px: the viewer then draws the `linear` projection whatever `projection` says, with no List/Graph toggle and no Expand, through `renderViewer` and `mountViewer`, including `update` and `setProjection`. The label, counts, freshness and Reload stay. The host decides, as it does for `compact`; the viewer never reads the window, and its own box is no guide, since at desktop the preview is a panel already under 640 wide.

**Held slots keep their position.** A hold the graph itself imposes renders *inline at the rank the work would have taken*, with `—` for the rank and a dashed station, because "why isn't my P1 running" has to be answerable in place. A hold the runner or tracker imposes is not a fact about the work, earns no rank slot, and collapses into a footer group with duplicates. A hold's optional `code` and `subject` — the reader's machine-readable cause and the issue it names — are published as `data-code` and `data-subject` beside `data-family`, and omitted rather than emptied when the host stated neither; the viewer interprets neither and renders `reason` verbatim as before.

**The rail sits on the canvas, not above it.** Ranks and readiness stations are HTML — SVG text is not selectable, not reflowable and announces poorly — but they are the labels *for* the spine nodes, so each row is positioned at the coordinates the layout computed for its own node. One stage carries both at the layout's own size, so one SVG unit is one CSS pixel and the two cannot drift; it scrolls rather than shrinking, because shrinking would silently break that alignment.

**The order stands at the graph's left edge, and one column to its right holds what is outside it (#373).** An open blocker the order does not hold, a duplicate and a closed split origin stand in that column, 48 from the order, so an outside blocker's arrow points left. An empty column takes no room. Every line runs in the 48 between the two. A card is 200 by 56 with two lines: the title, then the number with the issue's priority or the word that says why it is off the order. A title longer than the card is cut by the browser and stands whole in the row's `title` and accessible name. A `together-with` unit is one card, as tall as its members.

**The legend is at the graph's foot: the kinds the graph draws, then the readiness key (#373).** With no line drawn the kinds go and the four readiness marks stay, because the order's dots need them. The list and the tree draw no lines and never have a legend. A container that scrolls the graph passes `SceneOptions.detachLegend`, gets the legend on `Scene.legend` and places it at its own bottom; `readinessLegend()` is the readiness key alone, for an order that stands without a graph.

**The legend can be a switch per kind (#303).** Pass `SceneOptions.legendSwitch` (a `LegendSwitch` of kind `switch`: the host's group label, each kind's count and whether it draws, the host's drawn figure and the command to publish) and the graph draws the legend as a `role="group"` of `aria-pressed` buttons, each with its swatch, words and count and carrying `data-ig-command` and `data-ig-value`, ending in the drawn figure; a kind switched off keeps its swatch faded and its words muted, and its lines are not drawn. With every kind switched off and no card left to draw, the graph says so and points at the switch. A kind marked not switchable is shown with its count as no control, in full ink. A `LegendSwitch` of kind `plain` (each kind's count alone) draws the legend plain, each kind with its swatch, words and count, with no switch and no drawn figure, for a dense selection with nothing to choose. Without it the legend is the static key of the kinds drawn. An issue the order does not place takes a node's tag in a row: its priority, or its number alone. `DENSE_RELATIONSHIPS` (8) is the count past which a host treats a selection as dense. `listedRowsScene(document, keys, { label, focused, selected })` draws issues as the order's own rows, naming no relationship, for a list that stands in for the graph (the editor's Related groups list), and returns them as a one-column scene a host navigates with `navigate`. A graph card a query placed shows the priority the issue declares, or its number alone, and never the query text; the provenance reads "Matched ordering query 1, label:P0".

**A selection recedes the rest of the graph, so its neighbours read first.** With `selected` set to an issue key, that issue, every issue it shares an edge with, and those edges stay at full strength; everything else in the graph recedes. With `selectedEdge` set to a relationship's `edgeIdentity`, that edge and its two ends stay. `recedingOf(document, { key, edge })` returns what recedes, and `key` may also be a set of issue keys. **Issues win:** when any selected key names an issue in the document, `selectedEdge` is ignored. The graph and the list recede; the tree draws a selection as before. `mountViewer` works out `selectedEdge` from its own selection, so a clicked relationship recedes the rest and clearing it restores everything, and a `selectedEdge` or a `receding` passed in its options is ignored. It also recedes by the selection as it was made: selecting one member of a together unit keeps that member's neighbours, not its partners', even though the handle and `onSelect` report the unit's lead for a single selected member. With one issue selected, its lines are drawn as the dense board draws them: each kind and direction (into the selection, out of it, or a symmetric kind) shares one vertical line in the channel between the two columns, the first `--ig-space-wide` right of the order and each further one a step further, closed up evenly when they do not all fit, with a stub from each neighbour and one from the line to the selection, so what blocks it comes in on one line with one chevron. With nothing selected, a set, or a relationship selected, every line keeps its arc.

**The graph refuses rather than degrades.** Past 60 nodes it stops drawing and shows connected components as capsules — size, blocking count, cycle flag, chain depth — and past 300 it shows clusters only. Each refusal names the next move. A refusal with a route forward reads as competence; a hairball reads as a bug.

**A row's badges are budgeted; the order is not.** The linear and tree projections draw every row at any size — that is the promise the refusal routes a reader to — so what they bound is the relationships *per row*: past `ROW_BADGE_BUDGET` (12) a row draws the first twelve in the format's field order, `blocked-by` first, and one `+N more relationships` chip carrying `data-omitted`, its name in its visible text because ARIA prohibits naming a generic span. Nothing is cut silently, and the chip carries no edge identity because it names no single edge; an omitted edge is still selectable, since the drawn-check answers from the document before it consults the markup.

## The edge grammar

Every relationship is separable on **four** channels — dash, terminal marker, glyph, and hue — so removing colour entirely leaves all five distinguishable. That is asserted as a property of the table, not claimed about the rendering.

| field | dash | terminal | glyph | ordering effect |
|---|---|---|---|---|
| `blocked-by` | solid | filled arrow | `⊘` | strict, directed |
| `serialize-with` | double | none | `⇄` | exclusive, unordered |
| `together-with` | enclosure | enclosure | `⧉` | shares one rank |
| `duplicate-of` | dotted | hollow circle | `≡` | never worked |
| `decomposed-from` | dashed | tee bar | `⑃` | none — provenance only |

The `together-with` **connector** lives in this layer, declared deliberately: a click target cannot be added from outside without the viewer knowing where members are.

**Two identities, not one.** Every focusable element carries `data-ig-key`, and exactly one element per key does — otherwise focus lands on whichever the renderer emitted first. Everything that names an **edge** — an ordinary edge path, its terminal marker, and a `together-with` enclosure and connector — carries `data-ig-group` instead, so it stays out of the focus index while remaining clickable: `mountViewer` reads both, so a pointer on either is answered.

**They name different subjects, and a host must not assume an issue key.** The enclosure names its **slot** — its `data-ig-group` is the slot's lead, so clicking it selects the unit. Every **edge** mark names the edge itself, with the identity `edgeIdentity` derives, which is exactly the `id` `@issuegraph/store` gives the matching `StoredEdge` — so `findEdge(document, key)` resolves it. That covers all five relationships: the four drawn as arcs, on both the stroke and the arrowhead that caps it, and `together-with` on its connector. One connector is drawn per declared `together-with` edge rather than per adjacent member, because a group is joined by pointing at any existing member (§4.3.7) and a star would otherwise publish a pair the document never declared.

**A selection can be a set of issues.** In the mounted viewer a plain click replaces the selection, a Cmd-click or Ctrl-click adds or drops one issue, a Shift-click adds a range in rank order from the most recently added issue, with the clicked issue last, and Shift with an arrow key extends the range to the issue focus moves to. Esc clears the selection; with nothing selected, Esc is left to the host. A relationship stays single-select: a click on one, with or without a modifier, replaces any set of issues, and a modifier click on blank graph space keeps the set. A host can pass a set as `selected` (an array of keys in the order they were added) to `renderViewer` or `mountViewer`.

**Under 640px the selection is one issue.** A phone-width viewer has no room to show several selected issues, so `mountViewer` measures the container it was given with its `getBoundingClientRect`, before the first draw and on every resize. When the container is narrower than 640, a set is reduced to its most recently added issue, and a Cmd-click or Shift-click there leaves only the clicked issue. The stored selection itself changes, so growing back to 640 or wider restores nothing. A container that measures 0 by 0 has no layout yet and reduces nothing, and a container with no `getBoundingClientRect` is never narrow. The resize observer comes from the container's own document, `ownerDocument.defaultView.ResizeObserver`, so the viewer still reaches no global and never reads the window. A document with no observer still gets the reduction when the viewer mounts, and loses only the watch on later resizes. `destroy()` disconnects the observer, and a resize callback that arrives after it does nothing.

**`onSelectionChange(selection)` reports the whole selection** as a `ViewerSelection` — `{ kind: 'none' }`, `{ kind: 'edge', edgeId }`, or `{ kind: 'issues', keys }` with the keys as the reader added them, a fresh frozen array each time. It fires once per change, including an `update` that drops a selected member and a narrow container's reduction of a set, and never for any other redraw, a projection switch, an unchanged `update`, or a repeated selection of what is already selected. A container already narrow when it mounts reports its reduction during `mountViewer`, before the handle is returned; one that narrows later reports it from the resize that narrowed it. It fires before `onSelect`. `nextSelection`, `viewerSelectionOf`, `storedSelectionOf` and `sameSelection` are exported, so a host building a set from its own input follows the same rules.

**`onSelect(key)` still reports one key.** It receives `null` for none and the identity for a relationship. For one selected issue it receives the key the handle holds, which is a together unit's lead when a member was selected. For a set of two or more issues it receives the most recently added key exactly as given, never its unit's lead. It also keeps firing on every click, `Enter` or `select()`, even when the selection does not change, as it always has; `onSelectionChange` stays silent then. It fires once as well when a container narrower than 640 reduces a set, with the issue it kept: during `mountViewer` for a container already narrow when it mounts, or from the resize that narrowed it.

So `onSelect` reports **either** an issue key or an edge identity. Distinguish them the way you already hold your data — an issue key is a key in the document you passed in — rather than by parsing the string. Selecting an edge deliberately does **not** move the keyboard tab stop: `navigable` lists issues, and focus is left where the reader put it.

## Theming

**Every colour, type, spacing and surface-treatment value is a CSS custom property.** The shipped palette is the *default theme*, not the styling — a host retheming it forks nothing.

The tokens come in **four groups**, and the group decides how the value reaches CSS: `colors` and `type` are emitted verbatim, `metrics` are numbers that gain a `px` unit, and `effects` are emitted verbatim because none of them is a length — a tint is a proportion and an elevation is a whole `box-shadow`. **No tint carries a colour**: it is applied against a colour token that already exists, so retheming a relationship retints its badge. The two elevations are the exception and are deliberately literal — a shadow is dark on a light ground too, so a light theme owns them.

```css
.ig-badge {
  background: color-mix(in srgb, var(--ig-edge-blocked-by) var(--ig-tint-fill), transparent);
  border-color: color-mix(in srgb, var(--ig-edge-blocked-by) var(--ig-tint-border), transparent);
}
```

```ts
import { defaultTheme, extendTheme, renderViewer, viewerStylesheet } from '@issuegraph/viewer';

const paper = extendTheme(defaultTheme, {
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
    // Dark, because a state hue is drawn faded and the blend that lands on a
    // light surface must still clear 3:1; the default theme's pale hues do not.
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

const { markup, styles } = renderViewer(document, { theme: paper });
```

That exact theme is the one `acceptance.test.ts` uses, so the example cannot drift from what is tested.

**Geometry is theme data too.** `metrics` are numbers, in CSS pixels, and they are what the layout maths reads — so retheming the row height moves the drawing and the stylesheet together rather than only one of them.

**Adding a token never moves an existing one.** `--ig-row-height` is the *fixed* height of a rail row and keeps that meaning; `--ig-row-min-height` and `--ig-row-padding-block` are the separate vocabulary a content-sized row needs. The same rule holds for the spacing scale and the radius steps, which were added around the values that shipped rather than replacing them.

**The proof that theming is real**: rendering the same document under two themes produces **byte-identical markup** and different styles. If any colour reached the markup, that equality would fail.

**CSS ships as a string, not a `.css` file.** An entry that imports CSS cannot be loaded by a bare Node runtime, and a string means no consumer needs a bundler. Install `viewerStylesheet` once and `themeCss(theme)` per theme.

## Accessibility

- **WCAG AA, measured.** Every text token clears 4.5:1 against all three surfaces and every edge hue clears the 3:1 non-text bar — asserted against the palette, for the default theme *and* the documented second one.
- **Colour-blind safe**, by the four-channel rule above.
- **Keyboard navigable.** `↑` `↓` walk the order, `→` goes from an issue in the order to the one outside it that explains it and `←` comes back, `Enter` or `Space` selects, `Home` and `End` jump to the ends. Movement never wraps: the ends of the order are the ends of the work.
- **Rank order, never geometric.** The graph places boxes where the geometry puts them and publishes its traversal in *rank* order; recovering an order from coordinates is what the design forbids, and `navigate` cannot see a coordinate.
- **No graph-theory literacy assumed.** The tree is a nested list announced as one; every relationship carries a written label alongside its glyph.
- **A nested control keeps its own keyboard.** `keydown` bubbles, so Enter or Space on a row's deep-link chip follows the link rather than selecting the row — a link a keyboard cannot follow is not exposed. Movement keys stay the viewer's, so a reader can still arrow away from a link.
- **The canvas is a group, not a picture.** `role="img"` would flatten every descendant into one image node and hide the roles and labels that make outside and held nodes reachable at all.
- **Plain list semantics, deliberately.** Rows carry a deep-link chip, and `role="option"` / `role="treeitem"` forbid a focusable descendant — so selection is announced with `aria-current` and hierarchy with nesting, which leaves the link legal instead of making it a violation.

Navigation is a pure reducer (`navigate`), so the whole key map is testable without a DOM — and the shell has nothing left to get wrong except wiring.

## What this package will not do

Fetch, mutate, authenticate, persist, or derive the order. It is layer 1 of a three-layer seam: the **editor** owns everything that mutates and composes this through its public surface, and a host's **chrome** — shell, nav, brand, freshness, links out — stays the host's.

The seam test is the acceptance test: strip the editor and the chrome, and the viewer still renders a correct, legible order.

## Versioning

`0.x`, and unstable. This tracks a draft specification, so breaking changes before `1.0` are expected and a minor bump may break you — pin exactly if that matters.

---

Stewarded by [Autonomy LLC](https://github.com/autnmy). Apache-2.0.
