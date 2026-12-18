import * as stylex from "@stylexjs/stylex";
import { RotateCcw } from "lucide-react";
import { memo, useState } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import cuscoAnimatedRaw from "../../assets/rumik-cusco-animado.svg?raw";

const styles = stylex.create({
  figure: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    margin: 0,
    minWidth: 0,
    width: "100%",
  },
  scene: {
    aspectRatio: "1",
    isolation: "isolate",
    maxWidth: {
      default: "520px",
      "@media (max-width: 900px)": "400px",
    },
    position: "relative",
    width: "100%",
  },
  svgHost: {
    height: "100%",
    inset: 0,
    position: "absolute",
    width: "100%",
  },
  caption: {
    display: "flex",
    justifyContent: "center",
  },
  replayBtn: {
    alignItems: "center",
    backgroundColor: {
      ":hover": v5.hov,
      default: v5.bg,
    },
    borderColor: {
      ":hover": v5.line2,
      default: v5.line,
    },
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: {
      ":hover": v5.ink,
      default: v5.ink3,
    },
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    gap: "6px",
    height: "30px",
    outlineColor: {
      ":focus-visible": v5Accent.acc,
      default: "transparent",
    },
    outlineOffset: "2px",
    outlineStyle: {
      ":focus-visible": "solid",
      default: "none",
    },
    outlineWidth: "2px",
    paddingInline: "11px",
  },
});

function prepareCuscoSvg(raw: string, paper: boolean): string {
  // Remove opaque dark backdrop rect so the stones float seamlessly over the Andean contours,
  // and size the SVG responsively to its container.
  let svg = raw
    .replace('width="900" height="900"', 'width="100%" height="100%"')
    .replace('<rect width="600" height="600" fill="#0a0a09"/>', "");

  if (!paper) return svg;

  // Adapt SMIL gradient & extrusion colors for Technical Paper (light theme)
  svg = svg
    .replaceAll("#e6e6e3", "#181816")
    .replaceAll("#767672", "#b7b5ad")
    .replaceAll("#333331", "#78766e")
    .replaceAll("#fffef9", "#3d3d39")
    .replaceAll("#ccc9bd", "#181816")
    .replaceAll("#272725", "#9f9d95")
    .replaceAll("#89857c", "#52514c");

  return svg;
}

const OBSIDIAN_CUSCO_SVG = prepareCuscoSvg(cuscoAnimatedRaw, false);
const PAPER_CUSCO_SVG = prepareCuscoSvg(cuscoAnimatedRaw, true);

type StoneHeroStageProps = {
  paper: boolean;
};

/**
 * Hero stage embedding the official `Rumik-Cusco-Animado.svg` SMIL animation.
 * Autoplays once on load (respects `prefers-reduced-motion` via the SVG's CSS),
 * stays memoized so unrelated page clicks never restart it, and offers a single Replay trigger.
 */
export const StoneHeroStage = memo(function StoneHeroStage({ paper }: StoneHeroStageProps) {
  const [runKey, setRunKey] = useState(0);

  return (
    <figure
      aria-label="The twelve-angled stone of Cusco assembles into the Rumik mark"
      {...stylex.props(styles.figure)}
    >
      <div aria-hidden="true" {...stylex.props(styles.scene)}>
        <div
          key={`${paper ? "paper" : "obsidian"}-${runKey}`}
          {...stylex.props(styles.svgHost)}
          // Trusted local build-time SVG asset (`src/assets/rumik-cusco-animado.svg`)
          dangerouslySetInnerHTML={{
            __html: paper ? PAPER_CUSCO_SVG : OBSIDIAN_CUSCO_SVG,
          }}
        />
      </div>

      <figcaption {...stylex.props(styles.caption)}>
        <button
          type="button"
          onClick={() => setRunKey((count) => count + 1)}
          aria-label="Replay stone animation"
          {...stylex.props(styles.replayBtn)}
        >
          <RotateCcw size={12} aria-hidden />
          <span>Replay</span>
        </button>
      </figcaption>
    </figure>
  );
});
