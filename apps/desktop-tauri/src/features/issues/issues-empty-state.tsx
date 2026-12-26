import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@rumik/web-ui";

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
            No teams yet
          </EmptyTitle>
          <EmptyDescription>
            You are not in any team yet. Open Workspace &amp; Teams to join or create one, or manage
            your Agents.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
            <Button type="button" onClick={onOpenWorkspace}>
              Open Workspace &amp; Teams
            </Button>
            <Button type="button" variant="outline" onClick={onOpenAgents}>
              Open Agents
            </Button>
          </div>
        </EmptyContent>
      </Empty>
    </div>
  );
}
