import * as stylex from "@stylexjs/stylex";
import { env } from "@/env/client";
import { controlStyles } from "@/components/auth-shell";
import { useCloudIdentity } from "@/components/auth/use-deployment-identity";

/** An https link only: the value comes from a build-time variable, but a bad one must not render. */
export function safeWaitlistUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const styles = stylex.create({
  link: {
    color: "inherit",
    textDecoration: "underline",
    textUnderlineOffset: "2px",
  },
});

/**
 * Shown on the sign-up screen of a deployment with `SIGNUP_INVITE_ONLY` on, so a person learns
 * before filling the form that it needs an invitation. It says nothing about any account or
 * allowlist entry; the optional "Request access" link comes from `VITE_WAITLIST_URL`.
 */
export function InviteOnlyNotice() {
  const { identity, isLoading } = useCloudIdentity();
  if (isLoading || identity.signup !== "invite-only") return null;
  const waitlistUrl = safeWaitlistUrl(env.VITE_WAITLIST_URL);
  return (
    <p role="status" {...stylex.props(controlStyles.notice)}>
      <strong {...stylex.props(controlStyles.noticeTitle)}>Sign-up is invite-only right now</strong>
      Use the email your invitation was sent to.
      {waitlistUrl === undefined ? null : (
        <>
          {" "}
          No invitation yet?{" "}
          <a href={waitlistUrl} rel="noopener noreferrer" {...stylex.props(styles.link)}>
            Request access
          </a>
        </>
      )}
    </p>
  );
}
