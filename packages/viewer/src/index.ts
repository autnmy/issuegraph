/**
 * `@issuegraph/viewer` — render an Issuegraph document as a work order.
 *
 * The innermost layer of the Issuegraph UI, and the whole of its contract:
 *
 *     in   {issues, edges, order, cycles, host?} + a projection choice
 *     out  onSelect, onHover
 *     never  fetching, mutation, auth, persistence, or a host's vocabulary
 *
 * It owns the node, edge and badge grammar, the layout maths and the readiness
 * stations. It derives no order — `@issuegraph/derive` does that, and a second
 * implementation here would be a mirror whose input space drifts.
 *
 * Two entry points: {@link renderViewer} is pure and returns markup plus
 * styles, which is what server rendering and every test in this package use;
 * {@link mountViewer} builds the same tree as nodes and wires the two callbacks.
 *
 * THE SURFACE IS WHAT A CONSUMER CALLS, and no more. Internals stay internal
 * because a published package can add an export later and can never take one
 * back.
 *
 * ONE OF THOSE CONSUMERS IS `@issuegraph/editor`, which is why the markup
 * grammar and the component summary are on the surface at all. Layer 2 draws
 * edit affordances as overlays on this layer and refuses the canvas on this
 * layer's budgets, and it composes through this file or not at all — its own
 * README states the rule: what a sibling does not export gets exported
 * deliberately, never reached past. The alternative for each was a second
 * implementation out there: a second HTML escaper over untrusted document text,
 * and a second components/depth pass whose input space drifts from this
 * one. `svg`, `materialize` and the mount-side element types stay internal —
 * nothing owes them yet.
 *
 * @see https://github.com/autnmy/issuegraph/blob/main/SPEC.md
 */

export type {
  Adoption,
  ConditionAction,
  Disagreement,
  Freshness,
  GraphHold,
  HoldFamily,
  HostFacts,
  NormalizeResult,
  NormalizedDocument,
  NormalizedHostFacts,
  OrderCounts,
  PreviewOnly,
  RankProvenance,
  RunningJob,
  TrackerHold,
  ViewerCondition,
  ViewerCycle,
  ViewerDocument,
  ViewerEdge,
  ViewerExclusion,
  ViewerHold,
  ViewerIssue,
  ViewerOrder,
  ViewerSlot,
} from './document.ts';
export { isLinkable, normalizeDocument } from './document.ts';

export type { Projection, Scene } from './scene.ts';
export { KEY_ATTRIBUTE } from './scene.ts';

export type { RenderOptions, RenderResult } from './render.ts';
export { renderViewer } from './render.ts';

export type { SkeletonOptions, SkeletonResult } from './skeleton.ts';
export { renderViewerSkeleton, skeletonSpec } from './skeleton.ts';

export type {
  MountElement,
  MountEvent,
  MountOptions,
  ViewerHandle,
} from './mount.ts';
export { mountViewer } from './mount.ts';

export type { NavigationCommand, NavigationModifiers, NavigationResult, NavigationState } from './navigation.ts';
export { initialNavigationState, navigate, reconcile } from './navigation.ts';

export type {
  ColorToken,
  EffectToken,
  MetricToken,
  Theme,
  ThemeOverride,
  TypeToken,
} from './theme.ts';
export { resolveTheme,
  COLOR_TOKENS,
  EFFECT_TOKENS,
  METRIC_TOKENS,
  THEME_TOKENS,
  TYPE_TOKENS,
  defaultTheme,
  extendTheme,
  themeCss,
} from './theme.ts';

export { viewerStylesheet } from './styles.ts';

export type { EdgeDash, EdgeTerminal, EdgeTreatment, OrderingEffect } from './vocabulary.ts';
// `labelFrom` is on the surface for the same reason `treatmentFor` beside it
// is, and it carries more than a lookup: it is the ONE construction of "which
// verb, read from which end". §16's rail badge and §17a's inspector row draw
// the same edge one zone apart on one screen, so a consumer left to write
// `outgoing || symmetric ? label : reverseLabel` itself has a second copy of an
// expression whose failure mode is not a missing word but an INVERTED one — an
// inbound `duplicate-of` worded forwards asserts that the reader's subject is
// the duplicate when the other issue is. Publishing the treatment's fields and
// withholding the rule that reads them is what put two copies of it here once
// already.
export { EDGE_TREATMENTS, dashArrayFor, labelFrom, otherFirst, phraseFrom, treatmentFor } from './vocabulary.ts';

// `relatedKeys` IS WHAT THOSE TWO NUMBERS COUNT, and it travels with them: the
// editor's scale ladder decides the same tiers against the same constants, so it
// reads the canvas's own count rather than spelling "related" a second time.
export { CLUSTER_ONLY_BUDGET, GRAPH_NODE_BUDGET, relatedKeys } from './projections/graph.ts';

// WHAT A SELECTION RECEDES, on the surface so a host that draws over the
// canvas asks the same rule the canvas stamps with instead of spelling
// "touches the selection" a second time. `RECEDE_ALPHA` travels with it so the
// strength a receded line draws at has one source.
export type { RecedeSelection, Receding } from './recede.ts';
export { RECEDE_ALPHA, recedingOf } from './recede.ts';

// THE SELECTION SET, on the surface because every shell that builds a set from
// input — this package's mount, a host's editor — reads its gesture rules here
// rather than writing its own, and stores it in the one form the projections
// draw.
export type { SelectionGesture, StoredSelection, ViewerSelection } from './selection.ts';
export {
  isNarrowBox,
  nextSelection,
  sameSelection,
  storedSelectionOf,
  viewerSelectionOf,
} from './selection.ts';

// `isFooterSlot` IS ON THE SURFACE FOR THE EDITOR'S RAIL, which windows the
// sequence and carries the footer's slots whole. Which slots belong to the
// footer is this package's rule — any tracker-family hold — and a rail that
// spelled it again would be a second copy free to disagree about where a slot
// is drawn, which is exactly the question the window has to get right.
export { isFooterSlot } from './projections/linear.ts';

// THE ORDER'S ROWS, FOR A LIST THAT STANDS IN FOR THE GRAPH (#303). The
// editor's Related groups list draws a selection's neighbours as order rows
// under each kind's head; a row it spelled itself would be a second order row
// free to disagree with the rail's about rank, readiness or tag.
export type { ListedRowsOptions } from './projections/linear.ts';
export { listedRowsScene } from './projections/linear.ts';

/**
 * The mark vocabulary, and it is deliberately the ONLY thing `marks.ts` puts on
 * the surface.
 *
 * A host asks for a mark by where it goes — `companion`, `terminal` — and never
 * by what it means, so this package cannot learn that one of its consumers is an
 * editor. The geometry that places them stays internal: publishing the ANSWER is
 * the seam, and publishing the machine that computes it is not.
 */
export type { EdgeMark, EdgeMarkPlacement } from './marks.ts';
export { EDGE_MARK_CLASS, MARK_PLACEMENT_ATTRIBUTE } from './marks.ts';
// `COMMAND_ATTRIBUTE` is on the surface because a host that reads the DOM rather
// than the callback needs the attribute name, and knowing it by inspection is
// how a consumer ends up with a literal that drifts.
// `identity`, `provenanceClause`, `glyphAndLabel` and `hiddenGlyph` are on the
// surface for the EDITOR, which composes all four into §17a's inspector.
// Reaching them by relative path instead is a package escape
// `check:isolation` fails, and re-spelling any of them in layer 2 would give
// one fact two wordings — the identity chip's link rule and the provenance
// sentence would then be free to drift from the rail's, and a second
// glyph/word pairing is free to drop the `aria-hidden` that makes the pair
// accessible at all.
// TWO PIECES OF ONE RULE, BECAUSE ONE OF THEM ALONE PUBLISHED A COPY. The
// inspector's `✕` is a glyph with no visible word — its name is on the button
// it sits in — so given only the pairing, layer 2 wrote the `ig-glyph` class
// and the `aria-hidden` out by hand: the same duplication, in the same commit
// that argued against it. `hiddenGlyph` is the half that call site needs.
export {
  COMMAND_ATTRIBUTE,
  DENSE_RELATIONSHIPS,
  LEGEND_ORDER,
  ROW_BADGE_BUDGET,
  glyphAndLabel,
  hiddenGlyph,
  identity,
  // The `#` a bare issue number carries wherever a reader sees it (#296), so
  // layer 2 draws a ref the way the rail does.
  issueNumber,
  provenanceClause,
} from './parts.ts';
// The legend's per-kind switch (#303): the editor builds one for a dense
// selection and hands it to the graph through `SceneOptions.legendSwitch`.
export type { LegendCount, LegendSwitch, LegendSwitchKind } from './parts.ts';
// The readiness key on its own: the editor draws it where the order stands
// without a graph (#373).
export { readinessLegend } from './parts.ts';
// The empty work order in the host's words (#34419), handed to the list through `SceneOptions.emptyOrder`.
export type { EmptyOrderWords, WordPart } from './parts.ts';

export type { Cluster, ClusterReach } from './clusters.ts';
export { clusterReach, clusterReachLabel, clustersOf } from './clusters.ts';

export type { AttrValue, ElementSpec, SpecChild } from './element.ts';
// `svg` builds a spec in the SVG namespace, for `@issuegraph/editor`'s note
// icons (#296): an icon built with `element` draws nothing once mounted.
export { element, renderMarkup, svg } from './element.ts';
