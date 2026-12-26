import { ImageResponse } from "next/og";
import { BRAND_ICON_FILE, BRAND_MARK_BG, brandMarkDataUri } from "@/lib/brandMark";

// iOS home-screen icon, from the same single mark as the favicon.
//
// The one derivative that is NOT transparent: the full-bleed square, since
// Apple rounds the corners itself and composites transparency onto black.
// 180px is the size iOS asks for.

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default async function AppleIcon() {
  const src = await brandMarkDataUri(BRAND_ICON_FILE);
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          background: BRAND_MARK_BG,
        }}
      >
        <img
          src={src}
          width={size.width}
          height={size.height}
          alt=""
          style={{ width: "100%", height: "100%" }}
        />
      </div>
    ),
    size
  );
}
