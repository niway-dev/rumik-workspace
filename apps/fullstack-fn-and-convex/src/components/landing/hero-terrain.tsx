import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  terrain: {
    bottom: 0,
    color: v5.ink,
    height: "100%",
    left: 0,
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    width: "100%",
  },
  heroMask: {
    maskImage: {
      default:
        "linear-gradient(0deg, #000, transparent 66%), linear-gradient(90deg, #000, transparent 20%, transparent 68%, #000)",
      "@media (max-width: 760px)": "linear-gradient(0deg, #000, transparent 68%)",
    },
    opacity: {
      default: 0.82,
      "@media (max-width: 760px)": 0.45,
    },
  },
  panelMask: {
    maskImage: "linear-gradient(0deg, #000 0%, transparent 72%)",
    opacity: 0.55,
  },
});

type ContourPath = {
  d: string;
  opacity: number;
};

/**
 * Exact cartographic Andean ridge contour generator from `Rumik-Fit`:
 * 2 mirrored ridges × 54 elevation lines with major contours every 6th step.
 */
const CONTOUR_PATHS: readonly ContourPath[] = (() => {
  const paths: ContourPath[] = [];
  for (let side = 0; side < 2; side += 1) {
    for (let i = 0; i < 54; i += 1) {
      let d = "";
      for (let x = -5; x < 600; x += 3) {
        const y =
          208 +
          side * 53 +
          i * 8 +
          x * 0.48 +
          53 * Math.sin(x / 94 + i * 0.066 + side * 3) +
          19 * Math.sin(x / 43 - i * 0.09) +
          5 * Math.sin(x / 18 + i * 0.14) +
          2 * Math.sin(x / 7 + i * 0.12);
        const px = side ? 1440 - x : x;
        d += `${x < 0 ? "M" : "L"}${px} ${y.toFixed(1)}`;
      }
      paths.push({
        d,
        opacity: i % 6 ? 0.22 : 0.45,
      });
    }
  }
  return paths;
})();

type HeroTerrainProps = {
  variant?: "hero" | "panel";
};

/** Topographic Andean contour backdrop framing the hero and auth identity panel. */
export function HeroTerrain({ variant = "hero" }: HeroTerrainProps) {
  return (
    <svg
      viewBox="0 0 1440 600"
      preserveAspectRatio="none"
      fill="none"
      stroke="currentColor"
      strokeWidth={0.8}
      aria-hidden="true"
      {...stylex.props(styles.terrain, variant === "panel" ? styles.panelMask : styles.heroMask)}
    >
      {CONTOUR_PATHS.map((contour, index) => (
        <path key={index} d={contour.d} opacity={contour.opacity} />
      ))}
    </svg>
  );
}
