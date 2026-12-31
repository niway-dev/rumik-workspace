import * as stylex from "@stylexjs/stylex";
import { useTranslations } from "@rumik/i18n";
import { layers } from "@rumik/tokens/layers.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, OnboardingReplay, useKeyboardLayer } from "@rumik/web-ui";
import { useEffect, useRef, useState } from "react";
import { useServers } from "@/features/servers/servers-context";

const toast = stylex.create({
  notice: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: `color-mix(in oklab, ${v5.danger} 35%, transparent)`,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    bottom: "16px",
    boxShadow: v5.shadow,
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.label,
    gap: "12px",
    left: "50%",
    maxWidth: "min(32rem, calc(100vw - 32px))",
    padding: "10px 14px",
    position: "fixed",
    transform: "translateX(-50%)",
    zIndex: layers.toast,
  },
});

export type OnboardingReplayOverlayProps = {
  className?: string;
  host: string;
  onExit: () => void;
};

export default function OnboardingReplayOverlay({
  className,
  host,
  onExit,
}: OnboardingReplayOverlayProps) {
  const t = useTranslations("settingsDesktop.developer");
  const servers = useServers();
  const [notice, setNotice] = useState<string | null>(null);
  const screen = servers?.preSession.screen;
  const invite = servers?.pendingInvite;
  const opened = useRef({ screen, invite });
  // An invite or join link takes over the pre-session slot: close the replay so it is not trapped.
  useEffect(() => {
    if (screen !== opened.current.screen || invite !== opened.current.invite) onExit();
  }, [screen, invite, onExit]);
  const layer = useKeyboardLayer<HTMLDivElement>({ open: true, onEscape: onExit });
  return (
    <div
      className={className}
      role="dialog"
      aria-modal="true"
      aria-label={t("replayLabel")}
      data-onboarding-replay=""
      tabIndex={-1}
      {...layer}
    >
      {notice === null ? null : (
        <div role="alert" {...stylex.props(toast.notice)}>
          <span>{notice}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => setNotice(null)}>
            {t("dismiss")}
          </Button>
        </div>
      )}
      <OnboardingReplay app="desktop" host={host} onNotify={setNotice} onExit={onExit} />
    </div>
  );
}
