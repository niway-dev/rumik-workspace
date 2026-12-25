import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { MoreHorizontal } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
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
import { Chip } from "../chip";
import { PageHeader } from "../page-header";
import { RoleCapabilityTable, type RoleCapabilityTableProps } from "./role-capability-table";
import { Section } from "./section";

const styles = stylex.create({
  page: { boxSizing: "border-box", maxWidth: "860px", padding: "16px" },
  table: { borderCollapse: "collapse", fontSize: typeScale.ui, width: "100%" },
  th: {
    color: v5.ink3,
    fontSize: typeScale.small,
    fontWeight: 500,
    padding: "6px 8px",
    textAlign: "left",
  },
  td: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink,
    padding: "6px 8px",
    verticalAlign: "middle",
  },
  muted: { color: v5.ink3, fontSize: typeScale.small },
  chips: { display: "flex", flexWrap: "wrap", gap: "4px" },
  select: { height: "32px", paddingInline: "8px" },
  rowSelect: { height: "28px", paddingInline: "6px" },
  field: { display: "flex", flexDirection: "column", gap: "4px", marginBottom: "12px" },
  label: { color: v5.ink2, fontSize: typeScale.small },
  teams: { borderStyle: "none", margin: 0, marginBlockEnd: "12px", padding: 0 },
  checks: { display: "flex", flexWrap: "wrap", gap: "12px" },
  check: { alignItems: "center", display: "flex", fontSize: typeScale.ui, gap: "6px" },
  linkBanner: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    marginBottom: "16px",
  },
  linkBox: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderRadius: radii.chip,
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    gap: "8px",
    padding: "8px",
    wordBreak: "break-all",
  },
  error: { color: v5.danger, fontSize: typeScale.small },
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
  /** When it expires, as the app words it (for example "expires in 6 days"). */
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
  capabilities: Pick<RoleCapabilityTableProps, "rows" | "roles">;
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
};

const ROLE_LABEL: Record<MemberRoleValue, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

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
): string | null {
  const onlyAdmin =
    action.kind === "demote" && action.member.role === "owner" && action.nextRole === "admin";
  const qualifier = onlyAdmin ? "admin " : "";
  if (!invitationsLoaded) {
    return `Any unused ${qualifier}invitations they created will stop working.`;
  }
  const count = invitations.filter(
    (invitation) =>
      !invitation.expired &&
      invitation.invitedBy === action.member.id &&
      (!onlyAdmin || invitation.role === "admin"),
  ).length;
  if (count === 0) return null;
  const noun = count === 1 ? "invitation" : "invitations";
  return `${count} unused ${qualifier}${noun} they created will stop working.`;
}

function confirmationCopy(
  action: PendingAction,
  invitations: MembersSettingsInvitation[],
  invitationsLoaded: boolean,
): { title: string; description: string; confirmLabel: string; destructive: boolean } {
  const inviteSentence = invitationRevocationSentence(action, invitations, invitationsLoaded);
  const withInvite = (base: string) =>
    inviteSentence === null ? base : `${base} ${inviteSentence}`;
  if (action.kind === "remove") {
    return {
      title: `Remove ${action.member.displayName} from workspace?`,
      description: withInvite(
        "They will lose access to this workspace and its teams, and their agents' keys will stop working.",
      ),
      confirmLabel: "Remove",
      destructive: true,
    };
  }
  if (action.kind === "suspend") {
    return {
      title: `Suspend ${action.member.displayName}?`,
      description: withInvite(
        "They will lose access until restored, and their agents' keys will stop working.",
      ),
      confirmLabel: "Suspend",
      destructive: true,
    };
  }
  const base =
    action.member.role === "owner" && action.nextRole === "admin"
      ? "They will no longer be able to manage workspace owners, change roles, or invite admins."
      : "They will lose workspace admin permissions.";
  return {
    title: `Change ${action.member.displayName}'s role to ${ROLE_LABEL[action.nextRole]}?`,
    description: withInvite(base),
    confirmLabel: "Change role",
    destructive: false,
  };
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
  const isOwner = viewerRole === "owner";
  // An ordinary member reads the list; managing people is for owners and admins.
  const canManage = viewerRole === "owner" || viewerRole === "admin";
  const invitationsLoaded = (props.invitationsState ?? "ready") === "ready";
  const confirmation =
    pendingAction === null
      ? null
      : confirmationCopy(pendingAction, props.invitations, invitationsLoaded);
  const people = `${members.length} ${members.length === 1 ? "person" : "people"}`;
  const hint =
    props.agentCount === undefined
      ? people
      : `${people} · ${props.agentCount} ${props.agentCount === 1 ? "agent" : "agents"}`;

  return (
    <>
      <PageHeader
        title="Members"
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setInviteOpen(true)}>
              Invite
            </Button>
          ) : undefined
        }
      />
      <div {...stylex.props(styles.page)}>
        {props.error ? (
          <p role="alert" {...stylex.props(styles.error)}>
            {props.error}
          </p>
        ) : null}
        {props.createdLink ? (
          <div {...stylex.props(styles.linkBanner)}>
            {props.createdNotice ? (
              <p {...stylex.props(styles.muted)} style={{ margin: 0 }}>
                {props.createdNotice}
              </p>
            ) : null}
            <div {...stylex.props(styles.linkBox)}>
              <span>{props.createdLink}</span>
              <Button
                size="xs"
                variant="outline"
                onClick={() => props.onCopyLink(props.createdLink!)}
              >
                Copy link
              </Button>
            </div>
          </div>
        ) : null}

        <Section title="People" hint={hint}>
          <table aria-label="Members" {...stylex.props(styles.table)}>
            <thead>
              <tr>
                <th {...stylex.props(styles.th)}>Member</th>
                <th {...stylex.props(styles.th)}>Role</th>
                <th {...stylex.props(styles.th)}>Teams</th>
                <th {...stylex.props(styles.th)}>Status</th>
                <th {...stylex.props(styles.th)}>
                  <span style={{ position: "absolute", left: "-9999px" }}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => {
                const isSelf = member.id === viewerId;
                // An admin cannot act on an owner, and nobody acts on themselves from here.
                const canAct = canManage && !isSelf && (member.role !== "owner" || isOwner);
                const removeReasonId = `${idPrefix}-remove-owner-${member.id}`;
                return (
                  <tr key={member.id}>
                    <td {...stylex.props(styles.td)}>
                      {member.displayName}
                      {isSelf ? " (you)" : ""}
                      {member.email === undefined ? null : (
                        <div {...stylex.props(styles.muted)}>{member.email}</div>
                      )}
                    </td>
                    <td {...stylex.props(styles.td)}>
                      {isOwner && !isSelf ? (
                        <select
                          aria-label={`Role of ${member.displayName}`}
                          value={member.role}
                          onChange={(event) => {
                            const next = event.target.value as MemberRoleValue;
                            if (next === member.role) return;
                            if (ROLE_RANK[next] < ROLE_RANK[member.role]) {
                              askToConfirm({
                                kind: "demote",
                                member,
                                nextRole: next as "admin" | "member",
                              });
                              return;
                            }
                            props.onChangeRole(member.id, next);
                          }}
                          {...stylex.props(fieldStyles.control, styles.rowSelect)}
                        >
                          <option value="owner">Owner</option>
                          <option value="admin">Admin</option>
                          <option value="member">Member</option>
                        </select>
                      ) : (
                        ROLE_LABEL[member.role]
                      )}
                    </td>
                    <td {...stylex.props(styles.td)}>
                      <div {...stylex.props(styles.chips)}>
                        {member.teams.map((team) => (
                          <Chip key={team.id}>{team.key}</Chip>
                        ))}
                      </div>
                    </td>
                    <td {...stylex.props(styles.td)}>
                      {member.status === "suspended" ? "Suspended" : "Active"}
                    </td>
                    <td {...stylex.props(styles.td)}>
                      {canAct ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={`Actions for ${member.displayName}`}
                              />
                            }
                          >
                            <MoreHorizontal aria-hidden />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {member.status === "suspended" ? (
                              <DropdownMenuItem onClick={() => props.onReactivate(member.id)}>
                                Restore access
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem
                                onClick={() => askToConfirm({ kind: "suspend", member })}
                              >
                                Suspend
                              </DropdownMenuItem>
                            )}
                            {member.role === "owner" ? (
                              <>
                                <DropdownMenuItem disabled aria-describedby={removeReasonId}>
                                  Remove from workspace
                                </DropdownMenuItem>
                                <p id={removeReasonId} {...stylex.props(styles.menuHint)}>
                                  Change this owner&apos;s role first.
                                </p>
                              </>
                            ) : (
                              <DropdownMenuItem
                                variant="destructive"
                                onClick={() => askToConfirm({ kind: "remove", member })}
                              >
                                Remove from workspace
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Section>

        {canManage ? (
          <Section title="Pending invitations" hint={`${props.invitations.length}`}>
            {props.invitationsState === "unavailable" ? (
              <p {...stylex.props(styles.muted)}>Invitations need a connection to show here.</p>
            ) : props.invitationsState === "loading" ? (
              <p {...stylex.props(styles.muted)}>Loading invitations...</p>
            ) : props.invitationsState === "error" ? (
              <p {...stylex.props(styles.muted)}>The invitations could not be loaded.</p>
            ) : props.invitations.length === 0 ? (
              <p {...stylex.props(styles.muted)}>No pending invitation.</p>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {props.invitations.map((invitation) => (
                  <li
                    key={invitation.id}
                    style={{
                      alignItems: "center",
                      display: "flex",
                      gap: "8px",
                      paddingBlock: "6px",
                    }}
                  >
                    <span style={{ flexGrow: 1 }}>{invitation.email}</span>
                    <Chip>{ROLE_LABEL[invitation.role]}</Chip>
                    {invitation.teams.map((team) => (
                      <Chip key={team.id}>{team.key}</Chip>
                    ))}
                    {invitation.expired ? (
                      <Chip>Expired</Chip>
                    ) : invitation.expiresLabel === undefined ? null : (
                      <span {...stylex.props(styles.muted)}>{invitation.expiresLabel}</span>
                    )}
                    {invitation.link === undefined ? null : (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => props.onCopyLink(invitation.link!)}
                      >
                        Copy link
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => props.onRevokeInvitation(invitation.id)}
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        ) : null}
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title ?? ""}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description ?? ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>Cancel</AlertDialogCancel>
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
              {confirmation?.confirmLabel ?? "Confirm"}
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
  onInvite: (input: InviteInput) => void | boolean | Promise<unknown>;
};

function InviteDialog(props: InviteDialogProps) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "member">("member");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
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
      setInviteError(cause instanceof Error ? cause.message : "The invitation was refused");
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
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite someone</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit}>
          {inviteError === null ? null : (
            <p role="alert" {...stylex.props(styles.error)}>
              {inviteError}
            </p>
          )}
          <div {...stylex.props(styles.field)}>
            <label htmlFor="invite-email" {...stylex.props(styles.label)}>
              Email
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
            <label htmlFor="invite-role" {...stylex.props(styles.label)}>
              Role
            </label>
            <select
              id="invite-role"
              value={role}
              onChange={(event) => setRole(event.target.value as "admin" | "member")}
              {...stylex.props(fieldStyles.control, styles.select)}
            >
              <option value="member">Member</option>
              {props.canInviteAdmin ? <option value="admin">Admin</option> : null}
            </select>
          </div>
          {props.teamOptions.length > 0 ? (
            <fieldset {...stylex.props(styles.teams)}>
              <legend {...stylex.props(styles.label)}>Teams to join</legend>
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
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? "Sending..." : "Send invite"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
