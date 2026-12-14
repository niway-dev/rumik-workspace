import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { Button, Field, FieldLabel, Input } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { AuthShell, controlStyles } from "@/components/auth-shell";
import { errorMessage } from "@/lib/convex-errors";
import { slugFromName } from "@/lib/slug";

const styles = stylex.create({
  row: {
    display: "grid",
    gap: "12px",
    gridTemplateColumns: {
      "@media (min-width: 480px)": "1fr 1fr",
      default: "1fr",
    },
  },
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
    <AuthShell
      wide
      title="Create your workspace"
      description="A workspace holds your teams, issues and docs."
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit();
        }}
        {...stylex.props(controlStyles.form)}
      >
        <Field>
          <FieldLabel htmlFor="display-name">Your name</FieldLabel>
          <Input
            id="display-name"
            required
            autoComplete="name"
            placeholder="Ada Lovelace"
            style={controlStyles.input}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
          />
        </Field>
        <div {...stylex.props(styles.row)}>
          <Field>
            <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
            <Input
              id="workspace-name"
              required
              placeholder="Rumik Core"
              style={controlStyles.input}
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
              placeholder="rumik-core"
              spellCheck={false}
              style={[controlStyles.input, controlStyles.mono]}
              value={slug}
              onChange={(event) => {
                setSlug(event.target.value);
                setSlugEdited(true);
              }}
            />
          </Field>
        </div>
        <div {...stylex.props(styles.row)}>
          <Field>
            <FieldLabel htmlFor="issue-prefix">Issue prefix</FieldLabel>
            <Input
              id="issue-prefix"
              required
              maxLength={5}
              placeholder="RMK"
              spellCheck={false}
              style={[controlStyles.input, controlStyles.monoUpper]}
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
              placeholder="CORE"
              spellCheck={false}
              style={[controlStyles.input, controlStyles.monoUpper]}
              value={teamKey}
              onChange={(event) => setTeamKey(event.target.value.toUpperCase())}
            />
          </Field>
        </div>
        <div {...stylex.props(styles.row)}>
          <Field>
            <FieldLabel htmlFor="team-name">First team name</FieldLabel>
            <Input
              id="team-name"
              required
              placeholder="Core"
              style={controlStyles.input}
              value={teamName}
              onChange={(event) => setTeamName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="timezone">Time zone</FieldLabel>
            <Input
              id="timezone"
              required
              placeholder="America/Lima"
              spellCheck={false}
              style={[controlStyles.input, controlStyles.mono]}
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
            />
          </Field>
        </div>
        <p {...stylex.props(controlStyles.hint)}>
          Issues read as <code>PREFIX-123</code>. The prefix and team key take up to five letters.
        </p>
        <Button type="submit" size="lg" style={controlStyles.submit} disabled={submitting}>
          {submitting ? "Creating..." : "Create workspace"}
        </Button>
      </form>
    </AuthShell>
  );
}
