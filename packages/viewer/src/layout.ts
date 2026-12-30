/**
 * Graph geometry, computed — never eyeballed.
 *
 * Two columns, two jobs: the SPINE is the work order itself, at the graph's left
 * edge, and the OUTSIDE column to its right holds every issue that is not in it
 * (#373). Sequence is vertical position on the spine; dependency is every line,
 * and every line runs in the one channel between the two columns.
 *
 * Two rules carry most of the weight, and both come from the design's
 * implementation note rather than from taste:
 *
 *  - **Every edge endpoint is derived from a node's computed bounds.** An edge
 *    terminates ON a bound, never at a remembered offset, so a node that
 *    changes size moves its edges with it.
 *  - **Arcs stay out of the occupied x-ranges** and out of the station band.
 *    The colour-blind-safety claim rests on four redundant channels, and the
 *    terminal marker is the one that separates `decomposed-from` from
 *    `duplicate-of` — a marker hidden under an opaque card silently drops the
 *    encoding to three.
 *
 * Deterministic by construction: no measurement, no randomness, no clock. The
 * same document always produces the same coordinates, which is what lets a
 * panel whose job is to be authoritative be trusted between refreshes.
 */

import type { NormalizedDocument, ViewerEdge } from './document.ts';
import { LEGEND_ORDER } from './parts.ts';
import { type MetricToken, type Theme, defaultTheme } from './theme.ts';
import { type EdgeTerminal, treatmentFor } from './vocabulary.ts';

/**
 * Custom properties carrying LAYOUT OUTPUT rather than theme input.
 *
 * A theme token is a value a host chooses; these are values this module
 * COMPUTES and writes onto individual elements, so the rail can sit on the node
 * it names without either side hard-coding a coordinate. They are declared here
 * so `styles.test.ts` can tell the two kinds apart — a `var()` naming neither a
 * theme token nor one of these is still a defect, and still fails.
 */
export const LAYOUT_PROPERTIES: readonly string[] = Object.freeze([
  '--ig-stage-w',
  '--ig-stage-h',
  '--ig-row-x',
  '--ig-row-y',
  '--ig-row-w',
  '--ig-row-h',
  // §16b's station column: a disc ON the spine line, to the LEFT of the card it
  // numbers. It was drawn inside the card, which is what made the picture a
  // column of rectangles rather than a spine — the sequence has to be readable
  // off one vertical line, and a number inside a box is not on a line.
  '--ig-station-x',
  '--ig-station-y',
  // Where the order's heading sits.
  '--ig-col-x',
]);

/** Which column a node sits in. */
export type Column = 'spine' | 'outside';

export interface NodeBox {
  readonly key: string;
  readonly column: Column;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** The slot this node belongs to, when it is on the spine. */
  readonly rank: number | null;
  readonly held: boolean;
  /**
   * The runner is working this one NOW.
   *
   * §16b gives it the top station on the spine, above rank 1, because "what is
   * running" and "what is next" are the same question asked one step apart —
   * and a NOW row rendered above the canvas, which is what shipped, is off the
   * one line the whole sequence is supposed to read down.
   */
  readonly now?: boolean;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A vertical run that holds no card, from its left bound. */
export interface Channel {
  readonly from: number;
  readonly width: number;
}

export interface GraphLayout {
  readonly width: number;
  readonly height: number;
  readonly nodes: ReadonlyMap<string, NodeBox>;
  /** Spine keys in RANK order — the order navigation walks. */
  readonly spineOrder: readonly string[];
  /** Slot lead -> the members drawn under it, in document order. */
  readonly slotMembers: ReadonlyMap<string, readonly string[]>;
  /** The free run between the two columns, which every line bends in. */
  readonly channel: Channel;
  /**
   * The x of the spine LINE — the one vertical the whole sequence reads off.
   * Stations are centred on it and the cards sit to its right.
   */
  readonly spineLineX: number;
  /** Where the spine line starts and ends, so it spans the stations and no more. */
  readonly spineTop: number;
  readonly spineBottom: number;
  /** The x of the order's cards, and of the heading over them. */
  readonly spineX: number;
  /**
   * The slot leads the canvas draws NOWHERE — runner-held, and blocking nothing
   * on the spine, so they explain nothing about the order. They are the graph's
   * half of §16a's footer group, and the projection renders them beneath the
   * stage as that group rather than on a column.
   */
  readonly footer: readonly string[];
  /** Whether this layout is the in-column preview or the full-width picture. */
  readonly compact: boolean;
}

function metric(theme: Theme, token: MetricToken): number {
  // FALLS BACK TO THE DEFAULT, AS A BACKSTOP RATHER THAN AS THE FIX.
  // `resolveTheme` fills a caller's theme at the entry points, which is where a
  // hole belongs closed; this covers the exported low-level functions a consumer
  // can reach directly with a theme built against an EARLIER version.
  //
  // A MISSING METRIC DOES NOT FAIL LOUDLY, which is what makes it worth a line:
  // it reads `undefined`, arithmetic on it yields `NaN`, and every comparison
  // against `NaN` is false — so a fitting check silently passes everything.
  // Measured when a metric was added: a 0.1.0 theme made a card's height `NaN`,
  // and every station in the spine stacked at the same y.
  return theme.metrics[token] ?? defaultTheme.metrics[token];
}

/**
 * Assign every key that needs a box to a column.
 *
 * Totality is the requirement, not a nicety: every kept edge's endpoints must
 * have bounds or its geometry is undefined, and `normalizeDocument` has already
 * dropped the edges whose ends this document does not carry. Anything touched
 * by an edge and not on the spine therefore stands in the outside column,
 * whether it is an open blocker, a closed origin or a duplicate: the line that
 * reaches it and the word on its card say which.
 */
function assignColumns(
  document: NormalizedDocument,
  /**
   * The slot leads the runner is working right now.
   *
   * They are placed by {@link layoutGraph} at the top of the spine as §16b's
   * NOW station, so this pass must not ALSO place them — a key with two boxes
   * is the one-element-per-key rule broken, whichever column the second one
   * lands in.
   */
  running: ReadonlySet<string>,
): {
  spine: string[];
  outside: string[];
  footer: string[];
  slotMembers: Map<string, readonly string[]>;
} {
  // ONE BOX PER SLOT, NOT PER MEMBER. §16b draws a together unit as ONE card
  // with the members listed inside it, and the frame's own vocabulary table
  // calls the enclosure "distinct issues forming one unit of work". Giving each
  // member its own box and drawing a dashed rectangle round the pair says
  // something weaker and costs the spine a station: the unit occupied two rows
  // of a column whose vertical position IS the rank, so two boxes claimed two
  // ranks for one. `slotMembers` is how the card knows what to list.
  //
  // AND ONLY THE SLOTS THAT ARE IN THE ORDER. A slot the RUNNER holds — claimed,
  // parked — is not a fact about the work and earns no rank, which §16a says by
  // collecting it in a footer group. Drawing it on the spine gave it a position
  // in a column whose vertical position IS the sequence, so a parked issue was
  // drawn as a step in the work order with a dash where its number should be.
  const spine: string[] = [];
  const footerLeads: string[] = [];
  const slotMembers = new Map<string, readonly string[]>();
  const placed = new Set<string>();
  for (const slot of document.order.slots) {
    slotMembers.set(slot.lead, slot.members);
    for (const member of slot.members) placed.add(member);
    if (running.has(slot.lead)) continue;
    (slot.holds.some((hold) => hold.family === 'tracker') ? footerLeads : spine).push(slot.lead);
  }

  // Which keys stand on the spine, for the "does this explain a hold" test
  // below. A member is represented by its slot's lead.
  const onSpine = new Set<string>();
  for (const lead of spine) for (const member of slotMembers.get(lead) ?? [lead]) onSpine.add(member);

  // EVERY MEMBER'S EDGES, NOT JUST THE LEAD'S. A together unit is one card and
  // its partners get no card of their own, so a unit that blocks a ranked issue
  // THROUGH its partner read as touching nothing and was sent to the footer —
  // the graph then lost both the card and the line that explain the hold. The
  // same rule the lateral axis already applies for the same reason.
  const touchesSpine = (lead: string): boolean =>
    (slotMembers.get(lead) ?? [lead]).some((member) =>
      (document.edgesOf.get(member) ?? []).some((edge) =>
        onSpine.has(edge.from === member ? edge.to : edge.from),
      ),
    );

  const outside: string[] = [];
  const footer: string[] = [];

  // A HELD SLOT THE ORDER DOES NOT RANK IS EITHER AN EXPLANATION OR A FOOTNOTE.
  // A parked issue that BLOCKS a ranked one is the answer to "why isn't my P1
  // running", so it is drawn beside the spine; one that no line joins to the
  // spine explains nothing about it, and belongs in the footer group.
  for (const lead of footerLeads) {
    (touchesSpine(lead) ? outside : footer).push(lead);
  }

  // THE RUNNING KEYS TOO. A job with no slot is placed by `layoutGraph` as the
  // NOW station and is therefore absent from `placed` — so an edge touching it
  // gave it a second box in the other column. One key, one box.
  const seen = new Set([...placed, ...running, ...outside, ...footer]);
  const ends = document.edges.flatMap((edge) => [edge.from, edge.to]);
  for (const key of [...ends, ...document.order.excluded.map((exclusion) => exclusion.key)]) {
    if (seen.has(key)) continue;
    seen.add(key);
    outside.push(key);
  }

  return { spine, outside, footer, slotMembers };
}

/**
 * How tall a card is: a sum of fixed lines, never a measured text (#373).
 *
 * ONE ISSUE IS TWO LINES in the height every row of the order has, so a card's
 * size does not depend on its title: a title longer than the card is cut there
 * and stands in full in the row's `title` and accessible name.
 *
 * A UNIT IS ITS LABEL OVER ONE TWO-LINE BLOCK PER MEMBER, inside the enclosure
 * the stylesheet draws; the terms are the paddings, gaps and borders of
 * `.ig-card`, `.ig-unit` and `.ig-unit-member`.
 */
function cardHeight(theme: Theme, members: number): number {
  if (members < 2) return metric(theme, '--ig-row-height-dense');
  const title = metric(theme, '--ig-row-title-line');
  const border = (metric(theme, '--ig-stroke') + metric(theme, '--ig-stroke-connector')) * 2;
  const padding = metric(theme, '--ig-space-snug') * 2;
  const member = padding + title + metric(theme, '--ig-space-micro') + metric(theme, '--ig-row-meta-line');
  const rules = (members - 1) * metric(theme, '--ig-hairline-width');
  return Math.ceil(border + padding + title + metric(theme, '--ig-space-tight') + members * member + rules);
}

/** The channel's width, in steps of the theme's loose space: 48, as wide as a toolbar is tall. */
const CHANNEL_STEPS = 3;

/**
 * Lay a document out. Pure: coordinates depend only on the document, the theme
 * and the size.
 *
 * COMPACT IS A SIZE, NOT A DEGRADED MODE. §16b is explicit that at a settings
 * column's width the lines and the outside column cannot be drawn legibly, so
 * the in-column case is a spine-only preview with an expand affordance rather
 * than the same picture squeezed. One layout computes both, so the spine's own
 * geometry cannot differ between them.
 */
export function layoutGraph(
  document: NormalizedDocument,
  theme: Theme,
  compact = false,
): GraphLayout {
  const gap = metric(theme, '--ig-space-loose');
  const cardWidth = metric(theme, '--ig-spine-width');
  const stationBox = metric(theme, '--ig-station-box');
  // Room above the first card for the order's heading.
  const headroom = metric(theme, '--ig-space-wide') + metric(theme, '--ig-space-loose');
  // THE CANVAS RESERVES WHAT THE ENCLOSURE NEEDS, AND WHAT THE FOCUS RING DOES.
  // The focus ring sits `--ig-space-tight` clear of an element and is
  // `--ig-focus-ring` thick, so it extends their SUM outward and was clipped by
  // the stage, which hides its overflow. A partial ring is exactly the indicator
  // a keyboard reader depends on.
  // SUMMED FROM THE TOKENS, never written as 8: geometry is theme data in this
  // package, so a retheme that changes either token moves the reservation with
  // it instead of silently reintroducing the clip.
  const pad = metric(theme, '--ig-space-tight') + metric(theme, '--ig-focus-ring');

  // THE RUNNING JOBS LEAD THE SPINE — §16b's NOW station, above rank 1, because
  // "what is running" and "what is next" are one question asked a step apart.
  //
  // WHATEVER SLOT THEY HOLD. A job is usually running BECAUSE a runner claimed
  // it, so its slot is tracker-held and off the spine by construction. Skipping
  // a job that held any slot kept it out of two boxes and left it in NO NOW
  // state at all: the graph drew a generic footer row for the one issue the
  // panel exists to say is in flight. Placing it here and skipping it in
  // `assignColumns` is what gives it exactly one box, which is the rule `mount`
  // indexes on.
  //
  // BY THE SLOT'S LEAD. A together unit is one card, so a running PARTNER marks
  // the unit rather than taking a card the projection has no station for.
  const nowKeys: string[] = [];
  for (const job of document.host.running) {
    // `leadOf`, built once in `normalizeDocument`, rather than a scan of every
    // slot's members per job — the same answer, one lookup.
    const lead = document.leadOf.get(job.key) ?? job.key;
    if (!nowKeys.includes(lead)) nowKeys.push(lead);
  }
  const { spine, outside, footer, slotMembers } = assignColumns(document, new Set(nowKeys));

  // THE ORDER STARTS AT THE GRAPH'S LEFT EDGE (#373): the station, with the
  // spine line down its centre, then the card. Nothing is kept left of it, so
  // the order is in view whatever stands outside it.
  const spineLineX = pad + stationBox / 2;
  const spineX = pad + stationBox + metric(theme, '--ig-space');
  // THE CHANNEL SITS BETWEEN THE COLUMNS, so no line routed through it can
  // cross a card, and it is right of the order, so none crosses a station.
  const channel: Channel = { from: spineX + cardWidth, width: metric(theme, '--ig-space-loose') * CHANNEL_STEPS };
  const outsideX = channel.from + channel.width;
  // NO ROOM FOR A COLUMN THAT IS EMPTY. The channel stays: the order's own
  // lines run in it.
  const drawn = compact ? channel.from : outside.length === 0 ? outsideX : outsideX + cardWidth;
  const width = drawn + pad;

  const rankOf = new Map<string, number | null>();
  const heldOf = new Map<string, boolean>();
  for (const slot of document.order.slots) {
    for (const member of slot.members) {
      rankOf.set(member, slot.rank);
      heldOf.set(member, !slot.ready);
    }
  }

  const nodes = new Map<string, NodeBox>();

  // THE SPINE IS STACKED FIRST, because it is the sequence and everything else
  // is positioned against it. A unit's card is as tall as its members, so the
  // step between two stations is not one number.
  let y = pad + headroom;
  const stacked = [...nowKeys, ...spine];
  for (const key of stacked) {
    const height = cardHeight(theme, slotMembers.get(key)?.length ?? 1);
    nodes.set(key, {
      key,
      column: 'spine',
      x: spineX,
      y,
      width: cardWidth,
      height,
      rank: rankOf.get(key) ?? null,
      held: heldOf.get(key) ?? false,
      now: nowKeys.includes(key),
    });
    y += height + gap;
  }
  const spineBottom = stacked.length === 0 ? pad + headroom : y - gap;

  // AN OUTSIDE CARD SITS BESIDE THE SPINE ROW IT EXPLAINS, so its line is
  // short. The partner is whichever spine node an edge joins it to; a card with
  // no spine partner falls in behind the ones that have one.
  const partnerY = (key: string): number | undefined => {
    // EVERY MEMBER'S EDGES, as the classification and the lateral axis already
    // do. A tracker-held unit stands outside because a NON-LEAD member blocks a
    // ranked row — that is the whole case — and looking the partner up through
    // the lead alone then found nothing and drew a long cross-row line. Three
    // passes asking the same question about a unit have to ask it the same way.
    const mine = new Set(slotMembers.get(key) ?? [key]);
    for (const edge of document.edges) {
      const other = mine.has(edge.from) ? edge.to : mine.has(edge.to) ? edge.from : undefined;
      if (other === undefined || mine.has(other)) continue;
      // THE SLOT'S LEAD, OR THE KEY ITSELF. An unslotted running job has a
      // spine box of its own — it is the NOW station — and searching `slots`
      // alone could not resolve it, so a card explaining the SECOND of two
      // running jobs fell back beside the first row.
      // THROUGH THE INDEX. This runs for every edge of every outside card, and
      // a scan of every slot's members here made placing them quadratic in the
      // order's length (issuegraph #133).
      const station = document.leadOf.get(other) ?? other;
      const box = nodes.get(station);
      // A SPINE PARTNER, NEVER ANOTHER OUTSIDE CARD. Aligning one outside card
      // to the next would chain two alignments and drift both away from the row
      // they are supposed to explain.
      if (box !== undefined && box.column === 'spine') return box.y;
    }
    return undefined;
  };

  // NO OUTSIDE COLUMN IN COMPACT MODE: its cards and every line are left out
  // rather than drawn at a width that cannot carry them — the expand affordance
  // is how a reader gets to them.
  //
  // SORTED BY THE ROW THEY EXPLAIN, so two outside cards never swap places
  // relative to the spine and then need lines that cross each other.
  const placed = compact
    ? []
    : outside
        .map((key) => ({ key, beside: partnerY(key) }))
        .sort((a, b) => (a.beside ?? Number.POSITIVE_INFINITY) - (b.beside ?? Number.POSITIVE_INFINITY));
  let lowest = pad + headroom;
  for (const { key, beside } of placed) {
    // Never above the previous card: an alignment that would overlap gives way
    // to the stack, because a hidden card explains nothing at all.
    const top = Math.max(beside ?? lowest, lowest);
    const height = cardHeight(theme, slotMembers.get(key)?.length ?? 1);
    nodes.set(key, {
      key,
      column: 'outside',
      x: outsideX,
      y: top,
      width: cardWidth,
      height,
      rank: null,
      held: heldOf.get(key) ?? false,
    });
    lowest = top + height + gap;
  }

  let bottom = spineBottom;
  for (const box of nodes.values()) bottom = Math.max(bottom, box.y + box.height);
  const height = nodes.size === 0 ? 0 : bottom + pad;

  return {
    width,
    height,
    nodes,
    spineOrder: stacked,
    slotMembers,
    channel,
    spineLineX,
    spineTop: pad + headroom,
    spineBottom,
    spineX,
    // In compact mode the outside column is not drawn, so its issues join the
    // footer group — absent from the picture, present in the panel, which is the
    // difference between a smaller view and a lying one.
    footer: compact ? [...footer, ...outside] : footer,
    compact,
  };
}

export interface EdgeGeometry {
  /** The SVG path. Always a quadratic through the free channel. */
  readonly d: string;
  readonly start: Point;
  readonly end: Point;
  /**
   * The quadratic's control point — the one `d` bows through.
   *
   * Published so a caller that needs a point ON the curve can solve for one
   * rather than estimate it from the chord. The midpoint of a quadratic is
   * `¼P₀ + ½C + ¼P₂`, which is a different point from the chord's midpoint
   * wherever the curve actually bows, and the difference is the whole width of
   * a channel.
   */
  readonly control: Point;
  /**
   * Which bound of its own box each endpoint sits on.
   *
   * PUBLISHED BECAUSE "OUTSIDE THE CARD" IS NOT DERIVABLE FROM THE LINE, and
   * three separate attempts to derive it proved that the hard way. A caller
   * placing a mark beside an endpoint must know which way is away from the card:
   * a `left` anchor is cleared by moving further left, a `right` one by moving
   * right. The two ends of one line genuinely differ, so one shared direction
   * cannot clear both. See {@link SIDE_OF}.
   */
  readonly startSide: 'left' | 'right';
  readonly endSide: 'left' | 'right';
  /** Radians. Orients the terminal marker along the path's own tangent. */
  readonly endAngle: number;
}

/**
 * Where a line meets a card, as a share of the card's height: ONE PLACE FOR EACH
 * END MARK. The mark tells the kinds apart without colour, so no other line may
 * end or start on it. An end with no mark, which is every start and both ends of
 * a kind that reads the same both ways, takes the lowest place.
 */
const END_PLACE: Readonly<Record<EdgeTerminal, number>> = Object.freeze({
  arrow: 1 / 5,
  'hollow-circle': 2 / 5,
  tee: 3 / 5,
  none: 4 / 5,
  enclosure: 4 / 5,
});

/**
 * The bound a line meets a card on: the one that faces the channel, which the
 * card's column alone decides. The channel is right of the order and left of
 * what stands outside it, so no line crosses a card to reach its own terminal —
 * the marker the colour-blind-safety claim depends on.
 */
const SIDE_OF: Readonly<Record<Column, 'left' | 'right'>> = Object.freeze({ spine: 'right', outside: 'left' });

/**
 * How far into the channel a line between two cards of ONE column sets its
 * control, as a share of the channel. The curve reaches half way to it, which
 * takes the line off the card's side; short of the far side, so a mark set at
 * the control (see `marks.ts`, `beside`) stays clear of the other column.
 */
const BOW = 0.75;

/** A path coordinate, to two places. */
function fixed(value: number): string {
  return (Math.round(value * 100) / 100).toFixed(2);
}

function anchor(box: NodeBox, fraction: number): Point {
  return {
    x: SIDE_OF[box.column] === 'left' ? box.x : box.x + box.width,
    y: box.y + box.height * fraction,
  };
}

/**
 * The geometry for one edge, derived entirely from the two boxes' bounds.
 *
 * Returns `null` when either end has no box — which `normalizeDocument` has
 * already made impossible for a kept edge, so a `null` here means a caller
 * built a layout from a different document than the edge came from. Refusing is
 * better than drawing at coordinates nobody computed.
 */
/** The box a key is drawn on: its own, or the card of the unit it belongs to. */
function stationFor(layout: GraphLayout, key: string): string {
  if (layout.nodes.has(key)) return key;
  for (const [lead, members] of layout.slotMembers) {
    if (members.includes(key)) return lead;
  }
  return key;
}

export function edgeGeometry(
  layout: GraphLayout,
  edge: ViewerEdge,
): EdgeGeometry | null {
  // AN ENDPOINT IS RESOLVED TO THE BOX THAT REPRESENTS IT. With one card per
  // slot, a together unit's partner has no box of its own — so an edge naming
  // the partner looked up `undefined` and was silently dropped, and the
  // fixture's `104 decomposed-from 107` disappeared from the canvas entirely.
  // The card is what stands for the member, so the card is what the arc lands
  // on. An edge whose two ends resolve to the SAME card is drawn inside it, and
  // answers `null` here rather than as a zero-length arc.
  const from = layout.nodes.get(stationFor(layout, edge.from));
  const to = layout.nodes.get(stationFor(layout, edge.to));
  if (from === undefined || to === undefined || from.key === to.key) return null;

  // BETWEEN THE COLUMNS, the line bends in the channel's middle; in one column
  // it bows from that column's side of the channel and back.
  const { from: near, width } = layout.channel;
  const bow = from.column !== to.column ? 1 / 2 : from.column === 'spine' ? BOW : 1 - BOW;
  const controlX = near + width * bow;
  const start = anchor(from, END_PLACE.none);
  const end = anchor(to, END_PLACE[treatmentFor(edge.field).terminal]);
  const controlY = (start.y + end.y) / 2;

  const d = `M ${fixed(start.x)} ${fixed(start.y)} Q ${fixed(controlX)} ${fixed(controlY)} ${fixed(end.x)} ${fixed(end.y)}`;

  return {
    d,
    start,
    end,
    control: { x: controlX, y: controlY },
    startSide: SIDE_OF[from.column],
    endSide: SIDE_OF[to.column],
    endAngle: Math.atan2(end.y - controlY, end.x - controlX),
  };
}

/**
 * Which way a relationship runs, read from the selection: into it, out of it,
 * or, for a kind that reads the same both ways, neither.
 */
type TrunkDirection = 'in' | 'both' | 'out';

/** In, then symmetric, then out: the order trunks take within one kind. */
const DIRECTION_ORDER: readonly TrunkDirection[] = ['in', 'both', 'out'];

/** One relationship routed through a shared trunk. */
export interface TrunkRoute {
  /**
   * The route as an edge's geometry, oriented as the edge is DRAWN: `start` is
   * where it leaves and `end` where its terminal sits, so the terminal and the
   * marks read it exactly as they read an arc.
   *
   * `d` IS WRITTEN FROM THE SELECTION OUTWARD, whichever way the edge points.
   * Every route of a group overlaps on the selection's stub and the trunk, and a
   * dashed or dotted kind's pattern starts where its path does — so routes
   * written from their far ends laid the same dash down out of phase on the
   * shared line and drew it as a smear. Written from the shared end, the shared
   * part of every route is the same dash in the same place.
   */
  readonly geometry: EdgeGeometry;
  /**
   * An earlier route in the same group already ends at this route's end. A
   * group drawn into the selection ends every route at one point, so its
   * terminal is drawn once — "what blocks the selection comes in on one line
   * with one chevron" — and a route out of it ends on its own neighbour.
   */
  readonly sharesEnd: boolean;
}

/** One relationship's place in a trunk group, before it has coordinates. */
interface TrunkLeg {
  readonly member: NodeBox;
  readonly hubIsEnd: boolean;
  readonly field: ViewerEdge['field'];
  readonly direction: TrunkDirection;
  readonly group: string;
  /** Sorts the groups: by the legend's kind order, then direction. */
  readonly order: number;
}

/**
 * Where each direction's stub meets the selection, in half trunk steps from
 * its centre: what comes in 10 above it, what goes out 10 below, and a kind
 * that reads the same both ways at the centre (q353, as the board draws it).
 * Half the step between two trunks, so the two stubs sit as far apart as two
 * shared lines do. A second kind in one direction steps a further half step
 * out, since different line styles cannot share one stub (q355).
 */
const HUB_STUB_OFFSET: Readonly<Record<TrunkDirection, number>> = { in: -1, both: 0, out: 1 };

function trunkLeg(layout: GraphLayout, hub: NodeBox, edge: ViewerEdge): TrunkLeg | null {
  const from = layout.nodes.get(stationFor(layout, edge.from));
  const to = layout.nodes.get(stationFor(layout, edge.to));
  if (from === undefined || to === undefined || from.key === to.key) return null;
  const hubIsEnd = to.key === hub.key;
  if (!hubIsEnd && from.key !== hub.key) return null;
  const member = hubIsEnd ? from : to;
  const direction: TrunkDirection = treatmentFor(edge.field).symmetric ? 'both' : hubIsEnd ? 'in' : 'out';
  return {
    member,
    hubIsEnd,
    field: edge.field,
    direction,
    group: `${edge.field} ${direction}`,
    order: LEGEND_ORDER.indexOf(edge.field) * DIRECTION_ORDER.length + DIRECTION_ORDER.indexOf(direction),
  };
}

/**
 * The space between `count` lines in `room`: `step`, or, when they do not all
 * fit at that step, the room shared evenly.
 */
function closedUp(step: number, room: number, count: number): number {
  return step * count < room ? step : room / (count + 1);
}

/** The point on `box`'s channel-side bound, `offset` below its centre. */
function besideTrunk(box: NodeBox, offset: number): Point {
  const centre = anchor(box, 1 / 2);
  return { x: centre.x, y: centre.y + offset };
}

/** One axis-aligned step's direction, each component -1, 0 or 1. */
function heading(from: Point, to: Point): Point {
  return { x: Math.sign(to.x - from.x), y: Math.sign(to.y - from.y) };
}

/**
 * The path through `corner`, arriving from `from` and leaving towards `to`:
 * square at `radius` 0, else a quarter turn of that radius.
 */
function turn(from: Point, corner: Point, to: Point, radius: number): string {
  if (radius === 0) return ` L ${fixed(corner.x)} ${fixed(corner.y)}`;
  const into = heading(from, corner);
  const out = heading(corner, to);
  const before = { x: corner.x - into.x * radius, y: corner.y - into.y * radius };
  const after = { x: corner.x + out.x * radius, y: corner.y + out.y * radius };
  return ` L ${fixed(before.x)} ${fixed(before.y)} Q ${fixed(corner.x)} ${fixed(corner.y)} ${fixed(after.x)} ${fixed(after.y)}`;
}

/**
 * A route's path, written from the selection out: along its stub to the trunk
 * at `x`, along the trunk, and along the neighbour's stub.
 *
 * A TURN AT AN END OF THE TRUNK IS ROUNDED; A TURN MID-TRUNK STAYS SQUARE
 * (q353, the board's look). Mid-trunk, the other routes of the group carry on
 * past the turn, so the board draws a T there; at an end the line turns and
 * nothing carries on. A turn's radius never runs past half the trunk it turns
 * onto or past its own stub, so two turns never overlap and a short stub stays
 * a stub.
 */
function routePath(
  hub: Point,
  x: number,
  member: Point,
  rounded: { readonly hub: boolean; readonly member: boolean },
  radius: number,
): string {
  const atHub = { x, y: hub.y };
  const atMember = { x, y: member.y };
  const room = Math.min(radius, Math.abs(member.y - hub.y) / 2);
  const hubRadius = rounded.hub ? Math.min(room, Math.abs(x - hub.x)) : 0;
  const memberRadius = rounded.member ? Math.min(room, Math.abs(x - member.x)) : 0;
  return (
    `M ${fixed(hub.x)} ${fixed(hub.y)}` +
    turn(hub, atHub, atMember, hubRadius) +
    turn(atHub, atMember, member, memberRadius) +
    ` L ${fixed(member.x)} ${fixed(member.y)}`
  );
}

/**
 * The selection's relationships, each routed through the shared line of its
 * group (RULES, Graphs, Dense neighbourhoods): one vertical trunk per kind and
 * direction, a stub from each neighbour to it, and a stub from it to the
 * selection. Answers one entry per edge, in order; `null` for an edge that
 * keeps its arc — one that does not touch the selection's card, or one inside
 * it.
 *
 * `edges` are oriented as DRAWN — a blocked-by already turned to point at what
 * is held up — because "into" and "out of" the selection are read off the
 * drawing, which is what a reader follows.
 *
 * A GROUP OF ONE IS A TRUNK OF ONE. Routing every relationship of the selection
 * one way means one path for all of them, so a lone kind's elbow and a dense
 * kind's trunk are the same drawing with a different number of stubs, and no
 * arc is left to collide with a stub on the selection's bound.
 *
 * THE FIRST TRUNK SITS `--ig-space-wide` RIGHT OF THE ORDER, each further one
 * another step right — the board's 20, as the theme spells it. More trunks than
 * fit the channel at that step close up evenly rather than run the last into the
 * outside column's cards, and stubs on one card close up the same way.
 *
 * STUBS SIT WHERE THE BOARD DRAWS THEM (q353): a neighbour's at its card's
 * centre, the selection's 10 above its centre for what comes in, 10 below for
 * what goes out, and at the centre for a kind that reads the same both ways.
 * Each trunk's ends turn on a rounded corner, a turn mid-trunk is a square T.
 */
export function trunkRoutes(
  layout: GraphLayout,
  selected: string,
  edges: readonly ViewerEdge[],
  theme: Theme,
): readonly (TrunkRoute | null)[] {
  const hub = layout.nodes.get(stationFor(layout, selected));
  if (hub === undefined || layout.compact) return edges.map(() => null);

  const legs = edges.map((edge) => trunkLeg(layout, hub, edge));

  // Each group's trunk, one per group, in the groups' order.
  const groups = legs
    .filter((leg): leg is TrunkLeg => leg !== null)
    .sort((a, b) => a.order - b.order)
    .map((leg) => leg.group)
    .filter((group, index, all) => all.indexOf(group) === index);
  const step = metric(theme, '--ig-space-wide');
  const { from: near, width } = layout.channel;
  const trunkStep = closedUp(step, width, groups.length);

  // Each route's two stub points (q353, q355). The selection's sits at its
  // direction's offset from the centre, one further half step out for each
  // kind before it in that direction; a neighbour's at its centre, one half
  // step lower for each kind before it on that card. Kinds count in the
  // legend's order, so the first kind keeps the board's 10 and centre.
  const kindsAt = rankedKinds(legs);
  const placed = legs.map((leg) => {
    if (leg === null) return null;
    const x = near + trunkStep * (groups.indexOf(leg.group) + 1);
    const atSelection = kindsAt(`hub ${leg.direction}`, leg.field);
    const atNeighbour = kindsAt(`card ${leg.member.key}`, leg.field);
    const hubStep = closedUp(step / 2, hub.height / 2, atSelection.count);
    const memberStep = closedUp(step / 2, leg.member.height / 2, atNeighbour.count - 1);
    return {
      leg,
      x,
      atHub: besideTrunk(hub, HUB_STUB_OFFSET[leg.direction] * hubStep * (1 + atSelection.index)),
      atMember: besideTrunk(leg.member, memberStep * atNeighbour.index),
    };
  });

  // Each group's trunk runs from its topmost stub to its bottommost.
  const spans = new Map<string, { readonly top: number; readonly bottom: number }>();
  for (const route of placed) {
    if (route === null) continue;
    const span = spans.get(route.leg.group);
    const ys = [route.atHub.y, route.atMember.y, ...(span === undefined ? [] : [span.top, span.bottom])];
    spans.set(route.leg.group, { top: Math.min(...ys), bottom: Math.max(...ys) });
  }
  const radius = metric(theme, '--ig-space-snug');

  const ended = new Set<string>();
  return placed.map((route) => {
    if (route === null) return null;
    const { leg, x, atHub, atMember } = route;
    const span = spans.get(leg.group) ?? { top: atHub.y, bottom: atHub.y };
    const atEnd = (y: number): boolean => y === span.top || y === span.bottom;
    const [start, end] = leg.hubIsEnd ? [atMember, atHub] : [atHub, atMember];
    const [startBox, endBox] = leg.hubIsEnd ? [leg.member, hub] : [hub, leg.member];
    const endKey = `${leg.group} ${endBox.key}`;
    const sharesEnd = ended.has(endKey);
    ended.add(endKey);
    return {
      geometry: {
        d: routePath(atHub, x, atMember, { hub: atEnd(atHub.y), member: atEnd(atMember.y) }, radius),
        start,
        end,
        // ON THE TRUNK, halfway between the two stubs: `marks.ts` sets a mark
        // beside the line at the control's x, which is the trunk's.
        control: { x, y: (atHub.y + atMember.y) / 2 },
        startSide: SIDE_OF[startBox.column],
        endSide: SIDE_OF[endBox.column],
        // A stub is horizontal, so the terminal points along it, from the trunk.
        endAngle: Math.atan2(0, end.x - x),
      },
      sharesEnd,
    };
  });
}

/**
 * How many kinds one place holds, and how many of them come before `field` in
 * the legend's order: in one direction at the selection, or on one neighbour's
 * card. Each place lists every kind its routes carry, once.
 */
function rankedKinds(
  legs: readonly (TrunkLeg | null)[],
): (place: string, field: ViewerEdge['field']) => { readonly index: number; readonly count: number } {
  const kinds = new Map<string, ViewerEdge['field'][]>();
  for (const leg of legs) {
    if (leg === null) continue;
    for (const place of [`hub ${leg.direction}`, `card ${leg.member.key}`]) {
      const listed = kinds.get(place) ?? [];
      if (!listed.includes(leg.field)) kinds.set(place, [...listed, leg.field]);
    }
  }
  const rank = (field: ViewerEdge['field']): number => LEGEND_ORDER.indexOf(field);
  return (place, field) => {
    const listed = kinds.get(place) ?? [];
    return { index: listed.filter((kind) => rank(kind) < rank(field)).length, count: listed.length };
  };
}
