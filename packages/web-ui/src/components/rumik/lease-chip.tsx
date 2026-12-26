import * as stylex from "@stylexjs/stylex";
import { Bot } from "lucide-react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useEffect, useState, type MouseEvent } from "react";
import { Chip } from "./chip";
import { useUiCopy } from "../../lib/copy/context";
import { ISSUES_COPY } from "../../lib/copy/issues";
import type { Localized } from "../../lib/copy/messages";

/** The server's `validateRunUrl` limits (`convex/model/leases.ts`): the client applies them again. */
const MAX_RUN_URL_LENGTH = 2048;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * True when `value` is an absolute `https:` URL, or `http:` on `localhost` or `127.0.0.1`, of at
 * most 2048 characters and with no credentials (`https://ci.example.com@evil.example/` reads as one
 * host and opens another). A run URL is written by an agent and shown to every team reader, so the
 * web checks it again before it becomes a link: `javascript:`, `data:`, `file:` and `tauri:` never do.
 */
export function isSafeRunUrl(value: string | undefined): value is string {
  if (value === undefined || value.length === 0 || value.length > MAX_RUN_URL_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== "" || url.password !== "") return false;
  return url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname));
}

/** "12m left", "<1m left", "1h 5m left"; `null` once the lease has ended. */
export function formatLeaseTimeLeft(
  expiresAt: number,
  now: number,
  copy: Localized<typeof ISSUES_COPY.lease> = ISSUES_COPY.lease,
): string | null {
  const ms = expiresAt - now;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 60_000) return copy.minutesLeft({ minutes: "<1" });
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return copy.minutesLeft({ minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? copy.hoursLeft({ hours }) : copy.hoursMinutesLeft({ hours, minutes: rest });
}

const TICK_MS = 15_000;

/** The current time, refreshed so "time left" counts down and the chip disappears at expiry. */
function useNow(override: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (override !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [override]);
  return override ?? now;
}

const styles = stylex.create({
  // No `minWidth: 0`: in a narrow row the title shrinks, not this, or the chip covers the avatar.
  wrap: { alignItems: "center", display: "inline-flex", flexWrap: "wrap", gap: "6px" },
  name: { maxWidth: "140px", overflow: "hidden", textOverflow: "ellipsis" },
  time: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  link: {
    color: { ":hover": v5.ink, default: v5.ink2 },
    textDecorationLine: "underline",
    textUnderlineOffset: "2px",
  },
  copy: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: { ":hover": v5.ink, default: v5.ink2 },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    padding: 0,
    textDecorationLine: "underline",
    textUnderlineOffset: "2px",
  },
  url: {
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    minWidth: 0,
    overflowWrap: "anywhere",
    userSelect: "all",
  },
});

export type LeaseChipProps = {
  agentName: string;
  /** The server's `expiresAt`, in milliseconds. A chip whose time has passed renders nothing. */
  expiresAt: number;
  /** The agent-supplied run URL. It is never trusted: see `runUrlMode`. */
  runUrl?: string;
  /**
   * `link`: a safe URL becomes an anchor that opens in a new tab (the web). `text`: the URL is only
   * ever text with a Copy button, never a link (the desktop app cannot open a browser, and
   * `tauri:` or `file:` links are not for it to follow).
   */
  runUrlMode: "link" | "text";
  /** Peek: also show the whole run URL as selectable text beside the chip. */
  expanded?: boolean;
  /** Test seam: a fixed clock that stops the ticking. */
  now?: number;
};

/**
 * The lease chip: which agent holds the issue, how long is left on its lease, and where the run is.
 * The same component draws it on the web board, list and peek and on the desktop's, from the
 * replica's `issueLease` rows. It hides itself when the lease has ended on the reader's clock; the
 * server's scheduled expiry removes the row's holder for everyone else.
 */
export function LeaseChip({
  agentName,
  expiresAt,
  runUrl,
  runUrlMode,
  expanded = false,
  now,
}: LeaseChipProps) {
  const current = useNow(now);
  const copy = useUiCopy().issues.lease;
  const timeLeft = formatLeaseTimeLeft(expiresAt, current, copy);
  if (timeLeft === null) return null;
  const safe = isSafeRunUrl(runUrl) ? runUrl : undefined;
  const stop = (event: MouseEvent) => event.stopPropagation();

  return (
    <span {...stylex.props(styles.wrap)}>
      <Chip tone="agent" icon={<Bot size={12} aria-hidden />}>
        <span title={copy.leasedBy({ agent: agentName })} {...stylex.props(styles.name)}>
          {agentName}
        </span>
        <span {...stylex.props(styles.time)}>{timeLeft}</span>
        {safe !== undefined && runUrlMode === "link" ? (
          <a
            href={safe}
            target="_blank"
            rel="noopener noreferrer"
            onClick={stop}
            {...stylex.props(styles.link)}
          >
            {copy.run}
          </a>
        ) : null}
        {safe !== undefined && runUrlMode === "text" ? (
          <button
            type="button"
            title={safe}
            onClick={(event) => {
              stop(event);
              void navigator.clipboard?.writeText(safe);
            }}
            {...stylex.props(styles.copy)}
          >
            {copy.copyRunUrl}
          </button>
        ) : null}
      </Chip>
      {expanded && safe !== undefined ? <span {...stylex.props(styles.url)}>{safe}</span> : null}
    </span>
  );
}
