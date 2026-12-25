import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { MoreHorizontal, Plus } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { fieldStyles } from "../../ui/field-control";
import { Input } from "../../ui/input";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/dropdown-menu";
import { Avatar } from "../avatar";
import { ChoiceMenu } from "../choice-menu";
import { Chip } from "../chip";
import { SettingsGroup, SettingsPage, SettingsRow, SettingsTable } from "../settings/settings-page";
import { RoleCapabilityTable, type RoleCapabilityTableProps } from "./role-capability-table";

const styles = stylex.create({
  person: { alignItems: "center", display: "flex", gap: "10px", minWidth: 0 },
  personText: { display: "flex", flexDirection: "column", minWidth: 0 },
  name: { overflowWrap: "anywhere" },
  email: {
    color: v5.ink3,
    fontSize: typeScale.small,
    fontWeight: 400,
    overflowWrap: "anywhere",
  },
  muted: { color: v5.ink3 },
  suspended: { color: v5.danger },
  chips: { display: "flex", flexWrap: "wrap", gap: "6px" },
  select: { height: "32px", paddingInline: "8px" },
  rowSelect: { height: "28px", minWidth: "104px", paddingInline: "6px" },
  note: { color: v5.ink2, fontSize: typeScale.label, margin: 0, padding: "14px 16px" },
  field: { display: "flex", flexDirection: "column", gap: "4px", marginBottom: "12px" },
  label: { color: v5.ink2, fontSize: typeScale.small },
  teams: { borderStyle: "none", margin: 0, marginBlockEnd: "12px", padding: 0 },
  checks: { display: "flex", flexWrap: "wrap", gap: "12px" },
  check: { alignItems: "center", display: "flex", fontSize: typeScale.ui, gap: "6px" },
  linkBanner: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "14px 16px",
  },
  notice: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  linkBox: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderRadius: radii.chip,
    display: "flex",
    flexWrap: "wrap",
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    gap: "8px",
    justifyContent: "space-between",
    padding: "8px",
    wordBreak: "break-all",
  },
  error: { color: v5.danger, fontSize: typeScale.small },
  pageError: { margin: 0 },
  menuHint: {
    color: v5.ink3,
    fontSize: typeScale.small,
    lineHeight: "16px",
    margin: 0,
    paddingBottom: "4px",
    paddingInline: "8px",
    paddingTop: "2px",
  },
});

export type MemberRoleValue = "owner" | "admin" | "member";

export type MembersSettingsMember = {
  id: string;
  displayName: string;
  email?: string;
  role: MemberRoleValue;
  status: "active" | "suspended";
  teams: { id: string; key: string }[];
};

export type MembersSettingsInvitation = {
  id: string;
  email: string;
  role: "admin" | "member";
  teams: { id: string; key: string }[];
  expired: boolean;
  invitedBy: string;
  /** The accept link, when the app can build one. The Copy link action shows only with it. */
  link?: string;
  /** When it expires, as the app words it (for example "Expires in 6 days."). */
  expiresLabel?: string;
};

export type InviteInput = { email: string; role: "admin" | "member"; teamIds: string[] };

export type MembersSettingsProps = {
  viewerId: string;
  viewerRole: MemberRoleValue;
  members: MembersSettingsMember[];
  agentCount?: number;
  invitations: MembersSettingsInvitation[];
  /** `unavailable` when offline, `loading` before the server query answers, `error` when it fails. */
  invitationsState?: "ready" | "loading" | "unavailable" | "error";
  teamOptions: { id: string; key: string; name: string }[];
  /** The link of the invitation just created, shown once with a Copy button. */
  createdLink?: string | null;
  /** Optional guidance shown above `createdLink` (for example email-delivery status). */
  createdNotice?: string | null;
  /** The server's refusal of the last action, shown as text. */
  error?: string | null;
  capabilities: Pick<RoleCapabilityTableProps, "rows" | "roles" | "title" | "note" | "copy">;
  /**
   * A rejection keeps the dialog open and shows its message there; a result of `false` (the app
   * already showed the failure) keeps it open too, so what was typed stays.
   */
  onInvite: (input: InviteInput) => void | boolean | Promise<unknown>;
  onChangeRole: (memberId: string, role: MemberRoleValue) => void;
  onSuspend: (memberId: string) => void;
  onReactivate: (memberId: string) => void;
  onRemove: (memberId: string) => void;
  onRevokeInvitation: (invitationId: string) => void;
  onCopyLink: (link: string) => void;
  /** The `settingId` a search result points at: `people` or `invitations`. */
  target?: string | null;
  /** Change it to light the same target again. */
  targetKey?: unknown;
  /**
   * Pick roles from the product's menu (`ChoiceMenu`) instead of the platform's `<select>`.
   * Off by default: the desktop app still drives a `<select>`.
   */
  roleMenu?: boolean;
  /** The words of the page and its dialogs; a missing one stays English. */
  copy?: Partial<MembersSettingsCopy>;
};

export type MembersSettingsCopy = {
  title: string;
  /** Under the title. `agents` is undefined when the app does not know their number. */
  description(people: number, agents: number | undefined): string;
  invite: string;
  peopleTitle: string;
  pendingTitle: string;
  scopeWorkspace: string;
  nameColumn: string;
  roleColumn: string;
  teamsColumn: string;
  statusColumn: string;
  actionsColumn: string;
  noTeams: string;
  active: string;
  suspended: string;
  /** The teams an invitation joins, inside its second line. */
  invitedTeams(keys: readonly string[]): string;
  expired: string;
  copyLink: string;
  revoke: string;
  offline: string;
  loading: string;
  loadError: string;
  none: string;
  roles: Record<MemberRoleValue, string>;
  /** After the viewer's own name. */
  you: string;
  roleOf(name: string): string;
  actionsFor(name: string): string;
  restore: string;
  suspend: string;
  remove: string;
  removeOwnerFirst: string;
  cancel: string;
  confirm: string;
  removeTitle(name: string): string;
  removeBody: string;
  removeConfirm: string;
  suspendTitle(name: string): string;
  suspendBody: string;
  demoteTitle(name: string, role: string): string;
  demoteOwnerBody: string;
  demoteBody: string;
  demoteConfirm: string;
  /**
   * What happens to the unused invitations of the person acted on. `count` is undefined while the
   * invitations are not loaded; `adminOnly` when only their admin invitations stop working.
   */
  revocation(count: number | undefined, adminOnly: boolean): string;
  inviteTitle: string;
  email: string;
  teamsToJoin: string;
  sendInvite: string;
  sending: string;
  inviteRefused: string;
  close: string;
};

export const DEFAULT_MEMBERS_SETTINGS_COPY: MembersSettingsCopy = {
  title: "Members",
  description: (people, agents) => {
    const count = `${people} ${people === 1 ? "person" : "people"}.`;
    if (agents === 1) return `${count} 1 agent has its own page.`;
    return agents === undefined || agents === 0
      ? `${count} Agents have their own page.`
      : `${count} ${agents} agents have their own page.`;
  },
  invite: "Invite",
  peopleTitle: "People",
  pendingTitle: "Pending invitations",
  scopeWorkspace: "Everyone in the workspace",
  nameColumn: "Name",
  roleColumn: "Role",
  teamsColumn: "Teams",
  statusColumn: "Status",
  actionsColumn: "Actions",
  noTeams: "None",
  active: "Active",
  suspended: "Suspended",
  invitedTeams: (keys) => `Teams: ${keys.join(", ")}.`,
  expired: "Expired",
  copyLink: "Copy link",
  revoke: "Revoke",
  offline: "Invitations need a connection to show here.",
  loading: "Loading invitations...",
  loadError: "The invitations could not be loaded.",
  none: "No pending invitation.",
  roles: { owner: "Owner", admin: "Admin", member: "Member" },
  you: "(you)",
  roleOf: (name) => `Role of ${name}`,
  actionsFor: (name) => `Actions for ${name}`,
  restore: "Restore access",
  suspend: "Suspend",
  remove: "Remove from workspace",
  removeOwnerFirst: "Change this owner's role first.",
  cancel: "Cancel",
  confirm: "Confirm",
  removeTitle: (name) => `Remove ${name} from workspace?`,
  removeBody:
    "They will lose access to this workspace and its teams, and their agents' keys will stop working.",
  removeConfirm: "Remove",
  suspendTitle: (name) => `Suspend ${name}?`,
  suspendBody: "They will lose access until restored, and their agents' keys will stop working.",
  demoteTitle: (name, role) => `Change ${name}'s role to ${role}?`,
  demoteOwnerBody:
    "They will no longer be able to manage workspace owners, change roles, or invite admins.",
  demoteBody: "They will lose workspace admin permissions.",
  demoteConfirm: "Change role",
  revocation: (count, adminOnly) => {
    const qualifier = adminOnly ? "admin " : "";
    if (count === undefined) {
      return `Any unused ${qualifier}invitations they created will stop working.`;
    }
    const noun = count === 1 ? "invitation" : "invitations";
    return `${count} unused ${qualifier}${noun} they created will stop working.`;
  },
  inviteTitle: "Invite someone",
  email: "Email",
  teamsToJoin: "Teams to join",
  sendInvite: "Send invite",
  sending: "Sending...",
  inviteRefused: "The invitation was refused",
  close: "Close",
};

const ROLES = ["owner", "admin", "member"] as const;

const ROLE_RANK: Record<MemberRoleValue, number> = {
  member: 1,
  admin: 2,
  owner: 3,
};

type PendingAction =
  | { kind: "remove"; member: MembersSettingsMember }
  | { kind: "suspend"; member: MembersSettingsMember }
  | { kind: "demote"; member: MembersSettingsMember; nextRole: "admin" | "member" };

function invitationRevocationSentence(
  action: PendingAction,
  invitations: MembersSettingsInvitation[],
  invitationsLoaded: boolean,
  copy: MembersSettingsCopy,
): string | null {
  const onlyAdmin =
    action.kind === "demote" && action.member.role === "owner" && action.nextRole === "admin";
  if (!invitationsLoaded) return copy.revocation(undefined, onlyAdmin);
  const count = invitations.filter(
    (invitation) =>
      !invitation.expired &&
      invitation.invitedBy === action.member.id &&
      (!onlyAdmin || invitation.role === "admin"),
  ).length;
  return count === 0 ? null : copy.revocation(count, onlyAdmin);
}

function confirmationCopy(
  action: PendingAction,
  invitations: MembersSettingsInvitation[],
  invitationsLoaded: boolean,
  copy: MembersSettingsCopy,
): { title: string; description: string; confirmLabel: string; destructive: boolean } {
  const inviteSentence = invitationRevocationSentence(action, invitations, invitationsLoaded, copy);
  const withInvite = (base: string) =>
    inviteSentence === null ? base : `${base} ${inviteSentence}`;
  if (action.kind === "remove") {
    return {
      title: copy.removeTitle(action.member.displayName),
      description: withInvite(copy.removeBody),
      confirmLabel: copy.removeConfirm,
      destructive: true,
    };
  }
  if (action.kind === "suspend") {
    return {
      title: copy.suspendTitle(action.member.displayName),
      description: withInvite(copy.suspendBody),
      confirmLabel: copy.suspend,
      destructive: true,
    };
  }
  const base =
    action.member.role === "owner" && action.nextRole === "admin"
      ? copy.demoteOwnerBody
      : copy.demoteBody;
  return {
    title: copy.demoteTitle(action.member.displayName, copy.roles[action.nextRole]),
    description: withInvite(base),
    confirmLabel: copy.demoteConfirm,
    destructive: false,
  };
}

type RoleMenuProps = {
  label: string;
  value: MemberRoleValue;
  options: { value: MemberRoleValue; label: string }[];
  /** Takes a pick; it hands a demotion to `ask`, to be confirmed. */
  onPick(next: MemberRoleValue, ask: (action: PendingAction) => void): void;
  onConfirm(action: PendingAction): void;
};

/** One row's role menu. A demotion asks once the menu has closed. */
function RoleMenu({ label, value, options, onPick, onConfirm }: RoleMenuProps) {
  // Each row holds its own: a row that goes away takes its demotion with it.
  const demotion = useRef<PendingAction | null>(null);
  return (
    <ChoiceMenu
      field
      compact
      label={label}
      value={value}
      options={options}
      onChange={(next) =>
        onPick(next as MemberRoleValue, (action) => {
          demotion.current = action;
        })
      }
      onClosed={() => {
        const action = demotion.current;
        demotion.current = null;
        // A macrotask later: the menu gives focus back in a microtask, after this call.
        if (action !== null) setTimeout(() => onConfirm(action), 0);
      }}
    />
  );
}

/** Members settings: people, their roles and status, pending invitations and the invite dialog. */
export function MembersSettings(props: MembersSettingsProps) {
  const { viewerId, viewerRole, members } = props;
  const idPrefix = useId();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  // Apart from `pendingAction`, so the dialog keeps its text while it animates out.
  const [confirmOpen, setConfirmOpen] = useState(false);
  const askToConfirm = (action: PendingAction) => {
    setPendingAction(action);
    setConfirmOpen(true);
  };
  // A confirmation for someone who is no longer listed has nothing to act on.
  const gone =
    pendingAction !== null && !members.some((member) => member.id === pendingAction.member.id);
  if (confirmOpen && gone) setConfirmOpen(false);
  const isOwner = viewerRole === "owner";
  // An ordinary member reads the list; managing people is for owners and admins.
  const canManage = viewerRole === "owner" || viewerRole === "admin";
  const invitationsLoaded = (props.invitationsState ?? "ready") === "ready";
  const copy = { ...DEFAULT_MEMBERS_SETTINGS_COPY, ...props.copy };
  const roleOptions = ROLES.map((value) => ({ value, label: copy.roles[value] }));
  const confirmation =
    pendingAction === null
      ? null
      : confirmationCopy(pendingAction, props.invitations, invitationsLoaded, copy);

  /** A demotion goes to `ask` to be confirmed; a raise is sent at once. */
  const changeRole = (
    member: MembersSettingsMember,
    next: MemberRoleValue,
    ask: (action: PendingAction) => void,
  ) => {
    if (next === member.role) return;
    if (ROLE_RANK[next] < ROLE_RANK[member.role]) {
      ask({ kind: "demote", member, nextRole: next as "admin" | "member" });
      return;
    }
    props.onChangeRole(member.id, next);
  };

  const roleControl = (member: MembersSettingsMember) => {
    const label = copy.roleOf(member.displayName);
    if (props.roleMenu !== true) {
      return (
        <select
          aria-label={label}
          value={member.role}
          onChange={(event) =>
            changeRole(member, event.target.value as MemberRoleValue, askToConfirm)
          }
          {...stylex.props(fieldStyles.control, styles.rowSelect)}
        >
          {roleOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    return (
      <RoleMenu
        label={label}
        value={member.role}
        options={roleOptions}
        onPick={(next, ask) => changeRole(member, next, ask)}
        onConfirm={askToConfirm}
      />
    );
  };

  const rowOf = (member: MembersSettingsMember) => {
    const isSelf = member.id === viewerId;
    // An admin cannot act on an owner, and nobody acts on themselves from here.
    const canAct = canManage && !isSelf && (member.role !== "owner" || isOwner);
    const removeReasonId = `${idPrefix}-remove-owner-${member.id}`;
    return {
      id: member.id,
      cells: [
        <div {...stylex.props(styles.person)}>
          <span aria-hidden>
            <Avatar name={member.displayName} size="lg" />
          </span>
          <span {...stylex.props(styles.personText)}>
            <span {...stylex.props(styles.name)}>
              {member.displayName}
              {isSelf ? ` ${copy.you}` : ""}
            </span>
            {member.email === undefined ? null : (
              <span {...stylex.props(styles.email)}>{member.email}</span>
            )}
          </span>
        </div>,
        isOwner && !isSelf ? roleControl(member) : copy.roles[member.role],
        member.teams.length === 0 ? (
          <span {...stylex.props(styles.muted)}>{copy.noTeams}</span>
        ) : (
          <div {...stylex.props(styles.chips)}>
            {member.teams.map((team) => (
              <Chip key={team.id}>{team.key}</Chip>
            ))}
          </div>
        ),
        member.status === "suspended" ? (
          <span {...stylex.props(styles.suspended)}>{copy.suspended}</span>
        ) : (
          copy.active
        ),
        canAct ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={copy.actionsFor(member.displayName)}
                />
              }
            >
              <MoreHorizontal size={16} aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {member.status === "suspended" ? (
                <DropdownMenuItem onClick={() => props.onReactivate(member.id)}>
                  {copy.restore}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={() => askToConfirm({ kind: "suspend", member })}>
                  {copy.suspend}
                </DropdownMenuItem>
              )}
              {member.role === "owner" ? (
                <>
                  <DropdownMenuItem disabled aria-describedby={removeReasonId}>
                    {copy.remove}
                  </DropdownMenuItem>
                  <p id={removeReasonId} {...stylex.props(styles.menuHint)}>
                    {copy.removeOwnerFirst}
                  </p>
                </>
              ) : (
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => askToConfirm({ kind: "remove", member })}
                >
                  {copy.remove}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null,
      ],
    };
  };

  const invitationNote =
    props.invitationsState === "unavailable"
      ? copy.offline
      : props.invitationsState === "loading"
        ? copy.loading
        : props.invitationsState === "error"
          ? copy.loadError
          : props.invitations.length === 0
            ? copy.none
            : null;

  return (
    <>
      <SettingsPage
        title={copy.title}
        description={copy.description(members.length, props.agentCount)}
        action={
          canManage ? (
            <Button size="sm" onClick={() => setInviteOpen(true)}>
              <Plus size={14} aria-hidden />
              {copy.invite}
            </Button>
          ) : undefined
        }
        target={props.target}
        targetKey={props.targetKey}
        copy={{ scopeWorkspace: copy.scopeWorkspace }}
      >
        {props.error ? (
          <p role="alert" {...stylex.props(styles.error, styles.pageError)}>
            {props.error}
          </p>
        ) : null}
        {props.createdLink ? (
          <div {...stylex.props(styles.linkBanner)}>
            {props.createdNotice ? (
              <p {...stylex.props(styles.notice)}>{props.createdNotice}</p>
            ) : null}
            <div {...stylex.props(styles.linkBox)}>
              <span>{props.createdLink}</span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => props.onCopyLink(props.createdLink!)}
              >
                {copy.copyLink}
              </Button>
            </div>
          </div>
        ) : null}

        <SettingsGroup title={copy.peopleTitle} scope="workspace" bare>
          <SettingsTable
            settingId="people"
            label={copy.title}
            columns={[
              { key: "name", header: copy.nameColumn, width: "30%" },
              { key: "role", header: copy.roleColumn, width: "20%" },
              { key: "teams", header: copy.teamsColumn, width: "26%" },
              { key: "status", header: copy.statusColumn, width: "15%" },
              { key: "actions", header: copy.actionsColumn, width: "9%", hideHeader: true },
            ]}
            rows={members.map(rowOf)}
          />
        </SettingsGroup>

        {canManage ? (
          <SettingsGroup title={copy.pendingTitle} scope="workspace" settingId="invitations">
            {invitationNote !== null ? (
              <p {...stylex.props(styles.note)}>{invitationNote}</p>
            ) : (
              props.invitations.map((invitation) => (
                <SettingsRow
                  key={invitation.id}
                  label={invitation.email}
                  hint={[
                    `${copy.roles[invitation.role]}.`,
                    invitation.teams.length === 0
                      ? null
                      : copy.invitedTeams(invitation.teams.map((team) => team.key)),
                    invitation.expired ? null : invitation.expiresLabel,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {invitation.expired ? <Chip>{copy.expired}</Chip> : null}
                  {invitation.link === undefined ? null : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => props.onCopyLink(invitation.link!)}
                    >
                      {copy.copyLink}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => props.onRevokeInvitation(invitation.id)}
                  >
                    {copy.revoke}
                  </Button>
                </SettingsRow>
              ))
            )}
          </SettingsGroup>
        ) : null}
      </SettingsPage>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title ?? ""}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description ?? ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>{copy.cancel}</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmation?.destructive ? "destructive" : "default"}
              onClick={() => {
                if (!confirmOpen || pendingAction === null) return;
                setConfirmOpen(false);
                const { kind, member } = pendingAction;
                if (kind === "remove") props.onRemove(member.id);
                else if (kind === "suspend") props.onSuspend(member.id);
                else props.onChangeRole(member.id, pendingAction.nextRole);
              }}
            >
              {confirmation?.confirmLabel ?? copy.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <InviteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        canInviteAdmin={isOwner}
        teamOptions={props.teamOptions}
        capabilities={props.capabilities}
        roleMenu={props.roleMenu === true}
        copy={copy}
        onInvite={async (input) => {
          const done = await props.onInvite(input);
          if (done === false) return false;
          setInviteOpen(false);
          return true;
        }}
      />
    </>
  );
}

type InviteDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canInviteAdmin: boolean;
  teamOptions: MembersSettingsProps["teamOptions"];
  capabilities: MembersSettingsProps["capabilities"];
  roleMenu: boolean;
  copy: MembersSettingsCopy;
  onInvite: (input: InviteInput) => void | boolean | Promise<unknown>;
};

function InviteDialog(props: InviteDialogProps) {
  const { copy } = props;
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  // Member first, as the value the dialog opens with.
  const inviteRoles = (["member", "admin"] as const)
    .filter((value) => value === "member" || props.canInviteAdmin)
    .map((value) => ({ value, label: copy.roles[value] }));
  const changeOpen = (open: boolean) => {
    if (!open) setInviteError(null);
    props.onOpenChange(open);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = email.trim();
    if (trimmed === "" || pending) return;
    setPending(true);
    setInviteError(null);
    try {
      const done = await props.onInvite({ email: trimmed, role, teamIds });
      if (done === false) return;
    } catch (cause) {
      setInviteError(cause instanceof Error ? cause.message : copy.inviteRefused);
      return;
    } finally {
      setPending(false);
    }
    setEmail("");
    setRole("member");
    setTeamIds([]);
  };
  return (
    <Dialog open={props.open} onOpenChange={changeOpen}>
      <DialogContent closeLabel={copy.close}>
        <DialogHeader>
          <DialogTitle>{copy.inviteTitle}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit}>
          {inviteError === null ? null : (
            <p role="alert" {...stylex.props(styles.error)}>
              {inviteError}
            </p>
          )}
          <div {...stylex.props(styles.field)}>
            <label htmlFor="invite-email" {...stylex.props(styles.label)}>
              {copy.email}
            </label>
            <Input
              id="invite-email"
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div {...stylex.props(styles.field)}>
            {props.roleMenu ? (
              <>
                <span aria-hidden {...stylex.props(styles.label)}>
                  {copy.roleColumn}
                </span>
                <ChoiceMenu
                  field
                  label={copy.roleColumn}
                  value={role}
                  options={inviteRoles}
                  onChange={(next) => setRole(next as "admin" | "member")}
                />
              </>
            ) : (
              <>
                <label htmlFor="invite-role" {...stylex.props(styles.label)}>
                  {copy.roleColumn}
                </label>
                <select
                  id="invite-role"
                  value={role}
                  onChange={(event) => setRole(event.target.value as "admin" | "member")}
                  {...stylex.props(fieldStyles.control, styles.select)}
                >
                  {inviteRoles.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
          {props.teamOptions.length > 0 ? (
            <fieldset {...stylex.props(styles.teams)}>
              <legend {...stylex.props(styles.label)}>{copy.teamsToJoin}</legend>
              <div {...stylex.props(styles.checks)}>
                {props.teamOptions.map((team) => (
                  <label
                    key={team.id}
                    htmlFor={`invite-team-${team.id}`}
                    {...stylex.props(styles.check)}
                  >
                    <Checkbox
                      nativeButton
                      render={<button type="button" />}
                      id={`invite-team-${team.id}`}
                      checked={teamIds.includes(team.id)}
                      onCheckedChange={(checked) =>
                        setTeamIds((current) =>
                          checked ? [...current, team.id] : current.filter((id) => id !== team.id),
                        )
                      }
                    />
                    {team.name} ({team.key})
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          <RoleCapabilityTable {...props.capabilities} collapsible defaultOpen={false} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => changeOpen(false)}>
              {copy.cancel}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? copy.sending : copy.sendInvite}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
