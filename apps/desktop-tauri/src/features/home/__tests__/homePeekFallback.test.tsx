import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DesktopHomeScreen } from "../desktop-home-screen";
import { ROWS, renderShell, row, seedStore } from "@/features/issues/__tests__/harness";

vi.mock("@/features/issues/issue-overlays", () => ({
  IssueOverlays: (props: { peek?: { issueId: string } | null }) => (
    <div>Peek of {props.peek?.issueId}</div>
  ),
}));

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];

describe("DesktopHomeScreen peek fallback", () => {
  it("opens an inbox issue with its team when the same issue id was already in the location", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("notifications", "n1", USER_SCOPE, {
          workspaceId: "w1",
          recipientMemberId: "m1",
          actorMemberId: "m2",
          kind: "assigned",
          bucket: "waiting",
          issueId: "missing",
          teamId: "t1",
          issueKey: "RUM-9",
          issueTitle: "Not on this device",
          createdAt: 1,
          updatedAt: 1,
        }),
      ],
    });
    const onPeekChange = vi.fn();
    await renderShell({
      store,
      ui: (
        <DesktopHomeScreen
          actions={{
            openTeam: vi.fn(),
            openDoc: vi.fn(),
            openDocs: vi.fn(),
            openIssues: vi.fn(),
            openInbox: vi.fn(),
            openNotes: vi.fn(),
            openSprints: vi.fn(),
            openCalendar: vi.fn(),
            openThisWeek: vi.fn(),
            openNote: vi.fn(),
            openStagedChanges: vi.fn(),
            openPin: vi.fn(),
            unpinPin: vi.fn(),
            openNewMenu: vi.fn(),
            newDoc: vi.fn(),
            toggleRecord: vi.fn(),
            openGettingStarted: vi.fn(),
            openTrash: vi.fn(),
          }}
          teams={[{ id: "t1", label: "Engineering" }]}
          pins={[]}
          newIssueRequest={null}
          resetToken={0}
          draftState={{
            mode: false,
            busy: false,
            message: null,
            setMode: vi.fn(),
            setBusy: vi.fn(),
            setMessage: vi.fn(),
          }}
          peekIssueId="missing"
          onPeekChange={onPeekChange}
        />
      ),
    });
    expect(screen.queryByText("Peek of missing")).toBeNull();
    await user.click(await screen.findByRole("button", { name: /Grace Hopper assigned you/ }));
    await waitFor(() => expect(screen.getByText("Peek of missing")).toBeInTheDocument());
    expect(onPeekChange).not.toHaveBeenCalled();
  });
});
