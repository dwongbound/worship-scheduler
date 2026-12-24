import Image from "next/image";
import mark from "@/assets/rotaly/rotaly-icon-ink-rounded.svg";
import classic from "@/assets/tw-logo-master.png";
import { DEFAULT_APP_ICON } from "@/lib/orgBranding";

// The mark: the Rotaly wheel on its ink tile, the same picture as the app's
// home-screen icon. The source artwork lives in assets/rotaly (see its README);
// this is the rounded-tile SVG from there, imported as is.
//
// Vector, so `unoptimized`: next/image has nothing to resize, and its
// optimizer refuses SVG anyway. The tile's corners are transparent, so it
// sits on either theme unchanged.

// `icon` swaps in one of the built-in org icons instead (the navbar passes the
// current org's, so each org sees its own). Those are the same pictures as the
// iPhone app's home-screen icons, from public/app-icons; square, so the corner
// rounding is added here to match the tile.
export default function Logo({
  className = "h-9 w-9",
  title = "Rotaly",
  icon,
}: {
  className?: string;
  title?: string;
  icon?: string | null;
}) {
  // Classic tw (the default) is drawn exactly as the navbar always drew it:
  // the black disc from the 3000px master, resized by next/image, so an org
  // that hasn't customised anything sees no change at all.
  if (icon === DEFAULT_APP_ICON) {
    return (
      <Image src={classic} alt={title} width={96} height={96} priority className={className} />
    );
  }
  if (icon) {
    return (
      <Image
        src={`/app-icons/${icon}.png`}
        alt={title}
        width={96}
        height={96}
        unoptimized
        priority
        className={`${className} rounded-[22%]`}
      />
    );
  }
  return (
    <Image
      src={mark}
      alt={title}
      width={96}
      height={96}
      unoptimized
      // `priority` because this is in the navbar on every page, and
      // lazy-loading it flashes an empty box.
      priority
      className={className}
    />
  );
}
