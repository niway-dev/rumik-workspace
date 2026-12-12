import { useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { AccountGate } from "@/features/account/account-gate";
import { DesktopShell } from "@/features/issues/desktop-shell";
import { DesktopTabsProvider } from "@/features/tabs/desktop-tabs-provider";
import { authClient } from "@/lib/auth-client";
import { convexClient } from "@/lib/convex";
import { SettingsPage } from "@/features/settings/settings-page";
import styles from "./app.module.css";

const TABS = ["issues", "settings"] as const;
type Tab = (typeof TABS)[number];

/**
 * A two-tab shell. Local state is enough here — a router would earn its place
 * once the app has deep links or more than a handful of screens.
 */
export function App() {
  const [tab, setTab] = useState<Tab>("issues");
  const t = useTranslations();

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <h1 className={styles.brand}>{t("common.appName")}</h1>
        <nav className={styles.nav}>
          {TABS.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={[styles.tab, candidate === tab && styles.tabActive]
                .filter(Boolean)
                .join(" ")}
              aria-current={candidate === tab ? "page" : undefined}
              onClick={() => setTab(candidate)}
            >
              {candidate === "issues" ? "Issues" : t("settings.title")}
            </button>
          ))}
        </nav>
      </header>

      <main className={tab === "issues" ? styles.mainFull : styles.main}>
        {/*
          The signed-in area is hidden, not unmounted, while this app's own Settings tab shows:
          leaving it must not stop the sync engine or close the replica. Inside it, only the
          active desktop tab mounts a screen. The header tabs go away with the tab bar.
        */}
        <div hidden={tab !== "issues"} className={styles.issues}>
          <AccountGate authClient={authClient} convexClient={convexClient}>
            <DesktopTabsProvider>
              <DesktopShell />
            </DesktopTabsProvider>
          </AccountGate>
        </div>
        {tab === "settings" ? (
          <div className={styles.content}>
            <SettingsPage />
          </div>
        ) : null}
      </main>
    </div>
  );
}
