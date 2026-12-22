import * as stylex from "@stylexjs/stylex";

import { authStyles } from "./auth-screen-frame";

export const GOOGLE_BUTTON_LABEL = "Continue with Google";

export type GoogleButtonProps = {
  onClick: () => void;
  disabled?: boolean;
  /** Overrides the idle label, for example while the browser redirects to Google. */
  label?: string;
};

/** The shared outline "Continue with Google" button used by every auth card and the web sign-up form. */
export function GoogleButton({
  onClick,
  disabled = false,
  label = GOOGLE_BUTTON_LABEL,
}: GoogleButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      data-google-button=""
      onClick={() => onClick()}
      {...stylex.props(authStyles.outlineBtn, authStyles.buttonFull)}
    >
      {label}
    </button>
  );
}
