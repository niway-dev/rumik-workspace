import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Chip, Field, FieldLabel, Input, isSafePullRequestUrl } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { Actions, FormRow, Grow, List, Muted, Row, Section } from "@/components/page";
import { errorMessage } from "@/lib/convex-errors";
import { goToGitHub, postManifestToGitHub } from "./navigation";
import { returnPathOf } from "./github-search";

type Props = {
  workspaceId: string;
  slug: string;
  /** Only the owner can create the App, install it or disconnect it; an admin reads the state. */
  isOwner: boolean;
};

const STATUS_LABEL = { active: "Active", degraded: "Degraded", suspended: "Suspended" } as const;
const STATUS_DOT = { active: "#4CC38A", degraded: "#D9A04A", suspended: "#E07A7A" } as const;

async function attempt(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    toast.error(errorMessage(error));
  }
}

/** Settings → Integrations: the GitHub App's state, the Manifest Flow, and this workspace's installation. */
export function IntegrationsSettings({ workspaceId, slug, isOwner }: Props) {
  const status = useQuery(convexQuery(api.github.getSetupStatus, { workspaceId }));
  const startManifest = useMutation(api.github.startManifestSetup);
  const startInstall = useMutation(api.github.startInstallation);
  const disconnect = useMutation(api.github.disconnectInstallation);
  const [orgLogin, setOrgLogin] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const returnPath = returnPathOf(slug, "settings/integrations");

  const data = status.data;
  if (status.isError) {
    return (
      <Section title="GitHub App">
        <Muted>Could not load GitHub integration status. Reload to try again.</Muted>
      </Section>
    );
  }
  if (data === undefined) return null;
  const installation = data.installation;
  const appLink = isSafePullRequestUrl(data.appHtmlUrl ?? undefined) ? data.appHtmlUrl : null;

  return (
    <>
      <Section title="GitHub App">
        {data.problem === "PARTIAL_ENV_CONFIG" ? (
          <Muted>
            The deployment sets only some of the GitHub App variables, so the integration is off. An
            operator must set all six <code>GITHUB_APP_*</code> credentials or none.
          </Muted>
        ) : data.configured ? (
          <Row>
            <Grow>
              {appLink === null ? (
                (data.appSlug ?? "GitHub App")
              ) : (
                <a href={appLink}>{data.appSlug}</a>
              )}
            </Grow>
            <Chip>{data.source === "env" ? "Environment" : "Manifest"}</Chip>
          </Row>
        ) : data.manifestSetupAllowed ? (
          <>
            <Muted>
              Not configured. Create the App on GitHub with the manifest below: it asks for
              read-only access to pull requests, metadata and organization members, and Rumik never
              writes to GitHub.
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
                <label>
                  <input
                    type="checkbox"
                    checked={isPublic}
                    onChange={(event) => setIsPublic(event.target.checked)}
                  />{" "}
                  Public App (installable by other organizations)
                </label>
              )}
              <Button type="submit" size="sm">
                Create GitHub App
              </Button>
            </FormRow>
            <Muted>
              Under your personal account the App is public so it can be installed on an
              organization. Registered directly under an organization it stays private unless you
              tick the box.
            </Muted>
          </>
        ) : (
          <Muted>
            Not configured. An instance operator sets the <code>GITHUB_APP_*</code> variables, or
            enables the manifest setup, on the deployment.
          </Muted>
        )}
      </Section>

      {data.configured ? (
        <Section title="Organization">
          {installation === null ? (
            <>
              <Muted>The App is not installed for this workspace yet.</Muted>
              {isOwner ? (
                <div>
                  <Button
                    size="sm"
                    onClick={() =>
                      void attempt(async () => {
                        const { installUrl } = await startInstall({ workspaceId, returnPath });
                        goToGitHub(installUrl);
                      })
                    }
                  >
                    Install on GitHub
                  </Button>
                </div>
              ) : (
                <Muted>Only the workspace owner can install it.</Muted>
              )}
            </>
          ) : (
            <List>
              <Row>
                <Grow>
                  {installation.accountLogin}{" "}
                  <Muted>
                    {installation.accountType === "Organization"
                      ? "Organization"
                      : "Personal account"}
                  </Muted>
                  {installation.statusMessage === null ? null : (
                    <Muted>{installation.statusMessage}</Muted>
                  )}
                </Grow>
                <Chip dotColor={STATUS_DOT[installation.status]}>
                  {STATUS_LABEL[installation.status]}
                </Chip>
                {isOwner ? (
                  <Actions>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        void attempt(async () => {
                          await disconnect({ workspaceId });
                          toast.success("GitHub disconnected");
                        })
                      }
                    >
                      Disconnect
                    </Button>
                  </Actions>
                ) : null}
              </Row>
            </List>
          )}
        </Section>
      ) : null}
    </>
  );
}
