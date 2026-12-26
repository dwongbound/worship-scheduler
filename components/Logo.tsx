import Image from "next/image";
import classic from "@/assets/tw-logo-master.png";
import { APP_NAME } from "@/lib/brand";
import { DEFAULT_APP_ICON } from "@/lib/orgBranding";

// The mark: the "tw" disc, imported from the 3000px master (the repo's only
// copy) and resized by next/image, so the full-size file never reaches a
// browser. Transparent around the disc, so it sits on either theme.

// `icon` swaps in one of the built-in org icons instead (the navbar passes the
// current org's, so each org sees its own). Those are the same pictures as the
// iPhone app's home-screen icons, from public/app-icons; square, so the corner
// rounding is added here to match the tile.
export default function Logo({
  className = "h-9 w-9",
  title = APP_NAME,
  icon,
}: {
  className?: string;
  title?: string;
  icon?: string | null;
}) {
  // Only an org that picked an icon of its own gets one: the default (Classic
  // tw) and no icon at all are both the mark below.
  if (icon && icon !== DEFAULT_APP_ICON) {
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
      src={classic}
      alt={title}
      width={96}
      height={96}
      // `priority` because this is in the navbar on every page, and
      // lazy-loading it flashes an empty box.
      priority
      className={className}
    />
  );
}
