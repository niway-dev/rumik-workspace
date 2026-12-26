import { render, screen } from "@testing-library/react";
import { cloneElement, useState, type ReactNode } from "react";
import { beforeAll, describe, it } from "vitest";
import { expectOverlayContract, type OverlayContract } from "../../../testing";
import { DropdownMenuItem } from "../../ui/dropdown-menu";
import { AgentHandoffDialog } from "../agent-handoff-dialog";
import { ChipPicker } from "../chip-picker";
import { ChoiceMenu } from "../choice-menu";
import { CommandMenu } from "../command-menu";
import { CommentComposer } from "../comment-composer";
import { DatePicker } from "../date-picker";
import { MembersSettings } from "../directory/members-settings";
import { DiscardConfirm } from "../discard-confirm";
import { DocDeleteDialog } from "../docs/doc-delete-dialog";
import { DocEditModeMenu } from "../docs/doc-edit-mode-menu";
import { DocScopeChip } from "../docs/doc-scope-chip";
import { DocSharePopover } from "../docs/doc-share-popover";
import { DocSplitDialog } from "../docs/doc-split-dialog";
import { DocStatusChip } from "../docs/doc-status-chip";
import { DocsExplorerHeader } from "../docs/docs-explorer-header";
import { DocumentChoiceDialog } from "../docs/document-choice-dialog";
import { MarkdownPasteTarget } from "../docs/editor-paste-markdown-command";
import { EditorUrlLinkDialog } from "../docs/editor-url-link-dialog";
import { MarkdownImportDialog } from "../docs/markdown-import-dialog";
import { NewFolderDialog } from "../docs/new-folder-dialog";
import { IssueActionsMenu } from "../issue-actions-menu";
import { LeaseConfirm } from "../issue-board/lease-confirm";
import { MoveMenu } from "../issue-board/move-menu";
import type { BoardMove } from "../issue-board/board-model";
import { ActiveFilterChips } from "../issues-toolbar/active-filter-chips";
import { DisplayMenu } from "../issues-toolbar/display-menu";
import { FilterMenu } from "../issues-toolbar/filter-menu";
import { ViewActions } from "../issues-toolbar/view-actions";
import { NewIssueDialog } from "../new-issue-dialog";
import { NoteToolbar } from "../notes/note-toolbar";
import { DEFAULT_RECORDING_LABELS } from "../notes/recording-block-context";
import { MoreMenu } from "../notes/recording-more-menu";
import { PromptViewer } from "../onboarding/prompt-viewer";
import { TimeZoneField } from "../onboarding/time-zone-field";
import { TrashView } from "../trash/trash-view";
import { Rail } from "../rail";
import { RejectedDrawer } from "../rejected-drawer";
import { RowAnchoredMenu, RowContextMenu, RowPropertyMenuButton } from "../row-menu";
import { RumikSidebarSwitcher } from "../sidebar";
import { SprintCloseDialog } from "../sprint-close-dialog";
import { WorkspaceSwitcher } from "../workspace-switcher";
import { WorkspaceChooserCard } from "../workspace-auth/workspace-chooser-card";

/*
 * Every overlay of web-ui against the one keyboard contract. A new overlay adds a row here.
 */

const noop = () => {};
const done = async () => {};

beforeAll(() => {
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

function Opener({
  children,
}: {
  children(open: boolean, setOpen: (o: boolean) => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      {children(open, setOpen)}
    </>
  );
}

function AnchoredMenuOpener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button id="anchored-menu-anchor" type="button" onClick={() => setOpen(true)}>
        Opener
      </button>
      {open ? (
        <RowAnchoredMenu
          label="Priority"
          anchor={() => document.getElementById("anchored-menu-anchor")}
          entry={{
            kind: "choice",
            id: "priority",
            label: "Priority",
            value: "2",
            options: [
              { value: "1", label: "Urgent" },
              { value: "2", label: "High" },
            ],
            onPick: noop,
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

const button = (name: string | RegExp) => () => screen.getByRole("button", { name });
const opener = button("Opener");
const role = (name: string) => () => screen.queryByRole(name);
const dialog = role("dialog");
const alertDialog = role("alertdialog");
const menu = role("menu");

type Row = [name: string, ui: ReactNode, contract: Omit<OverlayContract, "source">, file: string];

const filterGroups = [
  {
    field: "priority",
    label: "Priority",
    options: [
      { value: "1", label: "Urgent" },
      { value: "2", label: "High" },
    ],
    selected: ["1"],
  },
];

const members = (
  <MembersSettings
    viewerId="m1"
    viewerRole="owner"
    members={[
      { id: "m1", displayName: "Cris", role: "owner", status: "active", teams: [] },
      { id: "m2", displayName: "Ana Ruiz", role: "admin", status: "active", teams: [] },
    ]}
    invitations={[]}
    teamOptions={[{ id: "t1", key: "CORE", name: "Core" }]}
    capabilities={{ rows: [], roles: [] }}
    onInvite={noop}
    onChangeRole={noop}
    onSuspend={noop}
    onReactivate={noop}
    onRemove={noop}
    onRevokeInvitation={noop}
    onCopyLink={noop}
  />
);

/** As the web app draws it: roles from the product's menu. */
const membersWithRoleMenu = cloneElement(members, { roleMenu: true });

const scopeChip = (
  <DocScopeChip
    scopeKey="user:me"
    label="Private"
    options={[
      { scopeKey: "user:me", label: "Private", kind: "private" },
      { scopeKey: "team:t1", label: "Core", kind: "team" },
    ]}
    onChange={noop}
  />
);

const editModeMenu = (
  <DocEditModeMenu editMode={{ mode: "live", onChange: noop }} split={{ onSplit: noop }} />
);

const splitDocSections = [
  { from: 1, to: 2, heading: "Alpha", title: "Alpha", hasFile: false },
  { from: 2, to: 3, heading: "Beta", title: "Beta", hasFile: true },
];

const explorerHeader = (
  <DocsExplorerHeader
    sort="updated"
    onSortChange={noop}
    compact={false}
    canCompact
    onCompactChange={noop}
    docHint="in Drafts"
    onNewDoc={noop}
    onNewFolder={noop}
    onImport={noop}
  />
);

const view = { id: "v1", label: "My view", newer: false };
const viewActions = (
  <ViewActions
    views={[view]}
    selectedId="v1"
    ready
    canSave
    dirty={false}
    onReset={noop}
    onSave={done}
    onRename={done}
    onArchive={done}
  />
);

const move = {
  item: { id: "a", issueKey: "RMK-1", title: "A", lease: { agentName: "scribe" } },
} as unknown as BoardMove;

const newIssue = (open: boolean, setOpen: (open: boolean) => void) => (
  <NewIssueDialog
    open={open}
    onOpenChange={setOpen}
    teamName="Core"
    teamKey="COR"
    statuses={[{ id: "s1", name: "Todo", category: "unstarted" }]}
    initialStatusId="s1"
    labels={[]}
    members={[]}
    newId={() => "id"}
    onSubmit={done}
  />
);

function Composer() {
  const [value, setValue] = useState("");
  return (
    <CommentComposer
      value={value}
      onChange={setValue}
      onSubmit={noop}
      ariaLabel="Comment"
      submitLabel="Send"
      submitDisabled={false}
      suggestions={{ person: [{ id: "m1", label: "Ana" }] }}
    />
  );
}

const rows: Row[] = [
  [
    "agent handoff",
    <Opener>
      {(open, setOpen) => (
        <AgentHandoffDialog
          open={open}
          onOpenChange={setOpen}
          labels={{
            title: "Handoff",
            description: "Copy this.",
            textLabel: "Prompt",
            copy: "Copy",
            copied: "Copied",
            close: "Close",
            keyLabel: "Ticket key",
            keyHint: "Paste the key.",
            keyInvalid: "Use a key like RMK-12.",
            audioOption: "Include audio",
          }}
          text="Work on RMK-12."
          onTextChange={noop}
          onCopy={done}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/agent-handoff-dialog.tsx",
  ],
  [
    "command menu",
    <Opener>
      {(open, setOpen) => (
        <CommandMenu
          open={open}
          onOpenChange={setOpen}
          commands={[{ id: "a", label: "Create issue", keys: ["C"], run: noop }]}
          shortcuts={[{ label: "New issue", keys: ["C"] }]}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/command-menu.tsx",
  ],
  [
    "invite someone",
    members,
    { trigger: button(/invite/i), overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/directory/members-settings.tsx",
  ],
  [
    "member actions",
    members,
    { trigger: button(/actions for ana/i), overlay: menu },
    "packages/web-ui/src/components/rumik/directory/members-settings.tsx",
  ],
  [
    "change a member's role",
    members,
    {
      trigger: () => screen.getByLabelText("Role of Ana Ruiz"),
      overlay: alertDialog,
      modal: true,
      open: async (user) => user.selectOptions(screen.getByLabelText("Role of Ana Ruiz"), "member"),
    },
    "packages/web-ui/src/components/rumik/directory/members-settings.tsx",
  ],
  [
    "change a member's role from the menu",
    membersWithRoleMenu,
    {
      trigger: () => screen.getByLabelText(/^Role of Ana Ruiz/),
      overlay: alertDialog,
      modal: true,
      open: async (user) => {
        await user.click(screen.getByLabelText(/^Role of Ana Ruiz/));
        await user.click(await screen.findByRole("menuitemradio", { name: "Member" }));
      },
    },
    "packages/web-ui/src/components/rumik/directory/members-settings.tsx",
  ],
  [
    "doc scope",
    scopeChip,
    { trigger: button(/private/i), overlay: menu },
    "packages/web-ui/src/components/rumik/docs/doc-scope-chip.tsx",
  ],
  [
    "doc scope confirmation",
    scopeChip,
    {
      trigger: button(/private/i),
      overlay: alertDialog,
      modal: true,
      open: async (user) => {
        await user.keyboard("{Enter}");
        await user.click(await screen.findByRole("menuitemradio", { name: /core/i }));
      },
    },
    "packages/web-ui/src/components/rumik/docs/doc-scope-chip.tsx",
  ],
  [
    "doc options",
    editModeMenu,
    { trigger: button("Document options"), overlay: menu },
    "packages/web-ui/src/components/rumik/docs/doc-edit-mode-menu.tsx",
  ],
  [
    "doc edit mode confirmation",
    editModeMenu,
    {
      trigger: button("Document options"),
      overlay: alertDialog,
      modal: true,
      open: async (user) => {
        await user.keyboard("{Enter}");
        await user.click(await screen.findByRole("menuitemradio", { name: /publish when ready/i }));
      },
    },
    "packages/web-ui/src/components/rumik/docs/doc-edit-mode-menu.tsx",
  ],
  [
    "share a doc",
    <Opener>
      {(open, setOpen) => (
        <DocSharePopover
          open={open}
          onClose={() => setOpen(false)}
          grants={[]}
          candidates={[{ id: "t1", name: "Core" }]}
          onGrant={noop}
          onRevoke={noop}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: () => screen.queryByRole("dialog", { name: "Share doc" }) },
    "packages/web-ui/src/components/rumik/docs/doc-share-popover.tsx",
  ],
  [
    "split a doc",
    <Opener>
      {(open, setOpen) => (
        <DocSplitDialog
          open={open}
          onOpenChange={setOpen}
          sections={splitDocSections}
          hasComments
          shared
          busy={false}
          onSplit={noop}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/docs/doc-split-dialog.tsx",
  ],
  [
    "delete a shared doc",
    <Opener>
      {(open, setOpen) => (
        <DocDeleteDialog
          open={open}
          title="Onboarding plan"
          onConfirm={noop}
          onClose={() => setOpen(false)}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: alertDialog, modal: true },
    "packages/web-ui/src/components/rumik/docs/doc-delete-dialog.tsx",
  ],
  [
    "delete now in the Trash",
    <TrashView
      items={[
        {
          kind: "issue",
          id: "1",
          key: "RUM-1",
          title: "Old task",
          where: "Core",
          scopeKey: "ws",
          private: false,
          archivedAt: 1,
          deletedAt: 1,
          writable: true,
          purgeable: true,
        },
      ]}
      complete
      now={1}
      onRestore={async () => ({ done: 0, failures: [] })}
      onDelete={async () => ({ done: 0, failures: [] })}
      onPurge={async () => ({ done: 0, failures: [] })}
    />,
    { trigger: button("Delete now"), overlay: alertDialog, modal: true },
    "packages/web-ui/src/components/rumik/trash/trash-view.tsx",
  ],
  [
    "doc status",
    <DocStatusChip status="draft" onChange={noop} />,
    { trigger: button(/draft/i), overlay: menu },
    "packages/web-ui/src/components/rumik/docs/doc-status-chip.tsx",
  ],
  [
    "docs sort",
    explorerHeader,
    { trigger: button(/sort|view options|display/i), overlay: menu },
    "packages/web-ui/src/components/rumik/docs/docs-explorer-header.tsx",
  ],
  [
    "docs new",
    explorerHeader,
    { trigger: button(/new/i), overlay: menu },
    "packages/web-ui/src/components/rumik/docs/docs-explorer-header.tsx",
  ],
  [
    "choose a doc",
    <Opener>
      {(open, setOpen) => (
        <DocumentChoiceDialog
          request={
            open
              ? {
                  kind: "choose",
                  title: "Plan",
                  candidates: [{ id: "d1", title: "Plan", scopeLabel: "Core" } as never],
                }
              : null
          }
          onCancel={() => setOpen(false)}
          onChoose={noop}
          onCreate={done}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/docs/document-choice-dialog.tsx",
  ],
  [
    "web link",
    <Opener>
      {(open, setOpen) => (
        <EditorUrlLinkDialog open={open} onCancel={() => setOpen(false)} onSubmit={() => null} />
      )}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/docs/editor-url-link-dialog.tsx",
  ],
  [
    "import Markdown",
    <Opener>
      {(open, setOpen) => (
        <MarkdownImportDialog
          open={open}
          onOpenChange={setOpen}
          destinations={[
            {
              scopeKey: "user:me",
              kind: "drafts",
              label: "Drafts",
              folders: [],
              existingTitles: [],
            },
          ]}
          online
          onImportFile={done}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/docs/markdown-import-dialog.tsx",
  ],
  [
    "new folder",
    <Opener>
      {(open, setOpen) => <NewFolderDialog open={open} onOpenChange={setOpen} onCreate={noop} />}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/docs/new-folder-dialog.tsx",
  ],
  [
    "new issue",
    <Opener>{newIssue}</Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/new-issue-dialog.tsx",
  ],
  [
    "new issue, more options",
    newIssue(true, noop),
    { trigger: button("More options"), overlay: menu },
    "packages/web-ui/src/components/rumik/new-issue-dialog.tsx",
  ],
  [
    "discard confirmation",
    <Opener>
      {(open, setOpen) => (
        <DiscardConfirm
          open={open}
          title="Discard this issue?"
          description="What you wrote is lost."
          keepLabel="Keep editing"
          discardLabel="Discard"
          onKeep={() => setOpen(false)}
          onDiscard={noop}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: alertDialog, modal: true },
    "packages/web-ui/src/components/rumik/discard-confirm.tsx",
  ],
  [
    "comment suggestions",
    <Composer />,
    {
      trigger: () => screen.getByRole("textbox", { name: "Comment" }),
      open: (user) => user.keyboard("@"),
      typesInTrigger: true,
      overlay: role("listbox"),
    },
    "packages/web-ui/src/components/rumik/comment-composer.tsx",
  ],
  [
    "paste as Markdown",
    <Opener>
      {(open, setOpen) =>
        open ? (
          <MarkdownPasteTarget
            shortcut="Ctrl+V"
            message={null}
            onPaste={noop}
            onCancel={() => setOpen(false)}
          />
        ) : null
      }
    </Opener>,
    {
      trigger: opener,
      overlay: () => screen.queryByRole("group", { name: "Paste as Markdown" }),
    },
    "packages/web-ui/src/components/rumik/docs/editor-paste-markdown-command.tsx",
  ],
  [
    "view a prompt",
    <PromptViewer text="One\nTwo" title="Prompt" description="Read it first." />,
    { trigger: button("View prompt"), overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/onboarding/prompt-viewer.tsx",
  ],
  [
    "rejected changes",
    <Opener>
      {(open, setOpen) => (
        <RejectedDrawer
          open={open}
          onOpenChange={setOpen}
          items={[
            {
              operationId: "o1",
              fn: "issues:updateIssue",
              args: { title: "A" },
              code: "FORBIDDEN",
              message: "No",
            },
          ]}
          reasonOf={() => "You left the team"}
          onCopy={done}
          onDismiss={noop}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: dialog, modal: true },
    "packages/web-ui/src/components/rumik/rejected-drawer.tsx",
  ],
  [
    "leased card",
    <Opener>
      {(open, setOpen) => (
        <LeaseConfirm
          move={open ? move : null}
          canRelease
          busy={false}
          onMoveAnyway={noop}
          onReleaseAndMove={noop}
          onCancel={() => setOpen(false)}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: alertDialog, modal: true },
    "packages/web-ui/src/components/rumik/issue-board/lease-confirm.tsx",
  ],
  [
    "close a sprint",
    <Opener>
      {(open, setOpen) => (
        <SprintCloseDialog
          sprint={open ? { id: "s", label: "S1", unfinishedCount: 2, nextLabel: "S2" } : null}
          copy={{
            cancel: "Cancel",
            closeTitle: (label) => `Close ${label}?`,
            closeBody: () => "2 issues are not done.",
            closeChoice: "Unfinished issues",
            carryNext: (label) => `Move to ${label}`,
            carryNone: "No sprint",
            carryNoNext: "No next sprint",
            closeConfirm: "Close sprint",
          }}
          onConfirm={noop}
          onCancel={() => setOpen(false)}
        />
      )}
    </Opener>,
    { trigger: opener, overlay: alertDialog, modal: true },
    "packages/web-ui/src/components/rumik/sprint-close-dialog.tsx",
  ],
  [
    "date picker",
    <DatePicker label="Due date" value="2026-03-04" onChange={noop} locale="en-US" />,
    { trigger: button(/due date/i), overlay: dialog },
    "packages/web-ui/src/components/rumik/date-picker.tsx",
  ],
  [
    "filter chip",
    <ActiveFilterChips groups={filterGroups} onChange={noop} />,
    { trigger: button(/^(?!remove).*urgent/i), overlay: dialog },
    "packages/web-ui/src/components/rumik/issues-toolbar/active-filter-chips.tsx",
  ],
  [
    "filter",
    <FilterMenu groups={filterGroups} onChange={noop} onClear={noop} />,
    { trigger: button("Filter"), overlay: dialog },
    "packages/web-ui/src/components/rumik/issues-toolbar/filter-menu.tsx",
  ],
  [
    "display",
    <DisplayMenu groupBy="status" orderBy="manual" onChange={noop} />,
    { trigger: button("Display"), overlay: dialog },
    "packages/web-ui/src/components/rumik/issues-toolbar/display-menu.tsx",
  ],
  [
    "save the display as a view",
    <DisplayMenu
      groupBy="status"
      orderBy="manual"
      onChange={noop}
      canSaveAsNew
      onSaveAsNew={done}
    />,
    {
      trigger: () =>
        screen.queryByRole("button", { name: "Save as new view" }) ??
        screen.getByRole("button", { name: "Display" }),
      open: async (user) => {
        await user.keyboard("{Enter}");
        (await screen.findByRole("button", { name: "Save as new view" })).focus();
        await user.keyboard("{Enter}");
      },
      overlay: () => screen.queryByRole("group", { name: "Save as new view" }),
    },
    "packages/web-ui/src/components/rumik/issues-toolbar/display-menu.tsx",
  ],
  [
    "archive a view",
    viewActions,
    {
      trigger: button("Archive"),
      overlay: () => screen.queryByRole("group", { name: /archive/i }),
    },
    "packages/web-ui/src/components/rumik/issues-toolbar/view-actions.tsx",
  ],
  [
    "rename a view",
    viewActions,
    {
      trigger: button("Rename"),
      overlay: () => screen.queryByRole("group", { name: "Rename view" }),
    },
    "packages/web-ui/src/components/rumik/issues-toolbar/view-actions.tsx",
  ],
  [
    "recording options",
    <MoreMenu labels={DEFAULT_RECORDING_LABELS} summarize={{ onRun: noop }} recordingNow={false} />,
    { trigger: button(DEFAULT_RECORDING_LABELS.more), overlay: dialog },
    "packages/web-ui/src/components/rumik/notes/recording-more-menu.tsx",
  ],
  [
    "note blocks",
    <NoteToolbar onCommand={noop} />,
    { trigger: button("Block"), overlay: menu },
    "packages/web-ui/src/components/rumik/notes/note-toolbar.tsx",
  ],
  [
    "choice menu",
    <ChoiceMenu
      label="Team"
      value="a"
      options={[
        { value: "a", label: "Core" },
        { value: "b", label: "Web" },
      ]}
      onChange={noop}
    />,
    { trigger: button(/team/i), overlay: menu },
    "packages/web-ui/src/components/rumik/choice-menu.tsx",
  ],
  [
    "issue actions",
    <IssueActionsMenu
      moveTargets={[{ id: "t2", name: "Platform", key: "PLT" }]}
      onArchive={noop}
      onMove={noop}
    />,
    { trigger: button("Issue actions"), overlay: menu },
    "packages/web-ui/src/components/rumik/row-menu.tsx",
  ],
  [
    "row context menu",
    <RowContextMenu
      label="Row actions"
      entries={() => [{ kind: "item", id: "open", label: "Open", onSelect: noop }]}
    >
      <button type="button">Row</button>
    </RowContextMenu>,
    {
      trigger: button("Row"),
      overlay: menu,
      open: (user) => user.keyboard("{Shift>}{F10}{/Shift}"),
    },
    "packages/web-ui/src/components/rumik/row-menu.tsx",
  ],
  [
    "anchored property menu",
    <AnchoredMenuOpener />,
    { trigger: opener, overlay: menu },
    "packages/web-ui/src/components/rumik/row-menu.tsx",
  ],
  [
    "row property menu",
    <RowPropertyMenuButton
      label="Priority: High"
      entry={() => ({
        kind: "choice",
        id: "priority",
        label: "Priority",
        value: "2",
        options: [
          { value: "1", label: "Urgent" },
          { value: "2", label: "High" },
        ],
        onPick: noop,
      })}
    >
      Priority: High
    </RowPropertyMenuButton>,
    { trigger: button("Priority: High"), overlay: menu },
    "packages/web-ui/src/components/rumik/row-menu.tsx",
  ],
  [
    "move a card",
    <Opener>
      {(open, setOpen) =>
        open ? (
          <MoveMenu
            columns={[
              { status: { id: "a", name: "Todo", category: "unstarted" }, items: [] },
              { status: { id: "b", name: "Done", category: "completed" }, items: [] },
            ]}
            currentStatusId="a"
            manual
            x={0}
            y={0}
            onChoose={noop}
            onClose={() => setOpen(false)}
          />
        ) : null
      }
    </Opener>,
    { trigger: opener, overlay: menu },
    "packages/web-ui/src/components/rumik/issue-board/move-menu.tsx",
  ],
  [
    "new",
    <Rail
      app="web"
      area="home"
      resolve={() => ({})}
      newMenu={{ teams: [{ id: "t1", label: "Core" }], onIssue: noop, onDoc: noop }}
    />,
    { trigger: () => screen.getByTestId("rail-new"), overlay: menu },
    "packages/web-ui/src/components/rumik/new-menu.tsx",
  ],
  [
    "workspace menu",
    <RumikSidebarSwitcher name="Acme">
      <DropdownMenuItem>Sign out</DropdownMenuItem>
    </RumikSidebarSwitcher>,
    { trigger: button("Workspace menu"), overlay: menu },
    "packages/web-ui/src/components/rumik/sidebar.tsx",
  ],
  [
    "workspace menu beside a link",
    <RumikSidebarSwitcher name="Acme" nameLink={{ href: "#home" }}>
      <DropdownMenuItem>Sign out</DropdownMenuItem>
    </RumikSidebarSwitcher>,
    { trigger: button("Workspace menu"), overlay: menu },
    "packages/web-ui/src/components/rumik/sidebar.tsx",
  ],
  [
    "workspace switcher",
    <WorkspaceSwitcher
      groups={[
        {
          id: "default",
          name: "Rumik Cloud",
          mode: "cloud",
          hostLabel: "Hosted by Rumik",
          logoUrl: null,
          deploymentOrigin: "https://cloud.convex.site",
          email: "ada@example.com",
          hasSession: true,
          workspaces: [{ id: "w1", name: "Acme", current: true }],
        },
      ]}
      onSelect={noop}
      onAdd={noop}
      onSettings={noop}
      onSignOut={noop}
    />,
    { trigger: () => screen.getByTestId("workspace-switcher-trigger"), overlay: dialog },
    "packages/web-ui/src/components/rumik/workspace-switcher.tsx",
  ],
  [
    "chooser row actions",
    <WorkspaceChooserCard
      entries={[
        {
          id: "self",
          name: "Acme",
          logoUrl: null,
          deploymentOrigin: "https://a.convex.site",
          displayMode: "self-hosted",
          host: "a.convex.site",
          lastEmail: null,
          signedIn: false,
        },
      ]}
      onSelect={noop}
      onCopyAddress={noop}
      onRemove={noop}
      onAdd={noop}
      onCreateCloudWorkspace={noop}
    />,
    { trigger: button(/actions|options|more/i), overlay: menu },
    "packages/web-ui/src/components/rumik/workspace-auth/workspace-chooser-card.tsx",
  ],
  [
    "chip picker",
    <ChipPicker
      label="Status"
      options={[{ value: "a", label: "Todo" }]}
      value="a"
      onChange={noop}
    />,
    {
      trigger: () => screen.getByRole("combobox", { name: /^Status:/ }),
      overlay: () => document.querySelector<HTMLElement>('[data-slot="combobox-content"]'),
    },
    "packages/web-ui/src/components/rumik/chip-picker.tsx",
  ],
  [
    "chip picker, many values",
    <ChipPicker
      multiple
      label="Labels"
      emptyText="Labels"
      options={[{ value: "a", label: "Bug" }]}
      value={[]}
      onChange={noop}
    />,
    {
      trigger: () => screen.getByRole("combobox", { name: /^Labels:/ }),
      overlay: () => document.querySelector<HTMLElement>('[data-slot="combobox-content"]'),
    },
    "packages/web-ui/src/components/rumik/chip-picker.tsx",
  ],
  [
    "time zone",
    <>
      <label htmlFor="zone">Time zone</label>
      <TimeZoneField id="zone" value="UTC" deviceZone="UTC" onValueChange={noop} />
    </>,
    {
      trigger: () => document.getElementById("zone")!,
      open: (user) => user.keyboard("{ArrowDown}"),
      typesInTrigger: true,
      overlay: () => document.querySelector<HTMLElement>('[data-slot="combobox-content"]'),
    },
    "packages/web-ui/src/components/rumik/onboarding/time-zone-field.tsx",
  ],
];

describe("overlay keyboard contract", () => {
  it.each(rows)("%s", async (_name, ui, contract, file) => {
    render(ui);
    await expectOverlayContract({ source: file, ...contract });
  });
});
