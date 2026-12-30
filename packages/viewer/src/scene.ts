/**
 * What a projection returns.
 *
 * A scene is the drawn tree PLUS the traversal it implies. Keeping the two
 * together is what lets keyboard navigation walk the order rather than the
 * picture: the graph projection places stations by geometry but publishes its
 * `focusOrder` in rank order, and `navigate` reads only the published order. A
 * projection that returned markup alone would leave every consumer to recover
 * an order from coordinates, which is exactly the rule the design forbids.
 */

import type { ElementSpec } from './element.ts';
import { selectedKeysOf } from './selection.ts';

/** Which projection produced a scene. */
export type Projection = 'linear' | 'graph' | 'tree';

/** The neighbours a lateral key press moves to, when there are any. */
export interface LateralNeighbours {
  readonly left?: string | undefined;
  readonly right?: string | undefined;
}

export interface Scene {
  readonly projection: Projection;
  readonly root: ElementSpec;
  /**
   * The document-level footer — the "not in the order" group — when the host
   * asked for it DETACHED from `root`, and `null` otherwise.
   *
   * A HOST THAT VIRTUALIZES ROWS CANNOT PLACE A FOOTER IT DOES NOT HOLD. The
   * footer is a fact about the whole order, and it belongs after the whole
   * order — but a host drawing a window of rows between two spacers composes
   * `spacer + root + spacer`, so a footer inside `root` lands after the
   * VISIBLE rows, mid-scroll, with the rest of the order still below it. Handed
   * out on its own, the host composes it after the trailing spacer, which is
   * where the order actually ends. See `SceneOptions.detachFooter`.
   *
   * REQUIRED, AND `null` IS THE ANSWER ALMOST EVERYWHERE. A projection that
   * kept the footer inline says so here rather than leaving the field out, so
   * a caller cannot read an absent field as "this scene has no footer" when it
   * means "the footer is already in `root`".
   *
   * The traversal does not move with it: `focusOrder` and `navigable` are the
   * same whether the footer is detached or not, because where a host draws the
   * group changes its position on the page, not its position in the order.
   */
  readonly footer: ElementSpec | null;
  /**
   * The graph's legend when the host asked for it DETACHED from `root`, and
   * `null` otherwise. See `SceneOptions.detachLegend`.
   */
  readonly legend: ElementSpec | null;
  /**
   * Every key the vertical keys walk, in the order they walk them. For the
   * spine that is RANK ORDER — never the order boxes happen to sit in.
   */
  readonly focusOrder: readonly string[];
  /**
   * Every key that can hold focus at all — `focusOrder` FIRST, then any key
   * reachable only sideways.
   *
   * The two differ because a lateral move is not a position in the order: a
   * card outside the order is somewhere focus can GO without being somewhere `ArrowDown`
   * ever stops. Resolving focus against `focusOrder` alone bounced focus off
   * every such node on the next redraw, and rendered no tab stop for it — so
   * membership questions ask this, and `focusOrder` answers ordering questions.
   * `focusOrder` leads, so the first entry is the same under either.
   */
  readonly navigable: readonly string[];
  /** Key -> its lateral neighbours. Absent for keys with none. */
  readonly lateral: ReadonlyMap<string, LateralNeighbours>;
  /**
   * Key -> the key that REPRESENTS it in this projection. Absent for a key
   * that represents itself, which is almost all of them.
   *
   * A `together-with` unit is one station in the linear and graph projections
   * and its partners get no row of their own, so `navigable` deliberately does
   * not hold them. That made a selection of a partner unstateable: the key is a
   * real issue, so every entry point accepted it, and then focus could not
   * follow it anywhere — `resolveFocusKey` found it in no order and fell to the
   * FIRST entry, an unrelated issue. The tree publishes an EMPTY map, because
   * it draws every key its own row and a partner there is its own subject.
   *
   * THIS IS NOT A DROP. `reconcile` carries a selection across a projection
   * switch whole, deliberately — a switch changes representation, never
   * subject. Mapping a partner to its lead keeps that promise rather than
   * breaking it: the unit IS the subject, and this is the name this projection
   * has for it.
   */
  readonly stationOf: ReadonlyMap<string, string>;
  /** Anything the projection had to drop or refuse, for the host to surface. */
  readonly diagnostics: readonly string[];
}

/** The attribute every focusable element carries, and the key it announces. */
export const KEY_ATTRIBUTE = 'data-ig-key';

/**
 * The attribute DECORATION carries — a `together-with` enclosure, its connector.
 *
 * Two different questions were being answered by one attribute. The FOCUS INDEX
 * needs exactly one element per key, or `focus()` lands on whichever the
 * renderer happened to emit first — which for the enclosure is a non-tabbable
 * `<rect>` painted deliberately behind the node. POINTER identity is the other
 * question, and the design fixes its answer: the connector IS a click target.
 *
 * Separating the attributes answers both. `keyAt` reads this one as a fallback
 * so a click or hover on the enclosure still names its slot, while the index
 * that drives focus sees only {@link KEY_ATTRIBUTE}.
 */
export const GROUP_ATTRIBUTE = 'data-ig-group';

/**
 * Which key holds the roving tab stop.
 *
 * ONE RULE, USED BY THE PROJECTIONS AND BY `reconcile`. They have to agree: the
 * projections decide which element renders `tabindex="0"`, `reconcile` decides
 * what `handle.state.focused` reports, and a viewer whose markup and whose
 * reported state disagree is one a keyboard cannot enter. Two spellings of
 * "which key is focused" is exactly how they came to disagree — a requested key
 * the projection no longer draws rendered NO tab stop at all.
 *
 * Selection is the fallback before the first item because a switch changes
 * representation, never subject: landing focus on what the reader was looking
 * at beats landing it at the top.
 */
export function resolveFocusKey(
  navigable: readonly string[],
  focused: string | null | undefined,
  selected: string | readonly string[] | null | undefined,
): string | null {
  if (focused !== null && focused !== undefined && navigable.includes(focused)) return focused;
  // A SET FALLS BACK TO ITS MOST RECENTLY ADDED MEMBER this projection draws:
  // the last thing the reader picked is what they were looking at.
  const fallback = [...selectedKeysOf(selected)].reverse().find((key) => navigable.includes(key));
  return fallback ?? navigable[0] ?? null;
}
