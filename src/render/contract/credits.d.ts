/**
 * Attribution. The renderer reports every credit it owes (its own, each
 * base layer's, and per-tile credits as tiles load); the application renders the
 * credit DOM, so the credits always look the same.
 */
import type { Off } from './common';

/** One credit, as plain data: the application renders and escapes it. */
export interface Credit {
  /** Plain text, never markup. */
  text: string;
  /** Where the credit links to. */
  href?: string;
  /** The words of `text` the link covers; the whole text when absent. */
  linkText?: string;
  /** A logo, drawn in place of the text; the text names it. */
  logoUrl?: string;
  /**
   * Shown on the map itself, rather than only in the expanded list: for
   * credits whose terms require on-screen attribution (e.g. Google 3D Tiles,
   * Esri World Imagery).
   */
  inline?: boolean;
  /**
   * Static directory entry registered unconditionally at startup (e.g.
   * CesiumJS and the layer source catalog), listed under "All sources"
   * rather than "On the map now".
   */
  catalog?: boolean;
}

export interface CreditsPort {
  /** Add a credit the application owes (a layer's source). */
  addStatic(credit: Credit): Off;
  /** Every credit owed now, in display order. */
  list(): Credit[];
  on(event: 'change', cb: (credits: Credit[]) => void): Off;
}
