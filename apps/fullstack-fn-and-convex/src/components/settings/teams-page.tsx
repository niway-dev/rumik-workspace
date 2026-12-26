import { useState, type FormEvent } from "react";
import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  Input,
  SettingsTable,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceDirectory } from "@rumik/sync-react";

import Loader from "@/components/loader";
import { WebSettingsPage } from "@/components/settings/web-settings-page";
import { errorData, errorMessage } from "@/lib/convex-errors";

const styles = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: "16px" },
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.label },
  link: {
    color: v5.ink,
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  open: { display: "flex", justifyContent: "flex-end" },
  note: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  noteLink: { color: v5.ink, textDecorationLine: "underline" },
});

function NewTeamDialog({ workspaceId, onClose }: { workspaceId: string; onClose(): void }) {
  const createTeam = useMutation(api.teams.createTeam);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState<{ field: string; message: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || name.trim() === "" || key === "") return;
    setSaving(true);
    setIssue(null);
    try {
      await createTeam({ workspaceId, name: name.trim(), key });
      toast.success("Team created");
      onClose();
    } catch (error) {
      const data = errorData(error);
      if (data?.field === "name" || data?.field === "key") {
        setIssue({ field: data.field, message: errorMessage(error) });
      } else {
        toast.error(errorMessage(error));
      }
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <form noValidate onSubmit={(event) => void submit(event)} {...stylex.props(styles.form)}>
          <DialogHeader>
            <DialogTitle>New team</DialogTitle>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="new-team-name">Name</FieldLabel>
            <Input
              id="new-team-name"
              value={name}
              aria-invalid={issue?.field === "name" || undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {issue?.field === "name" ? <FieldError>{issue.message}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel htmlFor="new-team-key">Key (2 to 5 capital letters)</FieldLabel>
            <Input
              id="new-team-key"
              value={key}
              maxLength={5}
              spellCheck={false}
              style={styles.mono}
              aria-invalid={issue?.field === "key" || undefined}
              onChange={(event) => setKey(event.target.value.toUpperCase())}
            />
            {issue?.field === "key" ? <FieldError>{issue.message}</FieldError> : null}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={saving || name.trim() === "" || key === ""}>
              {saving ? "Creating…" : "Create team"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The workspace's teams. Admins see every team and can add one; members see the ones they are in. */
export function TeamsSettingsPage({
  slug,
  workspaceId,
  isAdmin,
}: {
  slug: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const [creating, setCreating] = useState(false);
  const shown = teams.data?.filter((team) => isAdmin || team.isMember);
  // Leads and head counts come from the replica's roster, as on the Workspace page.
  const directory = useWorkspaceDirectory({ agents: undefined });
  const roster = new Map(
    directory.state === "ready" ? directory.teams.map((team) => [team.id, team]) : [],
  );

  return (
    <WebSettingsPage
      page="teams"
      {...(isAdmin
        ? {
            action: (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus size={14} aria-hidden />
                New team
              </Button>
            ),
          }
        : {})}
    >
      {shown === undefined ? (
        <Loader />
      ) : (
        <SettingsTable
          settingId="team-list"
          label="Teams"
          columns={[
            { key: "name", header: "Team", width: "34%" },
            { key: "key", header: "Key", width: "14%" },
            { key: "lead", header: "Lead", width: "24%" },
            { key: "members", header: "Members", width: "14%" },
            { key: "open", header: "" },
          ]}
          rows={shown.map((team) => {
            const params = { slug, teamKey: team.key };
            const entry = roster.get(team.teamId);
            return {
              id: team.teamId,
              cells: [
                <Link
                  key="name"
                  to="/w/$slug/team/$teamKey/settings"
                  params={params}
                  {...stylex.props(styles.link)}
                >
                  {team.name}
                </Link>,
                <span key="key" {...stylex.props(styles.mono)}>
                  {team.key}
                </span>,
                entry?.leads.map((lead) => lead.displayName).join(", ") || "—",
                entry?.memberCount ?? "—",
                <span key="open" {...stylex.props(styles.open)}>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Settings of ${team.name}`}
                    render={<Link to="/w/$slug/team/$teamKey/settings" params={params} />}
                  >
                    Settings
                  </Button>
                </span>,
              ],
            };
          })}
          empty={isAdmin ? "No teams yet." : "You are not in a team yet."}
        />
      )}
      <p {...stylex.props(styles.note)}>
        To browse, join or request a team, open the{" "}
        <Link
          to="/w/$slug/workspace"
          params={{ slug }}
          hash="teams"
          {...stylex.props(styles.noteLink)}
        >
          Workspace page
        </Link>
        .
      </p>
      {creating ? (
        <NewTeamDialog workspaceId={workspaceId} onClose={() => setCreating(false)} />
      ) : null}
    </WebSettingsPage>
  );
}
