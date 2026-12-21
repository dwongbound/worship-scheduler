import Image from "next/image";
import ink from "@/assets/rotaly/rotaly-wordmark-ink.svg";
import white from "@/assets/rotaly/rotaly-wordmark-white.svg";

// The word "rotaly" with the wheel for its o, outlined from Bricolage
// Grotesque (assets/rotaly), so no font is loaded for it. Ink on light, white
// on dark: two images and the theme shows one. Size it by HEIGHT
// (`className="h-7 w-auto"`); the width follows the artwork.

export default function Wordmark({
  className = "h-7 w-auto",
  title = "Rotaly",
}: {
  className?: string;
  title?: string;
}) {
  const common = { width: 278, height: 100, unoptimized: true, priority: true } as const;
  return (
    <>
      <Image src={ink} alt={title} {...common} className={`${className} dark:hidden`} />
      <Image src={white} alt={title} {...common} className={`${className} hidden dark:block`} />
    </>
  );
}
