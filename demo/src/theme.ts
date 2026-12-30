import { type Theme, defaultTheme, extendTheme } from '@issuegraph/viewer';

/**
 * The first theme: the packages' own, with one colour of this page. The
 * packages draw "Ready now" and "Being worked" in one accent; here the work in
 * flight takes the violet this page already has.
 *
 * In a file of its own because `section16.ts` draws the viewer with no editor
 * attached, and `workspace.ts` loads the editor.
 */
export const DARK_THEME: Theme = extendTheme(defaultTheme, {
  colors: { '--ig-state-progress': defaultTheme.colors['--ig-edge-duplicate-of'] },
});
