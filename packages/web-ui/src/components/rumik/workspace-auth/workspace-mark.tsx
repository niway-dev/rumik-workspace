import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { isSameOriginLogoUrl, sanitizeLogoUrl } from "@rumik/domain/deployment";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  mark: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: typeScale.small,
    fontWeight: 600,
    height: "36px",
    justifyContent: "center",
    overflow: "hidden",
    width: "36px",
  },
  size24: {
    borderRadius: radii.control,
    fontSize: typeScale.caption,
    height: "24px",
    width: "24px",
  },
  size30: { borderRadius: radii.control, fontSize: typeScale.small, height: "30px", width: "30px" },
  size52: { borderRadius: radii.dialog, fontSize: "17px", height: "52px", width: "52px" },
  image: { display: "block", height: "100%", objectFit: "cover", width: "100%" },
});

export type WorkspaceMarkSize = 24 | 30 | 36 | 52;

export type WorkspaceMarkProps = {
  name: string;
  logoUrl?: string | null;
  deploymentOrigin: string;
  size?: WorkspaceMarkSize;
};

/**
 * Workspace mark: a same-origin validated logo when one loads cleanly, otherwise the uppercase
 * first character of the workspace name. Never sets `<img src>` for a cross-origin URL.
 */
export function WorkspaceMark({
  name,
  logoUrl = null,
  deploymentOrigin,
  size = 36,
}: WorkspaceMarkProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const sameOrigin = logoUrl !== null && isSameOriginLogoUrl(logoUrl, deploymentOrigin);
  const safeSrc = sameOrigin ? sanitizeLogoUrl(logoUrl, deploymentOrigin) : null;
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  const sizeStyle =
    size === 52 ? styles.size52 : size === 30 ? styles.size30 : size === 24 ? styles.size24 : null;
  return (
    <span {...stylex.props(styles.mark, sizeStyle)} aria-hidden="true" data-workspace-mark="">
      {safeSrc !== null && failedSrc !== safeSrc ? (
        <img
          src={safeSrc}
          alt=""
          {...stylex.props(styles.image)}
          onError={() => setFailedSrc(safeSrc)}
        />
      ) : (
        initial
      )}
    </span>
  );
}
