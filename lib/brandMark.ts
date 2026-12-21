import { readFile } from "node:fs/promises";
import { join } from "node:path";

// The one image in the repo, and how the icon routes read it.
//
// The Rotaly artwork in assets/rotaly is the ONLY committed copy of the mark.
// The favicon and the iOS web icon are rendered from it at build time by the
// two generators in app/, and the Logo component imports it directly, so
// nothing here has to be re-exported when the artwork changes.
//
// The favicon is the rounded tile (its corners transparent, for a browser
// tab on either theme); the apple icon is the full-bleed square, since iOS
// rounds the corners itself and turns transparency black.
//
// File names, not paths: the read below is scoped to assets/rotaly so the
// build's file tracing stays in that folder instead of the whole project.
export const BRAND_MARK_FILE = "rotaly-icon-ink-rounded.svg";
export const BRAND_ICON_FILE = "rotaly-icon-ink.svg";

/**
 * The mark as a data URI, for `next/og`'s ImageResponse.
 *
 * Satori can't take a filesystem path — it wants a URL or a data URI, and a
 * relative URL has no origin to resolve against while the build is generating
 * these. Read at build time, so the cost is paid once and never per request.
 */
export async function brandMarkDataUri(file: string = BRAND_MARK_FILE): Promise<string> {
  const svg = await readFile(join(process.cwd(), "assets", "rotaly", file));
  return `data:image/svg+xml;base64,${svg.toString("base64")}`;
}

/** The ink the icon sits on (assets/rotaly README), behind the apple icon. */
export const BRAND_MARK_BG = "#12181F";
