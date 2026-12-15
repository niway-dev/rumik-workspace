import { useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import {
  Button,
  Field,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { AuthShell, controlStyles } from "@/components/auth-shell";
import { errorMessage } from "@/lib/convex-errors";
import { slugFromName } from "@/lib/slug";

import {
  initialsFromName,
  isIssuePrefix,
  isSlug,
  isUppercaseKey,
  keyFromName,
  listTimeZones,
  timeZoneLabel,
  prefixFromName,
  sanitizeKey,
} from "./derive";
import { STEP_LABELS, StoneSteps } from "./stone-steps";
import { WorkspacePreviewCard } from "./workspace-preview-card";

const styles = stylex.create({
  row: {
    display: "grid",
    gap: "12px",
    gridTemplateColumns: {
      "@media (min-width: 480px)": "1fr 1fr",
      default: "1fr",
    },
  },
  actions: {
    alignItems: "center",
    display: "flex",
    gap: "10px",
    justifyContent: "flex-end",
  },
  back: {
    borderRadius: "8px",
    flexShrink: 0,
    height: "36px",
  },
  grow: {
    flexGrow: 1,
    width: "auto",
  },
});

const LAST_STEP = STEP_LABELS.length - 1;

export type OnboardingWizardProps = {
  /** The signed-in person's name, used as the default for step 1. */
  sessionName?: string;
};

export function OnboardingWizard({ sessionName = "" }: OnboardingWizardProps) {
  const navigate = useNavigate();
  const createWorkspace = useMutation(api.workspaces.createWorkspace);
  const [deviceZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const zones = useMemo(() => listTimeZones(deviceZone), [deviceZone]);

  const [step, setStep] = useState(0);
  const [displayName, setDisplayName] = useState(sessionName);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [issuePrefix, setIssuePrefix] = useState("");
  const [prefixEdited, setPrefixEdited] = useState(false);
  const [teamName, setTeamName] = useState("Core");
  const [teamKey, setTeamKey] = useState(() => keyFromName("Core"));
  const [keyEdited, setKeyEdited] = useState(false);
  const [timezone, setTimezone] = useState(deviceZone);
  const [submitting, setSubmitting] = useState(false);

  // The session loads after the first paint. Fill the name once it arrives, never over a typed one.
  useEffect(() => {
    setDisplayName((current) => current || sessionName);
  }, [sessionName]);

  const valid = [
    displayName.trim() !== "",
    name.trim() !== "" && isSlug(slug) && isIssuePrefix(issuePrefix),
    teamName.trim() !== "" && isUppercaseKey(teamKey),
    timezone !== "",
  ][step];
  const isLast = step === LAST_STEP;

  const onName = (value: string) => {
    setName(value);
    if (!slugEdited) setSlug(slugFromName(value));
    if (!prefixEdited) setIssuePrefix(prefixFromName(value));
  };

  const onTeamName = (value: string) => {
    setTeamName(value);
    if (!keyEdited) setTeamKey(keyFromName(value));
  };

  const create = async () => {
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

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || submitting) return;
    if (isLast) void create();
    else setStep(step + 1);
  };

  return (
    <AuthShell
      wide
      title="Create your workspace"
      description="A workspace holds your teams, issues and docs."
    >
      <StoneSteps current={step} />
      <form onSubmit={onSubmit} {...stylex.props(controlStyles.form)}>
        {step === 0 && (
          <>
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
            <p {...stylex.props(controlStyles.hint)}>How teammates and agents see you.</p>
          </>
        )}

        {step === 1 && (
          <>
            <div {...stylex.props(styles.row)}>
              <Field>
                <FieldLabel htmlFor="workspace-name">Workspace name</FieldLabel>
                <Input
                  id="workspace-name"
                  required
                  placeholder="Rumik Core"
                  style={controlStyles.input}
                  value={name}
                  onChange={(event) => onName(event.target.value)}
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
                onChange={(event) => {
                  setIssuePrefix(sanitizeKey(event.target.value));
                  setPrefixEdited(true);
                }}
              />
            </Field>
            <p {...stylex.props(controlStyles.hint)}>
              Every issue starts with it: <code>{issuePrefix || "CS"}-1</code>,{" "}
              <code>{issuePrefix || "CS"}-2</code>. Two to five capital letters.
            </p>
          </>
        )}

        {step === 2 && (
          <>
            <div {...stylex.props(styles.row)}>
              <Field>
                <FieldLabel htmlFor="team-name">First team name</FieldLabel>
                <Input
                  id="team-name"
                  required
                  placeholder="Core"
                  style={controlStyles.input}
                  value={teamName}
                  onChange={(event) => onTeamName(event.target.value)}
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
                  onChange={(event) => {
                    setTeamKey(sanitizeKey(event.target.value));
                    setKeyEdited(true);
                  }}
                />
              </Field>
            </div>
            <p {...stylex.props(controlStyles.hint)}>
              A short code for the team, used in links and menus, like <code>/team/CORE</code>.
              Issues keep the workspace prefix.
            </p>
          </>
        )}

        {step === 3 && (
          <>
            <Field>
              <FieldLabel htmlFor="timezone">Time zone</FieldLabel>
              <Select
                value={timezone}
                onValueChange={(value) => {
                  if (value) setTimezone(value);
                }}
              >
                <SelectTrigger id="timezone" style={[controlStyles.input, controlStyles.mono]}>
                  <SelectValue>{(value: string) => timeZoneLabel(value)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {zones.map((zone) => (
                    <SelectItem key={zone} value={zone}>
                      {timeZoneLabel(zone)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <p {...stylex.props(controlStyles.hint)}>
              Decides which day is Today for members who haven't set their own zone, and when
              sprints close. Each person can change theirs later.
            </p>
          </>
        )}

        <WorkspacePreviewCard
          workspaceName={name}
          slug={slug}
          issuePrefix={issuePrefix}
          teamName={teamName}
          teamKey={teamKey}
          initials={initialsFromName(displayName)}
        />

        <div {...stylex.props(styles.actions)}>
          {step > 0 && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              style={styles.back}
              onClick={() => setStep(step - 1)}
              disabled={submitting}
            >
              Back
            </Button>
          )}
          <Button
            type="submit"
            size="lg"
            style={[controlStyles.submit, styles.grow]}
            disabled={!valid || submitting}
          >
            {isLast ? (submitting ? "Creating..." : "Create workspace") : "Next"}
          </Button>
        </div>
      </form>
    </AuthShell>
  );
}
