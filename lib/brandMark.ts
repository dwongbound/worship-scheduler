import { readFile } from "node:fs/promises";
import { join } from "node:path";

// How the icon routes read the mark.
//
// `assets/tw-logo-master.png` is the ONLY committed copy. The favicon and the
// iOS web icon are rendered from it at build time by the two generators in
// app/, and components/Logo.tsx imports it directly, so nothing has to be
// re-exported when the artwork changes. Changing the logo = this path, that
// import, and BRAND_MARK_BG (the name is lib/brand.ts).
export const BRAND_MARK_PATH = "assets/tw-logo-master.png";

/**
 * The mark as a data URI, for `next/og`'s ImageResponse.
 *
 * Satori can't take a filesystem path — it wants a URL or a data URI, and a
 * relative URL has no origin to resolve against while the build is generating
 * these. Read at build time, so the cost is paid once and never per request.
 */
export async function brandMarkDataUri(): Promise<string> {
  const png = await readFile(join(process.cwd(), BRAND_MARK_PATH));
  return `data:image/png;base64,${png.toString("base64")}`;
}

/**
 * The disc's own colour, behind the apple icon: iOS turns transparency black,
 * which would lose the disc around the white "tw".
 */
export const BRAND_MARK_BG = "#121212";
