import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@rumik/web-ui";
import { useTranslations } from "@rumik/i18n";

/**
 * The desktop Issues canvas when the member has no teams: the rail button and `G I` land here
 * instead of doing nothing, and the panel still lists its Agents row beside this next step.
 */
export function IssuesEmptyState({
  onOpenWorkspace,
  onOpenAgents,
}: {
  onOpenWorkspace: () => void;
  onOpenAgents: () => void;
}) {
  const t = useTranslations("issuesScreen");
  return (
    <div
      style={{
        alignItems: "center",
        display: "flex",
        flex: "1 1 0",
        justifyContent: "center",
        minHeight: 0,
        padding: 24,
      }}
    >
      <Empty>
        <EmptyHeader>
          <EmptyTitle role="heading" aria-level={2}>
            {t("noTeamsTitle")}
          </EmptyTitle>
          <EmptyDescription>{t("noTeamsBody")}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
            <Button type="button" onClick={onOpenWorkspace}>
              {t("openWorkspace")}
            </Button>
            <Button type="button" variant="outline" onClick={onOpenAgents}>
              {t("openAgents")}
            </Button>
          </div>
        </EmptyContent>
      </Empty>
    </div>
  );
}
