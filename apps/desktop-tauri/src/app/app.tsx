import { useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { AccountGate } from "@/features/account/account-gate";
import { DesktopShell } from "@/features/issues/desktop-shell";
import { authClient } from "@/lib/auth-client";
import { convexClient } from "@/lib/convex";
import { SettingsPage } from "@/features/settings/settings-page";
import { TodosPage } from "@/features/todos/todos-page";
import styles from "./app.module.css";

const TABS = ["issues", "todos", "settings"] as const;
type Tab = (typeof TABS)[number];

/**
 * A three-tab shell. Local state is enough here — a router would earn its place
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
              {candidate === "issues"
                ? "Issues"
                : candidate === "todos"
                  ? t("nav.todos")
                  : t("settings.title")}
            </button>
          ))}
        </nav>
      </header>

      <main className={tab === "issues" ? styles.mainFull : styles.main}>
        {/* Hidden, not unmounted: leaving the tab must not stop the sync engine or close the replica. */}
        <div hidden={tab !== "issues"} className={styles.issues}>
          <AccountGate authClient={authClient} convexClient={convexClient}>
            <DesktopShell />
          </AccountGate>
        </div>
        {tab === "todos" ? (
          <div className={styles.content}>
            <TodosPage />
          </div>
        ) : tab === "settings" ? (
          <div className={styles.content}>
            <SettingsPage />
          </div>
        ) : null}
      </main>
    </div>
  );
}
