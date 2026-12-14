import type { SVGProps } from "react";

export type RumikMarkProps = Omit<SVGProps<SVGSVGElement>, "width" | "height"> & {
  /** Edge length in px. */
  size?: number;
};

/**
 * The Rumik mark: a twelve-angled stone with a hairline seam. It draws with `currentColor`, so the
 * caller picks the ink; decorative unless the caller passes an `aria-label`.
 */
export function RumikMark({ size = 20, "aria-label": ariaLabel, ...props }: RumikMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      role={ariaLabel === undefined ? undefined : "img"}
      aria-hidden={ariaLabel === undefined ? true : undefined}
      aria-label={ariaLabel}
      {...props}
    >
      <polygon
        points="21.18,14.46 18.72,18.72 14.46,21.18 9.54,21.18 5.28,18.72 2.82,14.46 2.82,9.54 5.28,5.28 9.54,2.82 14.46,2.82 18.72,5.28 21.18,9.54"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinejoin="round"
      />
      <path
        d="M9.54 2.82 L12 12 L18.72 18.72"
        stroke="currentColor"
        strokeWidth={1}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={0.55}
      />
    </svg>
  );
}
