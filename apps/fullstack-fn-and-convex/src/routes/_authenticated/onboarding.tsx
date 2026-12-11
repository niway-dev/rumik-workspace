import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  FieldLabel,
  Input,
} from "@rumik/web-ui";
import { tokens } from "@rumik/tokens/tokens.stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { errorMessage } from "@/lib/convex-errors";
import { slugFromName } from "@/lib/slug";

const styles = stylex.create({
  page: {
    alignItems: "center",
    display: "flex",
    justifyContent: "center",
    minHeight: "100svh",
    paddingInline: tokens.space4,
  },
  card: { maxWidth: "440px", width: "100%" },
  form: { display: "flex", flexDirection: "column", gap: tokens.space4 },
});

export const Route = createFileRoute("/_authenticated/onboarding")({
  component: OnboardingPage,
});

function OnboardingPage() {
  const navigate = useNavigate();
  const createWorkspace = useMutation(api.workspaces.createWorkspace);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [issuePrefix, setIssuePrefix] = useState("");
  const [teamKey, setTeamKey] = useState("");
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [displayName, setDisplayName] = useState("");
  const [teamName, setTeamName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async () => {
    setSubmitting(true);
    try {
      const created = await createWorkspace({
        name,
        slug,
        issuePrefix,
        timezone,
        displayName,
        firstTeam: { name: teamName, key: teamKey },
      });
      await navigate({ to: "/w/$slug", params: { slug: created.slug } });
    } catch (error) {
      toast.error(errorMessage(error));
      setSubmitting(false);
    }
  };

  return (
    <main {...stylex.props(styles.page)}>
      <Card style={styles.card}>
        <CardHeader>
          <CardTitle>Create your workspace</CardTitle>
          <CardDescription>A workspace holds your teams, issues and docs.</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void onSubmit();
            }}
            {...stylex.props(styles.form)}
          >
            <Field>
              <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
              <Input
                id="workspace-name"
                required
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (!slugEdited) setSlug(slugFromName(event.target.value));
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="workspace-slug">URL slug</FieldLabel>
              <Input
                id="workspace-slug"
                required
                value={slug}
                onChange={(event) => {
                  setSlug(event.target.value);
                  setSlugEdited(true);
                }}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="issue-prefix">Issue prefix</FieldLabel>
              <Input
                id="issue-prefix"
                required
                maxLength={5}
                value={issuePrefix}
                onChange={(event) => setIssuePrefix(event.target.value.toUpperCase())}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="team-key">Team key</FieldLabel>
              <Input
                id="team-key"
                required
                maxLength={5}
                value={teamKey}
                onChange={(event) => setTeamKey(event.target.value.toUpperCase())}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="timezone">Time zone</FieldLabel>
              <Input
                id="timezone"
                required
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="display-name">Your name</FieldLabel>
              <Input
                id="display-name"
                required
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="team-name">First team name</FieldLabel>
              <Input
                id="team-name"
                required
                value={teamName}
                onChange={(event) => setTeamName(event.target.value)}
              />
            </Field>
            <Button type="submit" disabled={submitting}>
              Create workspace
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
