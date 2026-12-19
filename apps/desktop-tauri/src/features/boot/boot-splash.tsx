import { RumikMark, Skeleton, useSidebarWidth } from "@rumik/web-ui";
import type { ReactNode } from "react";
import { ChromeTabBarSlot } from "@/features/tabs/window-chrome";
import styles from "./boot.module.css";

/**
 * The one frame for every wait with nothing to show yet: the Rumik mark centered on the theme
 * background. It never carries a spinner or the word "Loading": a wait that lasts says what it
 * waits for through `status` (for example "Reaching host…"), which rises in under the mark.
 */
export function BootSplash({ status }: { status?: ReactNode }) {
  return (
    <div
      className={styles.splash}
      data-boot="splash"
      role="status"
      aria-busy="true"
      aria-label="Opening Rumik"
    >
      <span className={styles.mark}>
        <RumikMark size={64} variant="full" />
      </span>
      {status === undefined || status === null ? null : <p className={styles.status}>{status}</p>}
    </div>
  );
}

/** A placeholder of a fixed size: the Skeleton fills a box that carries the real dimensions. */
function Block({ w, h, r }: { w: number | string; h: number; r?: string }) {
  return (
    <span
      className={styles.block}
      style={{ width: w, height: h, ...(r === undefined ? {} : { borderRadius: r }) }}
    >
      <Skeleton className={styles.fill} />
    </span>
  );
}

const CARDS_PER_COLUMN = [3, 2, 3];

/**
 * The signed-in shell before its data: the sidebar at its saved width, a tab bar in the window
 * strip, the issues header and toolbar, and three board columns of card placeholders. It is shown
 * only when a session is known (a remembered profile and a stored session), never to someone about
 * to see the sign-in form. The sizes are the real ones, so the shell fades in over the same boxes.
 */
export function AppShellSkeleton({ status }: { status?: ReactNode }) {
  const width = useSidebarWidth("workspace");
  return (
    <>
      {/* `present={false}`: a placeholder, not a real tab bar, so the strip keeps Settings. */}
      <ChromeTabBarSlot present={false}>
        <div className={styles.tabs} aria-hidden="true">
          <div className={styles.tab}>
            <Block w={14} h={14} r="4px" />
            <Block w={120} h={10} />
          </div>
        </div>
      </ChromeTabBarSlot>
      <div
        className={styles.shell}
        data-boot="skeleton"
        role="status"
        aria-busy="true"
        aria-label="Opening Rumik"
      >
        <div className={styles.side} style={{ width }} aria-hidden="true">
          <div className={styles.sideRow}>
            <Block w={20} h={20} r="6px" />
            <Block w={96} h={12} />
          </div>
          <div className={styles.sideGroup}>
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className={styles.sideRow}>
                <Block w={14} h={14} r="4px" />
                <Block w={80} h={10} />
              </div>
            ))}
          </div>
          <div className={styles.sideGroup}>
            {[0, 1].map((row) => (
              <div key={row} className={styles.sideRow}>
                <Block w={14} h={14} r="4px" />
                <Block w={64} h={10} />
              </div>
            ))}
          </div>
        </div>
        <div className={styles.main}>
          <div className={styles.header} aria-hidden="true">
            <Block w={160} h={14} />
          </div>
          <div className={styles.toolbar} aria-hidden="true">
            <Block w={56} h={20} />
            <Block w={56} h={20} />
            <Block w={80} h={20} />
          </div>
          <div className={styles.board} aria-hidden="true">
            {CARDS_PER_COLUMN.map((cards, column) => (
              <div key={column} className={styles.column}>
                <div className={styles.columnHead}>
                  <Block w={14} h={14} r="999px" />
                  <Block w={80} h={10} />
                </div>
                {Array.from({ length: cards }, (_, card) => (
                  <div key={card} className={styles.card}>
                    <Block w="75%" h={10} />
                    <Block w="33%" h={10} />
                  </div>
                ))}
              </div>
            ))}
          </div>
          {status === undefined || status === null ? null : (
            <p className={styles.shellStatus}>{status}</p>
          )}
        </div>
      </div>
    </>
  );
}
