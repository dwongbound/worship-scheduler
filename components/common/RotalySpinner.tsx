// The loading spinner: the wheel that stands for the "o" in the Rotaly
// wordmark, turning in quarter steps with a short rest after each, so its
// amber quarter visits every corner. The iPhone app's RotalySpinner is the
// same thing (ios/App/RotalyLaunch.swift).
//
// `look="brand"` is the logo's own ink and amber (white and amber on dark),
// for a full-screen loader. That one is big enough to show soft edges, so it
// is drawn oversized and scaled back down (`.wheel-sharp`, app/globals.css),
// and each turn runs a touch past its corner and clicks back. Pass `accent`
// (an org's colour) and the amber quarter wears that instead (Dylan
// 2026-12-21: "their emphasis color"), lightened on a dark page the way the
// site's accent is. `look="tint"` draws it in the text colour around it
// (`currentColor`) with one quarter solid and the rest faint, for a spinner
// inside a button, a row or a badge.
//
// Size it with `className` (`h-5 w-5`). It stays still for someone who asked
// for less motion, and when `spinning` is false (the pull-to-refresh mark
// turns it by hand until the refresh starts).

import type { CSSProperties } from "react";
import { wheelAccent } from "@/lib/webAccent";

// The wheel's four quarters, copied from assets/rotaly/rotaly-mark.svg in its
// order: top left, top right (the amber one), bottom left, bottom right.
// tests/unit/rotalySpinner.test.ts fails if the artwork and this drift apart.
export const WHEEL_QUARTERS = [
  "M 971 255.431 C 905.386 263.061, 796.371 294.693, 711.500 330.729 C 515.776 413.831, 363.640 551.239, 262.787 736 C 208.873 834.770, 167.539 958.608, 150.323 1072.947 C 147.184 1093.789, 146.466 1126.818, 148.865 1140 C 157.833 1189.293, 187.275 1213.247, 249.279 1221.694 C 264.399 1223.754, 619.339 1224.968, 651.279 1223.069 C 701.365 1220.091, 729.217 1210.793, 751.844 1189.500 C 775.402 1167.331, 784.160 1147.867, 802.015 1078.009 C 824.164 991.348, 842.667 945.729, 876.446 894.500 C 908.211 846.325, 937.420 818.383, 999.500 776.785 C 1036.369 752.080, 1044.948 745.665, 1056.776 733.962 C 1082.253 708.750, 1095.238 681.906, 1100.049 644.500 C 1100.615 640.100, 1101.569 633.350, 1102.168 629.500 C 1105.143 610.399, 1104.212 378.142, 1101.052 351 C 1094.921 298.334, 1070.349 266.582, 1028.223 256.895 C 1016.794 254.267, 987.466 253.517, 971 255.431",
  "M 1437.500 254.656 C 1407.911 258.174, 1391.703 265.006, 1376.445 280.390 C 1362.329 294.622, 1355.903 307.918, 1349.083 337 C 1347.477 343.850, 1345.954 358.717, 1344.985 377 C 1343.830 398.816, 1343.838 597.335, 1344.995 621 C 1346.358 648.871, 1347.430 657.744, 1351.637 676 C 1358.050 703.826, 1373.662 730.779, 1395.697 752.066 C 1407.228 763.205, 1413.254 768.138, 1442 789.973 C 1490.150 826.546, 1516.044 851.546, 1543.015 887.500 C 1583.004 940.807, 1608.815 995.276, 1635.144 1081.923 C 1653.350 1141.838, 1663.290 1163.339, 1682.056 1183.401 C 1705.319 1208.269, 1735.426 1219.566, 1787.483 1222.958 C 1808.618 1224.336, 2160.951 1224.361, 2181 1222.986 C 2226.664 1219.855, 2251.339 1211.672, 2271.232 1193.059 C 2305.765 1160.749, 2308.703 1115.108, 2283.398 1004 C 2212.959 694.706, 2023.464 459.328, 1746 336.478 C 1635.772 287.673, 1488.446 248.599, 1437.500 254.656",
  "M 265 1465.105 C 189.308 1470.275, 154.522 1498.430, 148.838 1559.122 C 143.731 1613.650, 177.467 1754.108, 220.505 1857.500 C 288.241 2020.227, 398.727 2160.341, 537.218 2259.146 C 645.505 2336.401, 781.197 2394.119, 928.198 2425.452 C 993.525 2439.377, 1035.113 2436.552, 1061.965 2416.367 C 1068.658 2411.336, 1080.930 2398.458, 1083.050 2394.240 C 1083.808 2392.733, 1085.160 2390.375, 1086.055 2389 C 1089.038 2384.417, 1094.282 2370.611, 1096.692 2361 C 1103.319 2334.570, 1104.260 2310.710, 1103.698 2183.500 C 1103.219 2074.982, 1102.770 2063.681, 1098.141 2043.500 C 1097.637 2041.300, 1096.682 2037.025, 1096.020 2034 C 1092.178 2016.455, 1082.247 1995.077, 1071.038 1980.221 C 1056.937 1961.533, 1043.981 1949.809, 1005 1920.461 C 929.503 1863.622, 889.650 1816.350, 852.438 1739.500 C 832.297 1697.906, 823.707 1672.948, 800.979 1590 C 788.544 1544.614, 778.409 1523.013, 760.828 1504.421 C 739.542 1481.912, 714.169 1471.023, 671 1465.871 C 658.523 1464.382, 285.878 1463.679, 265 1465.105",
  "M 1802 1464.646 C 1749.159 1467.648, 1721.645 1476.934, 1697.829 1499.806 C 1675.004 1521.725, 1665.559 1544.302, 1650.472 1613 C 1625.801 1725.338, 1592.973 1798.891, 1540.454 1859.500 C 1515.912 1887.822, 1495.131 1905.115, 1447 1937.263 C 1404.862 1965.408, 1394.672 1973.463, 1381.549 1989 C 1368.085 2004.942, 1361.841 2016.258, 1353.964 2039 C 1353.487 2040.375, 1352.379 2044.650, 1351.501 2048.500 C 1350.623 2052.350, 1349.685 2056.400, 1349.417 2057.500 C 1349.149 2058.600, 1347.988 2066.700, 1346.836 2075.500 C 1344.868 2090.545, 1344.717 2097.319, 1344.292 2189 C 1343.835 2287.723, 1344.424 2315.845, 1347.432 2339 C 1357.112 2413.504, 1402.422 2442.969, 1487.500 2430.084 C 1574.315 2416.937, 1693.909 2378.325, 1786.660 2333.498 C 2025.409 2218.109, 2196.875 2006.508, 2270.916 1735.891 C 2299.307 1632.119, 2306.760 1566.188, 2294.189 1530 C 2280.933 1491.841, 2251.592 1472.865, 2195 1465.852 C 2186.389 1464.785, 1819.379 1463.659, 1802 1464.646",
];

/** Which of WHEEL_QUARTERS is the amber one. */
export const AMBER_QUARTER = 1;

export default function RotalySpinner({
  className = "h-5 w-5",
  look = "tint",
  spinning = true,
  accent,
  style,
}: {
  className?: string;
  look?: "brand" | "tint";
  spinning?: boolean;
  accent?: string | null;
  style?: CSSProperties;
}) {
  // The org's colour as two variables the lit quarter reads, one per theme
  // (a class can pick by theme; an inline colour can't).
  const tint = look === "brand" ? wheelAccent(accent) : null;
  const tintVars = tint
    ? ({ "--wheel-accent": tint.light, "--wheel-accent-dark": tint.dark } as CSSProperties)
    : undefined;

  // A quarter's colour: the brand's two, or the text colour with one solid.
  function quarterClass(index: number): string {
    const lit = index === AMBER_QUARTER;
    if (look === "brand") {
      if (!lit) return "fill-[#12181F] dark:fill-white";
      // Amber unless the variables above name an org's colour.
      return "fill-[var(--wheel-accent,#F2A93B)] dark:fill-[var(--wheel-accent-dark,#F2A93B)]";
    }
    return lit ? "fill-current" : "fill-current opacity-30";
  }

  const svg = (motion: string) => (
    <svg
      // A square around the wheel's middle, so it turns on the spot.
      viewBox="26.6 -543.5 560 560"
      aria-hidden
      className={motion}
      style={look === "brand" ? tintVars : style}
    >
      {/* The artwork is drawn four times larger and shifted; same numbers as
          the source file's own group. */}
      <g transform="translate(0 -600) scale(0.25)">
        {WHEEL_QUARTERS.map((d, index) => (
          <path key={index} d={d} className={quarterClass(index)} />
        ))}
      </g>
    </svg>
  );

  if (look === "brand") {
    // The box keeps the size asked for; the oversized drawing turns inside it.
    return (
      <span className={`relative block ${className}`} style={style}>
        {svg(`wheel-sharp ${spinning ? "motion-safe:animate-wheel-click" : ""}`)}
      </span>
    );
  }
  return svg(`${className} ${spinning ? "motion-safe:animate-wheel" : ""}`);
}
