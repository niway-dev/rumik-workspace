import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import {
  Button,
  Chip,
  CommandBox,
  Field,
  FieldLabel,
  Input,
  SettingsGroup,
  SettingsRow,
  Switch,
  isSafePullRequestUrl,
} from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { FormRow, Muted } from "@/components/page";
import { errorMessage } from "@/lib/convex-errors";
import { settingText } from "@/lib/settings/settings-text";
import { goToGitHub, postManifestToGitHub } from "./navigation";
import { returnPathOf } from "./github-search";

type Props = {
  workspaceId: string;
  slug: string;
  /** Only the owner can create the App, install it or disconnect it; an admin reads the state. */
  isOwner: boolean;
  /** An owner or admin, who opens any team's settings; others open their own teams'. */
  isAdmin: boolean;
};

const styles = stylex.create({
  block: {
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    paddingBlock: "14px",
    paddingInline: "16px",
  },
  body: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.55, margin: 0 },
  check: {
    alignItems: "center",
    display: "inline-flex",
    fontSize: typeScale.label,
    gap: "8px",
  },
  works: { color: v5.ink, fontSize: typeScale.label, lineHeight: 1.55, margin: 0 },
  code: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  statusMessage: { display: "block" },
  link: { color: v5.ink, textDecorationLine: "underline" },
  summary: { color: v5.ink2, cursor: "pointer", fontSize: typeScale.label, fontWeight: 500 },
  operatorBody: { display: "flex", flexDirection: "column", gap: "8px", marginTop: "10px" },
});

/** Matches `GITHUB_APP_ENV_KEYS` in `packages/convex-api/convex/lib/githubCrypto.ts`, all-or-none. */
const GITHUB_APP_ENV_NAMES = [
  "GITHUB_APP_ID",
  "GITHUB_APP_SLUG",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
] as const;

const MANIFEST_SETUP_COMMANDS = [
  "cd packages/convex-api",
  "# Add --prod to target the production deployment.",
  "bunx convex env set GITHUB_APP_MANIFEST_SETUP_ENABLED true",
  "# Optional: uncomment to let only these workspace owners create the App",
  '# bunx convex env set INSTANCE_OPERATOR_EMAILS "you@example.com"',
].join("\n");

// Unquoted placeholders and the piped key: `docs/features/github-integration.md`, Decisions.
const CREDENTIAL_COMMANDS = [
  "cd packages/convex-api",
  "# Add --prod to each command to target the production deployment.",
  ...GITHUB_APP_ENV_NAMES.map((name) => {
    if (name === "GITHUB_APP_PRIVATE_KEY") {
      return "cat <app-private-key.pem> | bunx convex env set GITHUB_APP_PRIVATE_KEY";
    }
    const placeholder = name.slice("GITHUB_APP_".length).toLowerCase().replaceAll("_", "-");
    return `bunx convex env set ${name} <${placeholder}>`;
  }),
].join("\n");

const STATUS_LABEL = { active: "Active", degraded: "Degraded", suspended: "Suspended" } as const;
const STATUS_DOT = { active: v5.live, degraded: v5.dink, suspended: v5.danger } as const;

async function attempt(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    toast.error(errorMessage(error));
  }
}

function CredentialCommands() {
  return (
    <>
      <p {...stylex.props(styles.body)}>
        Replace every <code {...stylex.props(styles.code)}>{"<placeholder>"}</code> first; a line
        left unedited fails and sets nothing. Set all six or none: a partial set turns the
        integration off.
      </p>
      <CommandBox
        text={CREDENTIAL_COMMANDS}
        ariaLabel="GitHub App credential commands"
        label="Copy credential commands"
      />
    </>
  );
}

function UnconfiguredApp() {
  return (
    <div {...stylex.props(styles.block)}>
      <p {...stylex.props(styles.body)}>
        Connect a read-only GitHub App so pull requests that name an issue key link automatically
        and move the issue by your status rules — like Linear&apos;s GitHub integration. Rumik never
        writes to GitHub.
      </p>
      <p {...stylex.props(styles.works)}>
        Branch names already work without it: copy{" "}
        <code {...stylex.props(styles.code)}>{"{type}/{key}-{slug}"}</code> from any issue with{" "}
        <strong>Copy branch name</strong> or the{" "}
        <code {...stylex.props(styles.code)}>Cmd/Ctrl+Shift+.</code> shortcut.
      </p>
      <details>
        <summary {...stylex.props(styles.summary)}>For instance operators / self-hosting</summary>
        <div {...stylex.props(styles.operatorBody)}>
          <p {...stylex.props(styles.body)}>
            A workspace owner can create the App here once the one-click Manifest Flow is enabled on
            your Convex deployment; reload this page after enabling it. If it is already enabled,
            this account cannot use it: it needs the owner role and, when{" "}
            <code {...stylex.props(styles.code)}>INSTANCE_OPERATOR_EMAILS</code> is set, an address
            on that comma-separated list.
          </p>
          <CommandBox
            text={MANIFEST_SETUP_COMMANDS}
            ariaLabel="Manifest setup commands"
            label="Copy manifest setup commands"
          />
          <p {...stylex.props(styles.body)}>
            Or set all six <code {...stylex.props(styles.code)}>GITHUB_APP_*</code> credentials
            instead of using the Manifest Flow.
          </p>
          <CredentialCommands />
        </div>
      </details>
    </div>
  );
}

/** One button per team the viewer can open, each to that team's repositories and rules. */
function TeamGitHubLinks({ workspaceId, slug, isAdmin }: Omit<Props, "isOwner">) {
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const shown = teams.data?.filter((team) => isAdmin || team.isMember);
  return (
    <>
      {shown?.map((team) => (
        <Button
          key={team.teamId}
          variant="outline"
          size="sm"
          render={
            <Link
              to="/w/$slug/team/$teamKey/settings/github"
              params={{ slug, teamKey: team.key }}
            />
          }
        >
          {team.name}
        </Button>
      ))}
    </>
  );
}

/** Settings → Integrations: the GitHub App's state, the Manifest Flow (self-hosted only), and this workspace's connected accounts. */
export function IntegrationsSettings({ workspaceId, slug, isOwner, isAdmin }: Props) {
  const status = useQuery(convexQuery(api.github.getSetupStatus, { workspaceId }));
  const startManifest = useMutation(api.github.startManifestSetup);
  const startInstall = useMutation(api.github.startInstallation);
  const disconnect = useMutation(api.github.disconnectInstallation);
  const [orgLogin, setOrgLogin] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const returnPath = returnPathOf(slug, "settings/integrations");
  const appText = settingText("github-app");
  const repositoriesText = settingText("github-repositories");

  const data = status.data;
  if (status.isError) {
    return (
      <SettingsGroup title="GitHub" scope="workspace">
        <SettingsRow
          settingId="github-app"
          label={appText.label}
          hint="Could not load GitHub integration status. Reload to try again."
        />
      </SettingsGroup>
    );
  }
  if (data === undefined) return null;
  const hasInstallation = data.installations.length > 0;
  const isCloud = data.instanceMode === "cloud";
  const appLink = isSafePullRequestUrl(data.appHtmlUrl ?? undefined) ? data.appHtmlUrl : null;

  return (
    <SettingsGroup title="GitHub" scope="workspace">
      <SettingsRow settingId="github-app" label={appText.label} hint={appText.hint}>
        {isCloud ? (
          data.configured ? null : (
            <Chip>Unavailable</Chip>
          )
        ) : data.problem === "PARTIAL_ENV_CONFIG" ? (
          <Chip>Half set up</Chip>
        ) : data.configured ? (
          <>
            {appLink === null ? (
              <span>{data.appSlug ?? "GitHub App"}</span>
            ) : (
              <a href={appLink} {...stylex.props(styles.link)}>
                {data.appSlug}
              </a>
            )}
            <Chip>{data.source === "env" ? "Environment" : "Manifest"}</Chip>
          </>
        ) : (
          <Chip>Not set up on this instance</Chip>
        )}
      </SettingsRow>

      {isCloud && !data.configured ? (
        <div {...stylex.props(styles.block)}>
          <p {...stylex.props(styles.body)}>
            GitHub is not available on Rumik Cloud right now. Try again later; branch names keep
            working without it.
          </p>
        </div>
      ) : data.problem === "PARTIAL_ENV_CONFIG" ? (
        <div {...stylex.props(styles.block)}>
          <p {...stylex.props(styles.body)}>
            The deployment sets only some of the GitHub App variables, so the integration is off. An
            operator must set all six <code>GITHUB_APP_*</code> credentials or none.
          </p>
          <details>
            <summary {...stylex.props(styles.summary)}>
              For instance operators / self-hosting
            </summary>
            <div {...stylex.props(styles.operatorBody)}>
              <CredentialCommands />
            </div>
          </details>
        </div>
      ) : data.configured ? (
        <>
          {data.installations.map((installation) => (
            <SettingsRow
              key={installation.installationId}
              label={installation.accountLogin}
              hint={
                <>
                  {installation.accountType === "Organization"
                    ? "Organization"
                    : "Personal account"}
                  {installation.statusMessage === null ? null : (
                    <span {...stylex.props(styles.statusMessage)}>
                      {installation.statusMessage}
                    </span>
                  )}
                </>
              }
            >
              <Chip dotColor={STATUS_DOT[installation.status]}>
                {STATUS_LABEL[installation.status]}
              </Chip>
              {isOwner ? (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Disconnect ${installation.accountLogin}`}
                  onClick={() =>
                    void attempt(async () => {
                      await disconnect({
                        workspaceId,
                        installationId: installation.installationId,
                      });
                      toast.success(`${installation.accountLogin} disconnected`);
                    })
                  }
                >
                  Disconnect
                </Button>
              ) : null}
            </SettingsRow>
          ))}
          {hasInstallation && !isOwner ? null : (
            <SettingsRow
              label={hasInstallation ? "Another GitHub account" : "GitHub account"}
              hint={
                hasInstallation
                  ? "Add another organization or your personal account."
                  : isOwner
                    ? "Choose an organization or your personal account, then the repositories Rumik can read."
                    : "No GitHub account is connected yet. Only the workspace owner can connect one."
              }
            >
              {isOwner ? (
                <Button
                  variant={hasInstallation ? "outline" : "default"}
                  size="sm"
                  onClick={() =>
                    void attempt(async () => {
                      const { installUrl } = await startInstall({ workspaceId, returnPath });
                      goToGitHub(installUrl);
                    })
                  }
                >
                  {hasInstallation ? "Connect another account" : "Connect GitHub"}
                </Button>
              ) : null}
            </SettingsRow>
          )}
        </>
      ) : data.manifestSetupAllowed ? (
        <div {...stylex.props(styles.block)}>
          <Muted>
            Not configured. Create the App on GitHub with the manifest below: it asks for read-only
            access to pull requests, metadata and organization members, and Rumik never writes to
            GitHub.
          </Muted>
          <FormRow
            onSubmit={() =>
              void attempt(async () => {
                const login = orgLogin.trim();
                const { formActionUrl, manifestJson } = await startManifest({
                  workspaceId,
                  returnPath,
                  ...(login === "" ? {} : { orgLogin: login, isPublic }),
                });
                postManifestToGitHub(formActionUrl, manifestJson);
              })
            }
          >
            <Field>
              <FieldLabel htmlFor="github-org">GitHub organization (optional)</FieldLabel>
              <Input
                id="github-org"
                value={orgLogin}
                placeholder="acme (blank: your personal account)"
                onChange={(event) => setOrgLogin(event.target.value)}
              />
            </Field>
            {orgLogin.trim() === "" ? null : (
              <label htmlFor="github-public" {...stylex.props(styles.check)}>
                <Switch
                  id="github-public"
                  aria-label="Public App (installable by other organizations)"
                  nativeButton
                  render={<button type="button" />}
                  checked={isPublic}
                  onCheckedChange={(checked) => setIsPublic(checked)}
                />
                Public App (installable by other organizations)
              </label>
            )}
            <Button type="submit" size="sm">
              Create GitHub App
            </Button>
          </FormRow>
          <Muted>
            Under your personal account the App is public so it can be installed on an organization.
            Registered directly under an organization it stays private unless you turn that on.
          </Muted>
        </div>
      ) : (
        <UnconfiguredApp />
      )}

      <SettingsRow
        settingId="github-repositories"
        label={repositoriesText.label}
        hint={repositoriesText.hint}
      >
        <TeamGitHubLinks workspaceId={workspaceId} slug={slug} isAdmin={isAdmin} />
      </SettingsRow>
    </SettingsGroup>
  );
}
