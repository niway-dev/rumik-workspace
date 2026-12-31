# Moving our own work to Rumik

Working document for moving the team's issues from Linear to Rumik Cloud and working from
the CLI every day. The pull request that finishes the move deletes this file; lasting decisions
live in [cli](../features/cli.md) and [linear-importer](../features/linear-importer.md).

Checked on 2026-12-30.

## Can we start today?

Almost: two releases are missing, and only the owner can merge them.

| What                                                      | State                                                                      |
| --------------------------------------------------------- | -------------------------------------------------------------------------- |
| Rumik Cloud (`app.rumik.dev`)                             | Online, on v0.4.0                                                          |
| Agent keys on Cloud                                       | Allowed (`TRIAL_ALLOW_AGENT_KEYS=true` in the `production` environment)    |
| Server side of `issues next --start` and `workflow apply` | **Not in v0.4.0.** It ships with the web and Convex release v0.5.0         |
| `rumik-cli` with `issues next` and `workflow apply`       | **Not on npm** (0.2.0). It ships with `rumik-cli` 0.3.0                    |
| `rumik link` and `issues finish`                          | In the pull request that adds this file, then the next `rumik-cli` release |
| Trial caps per workspace                                  | 500 issues (archived ones count), 50 documents, 3 members                  |

## The route

Steps 1 to 4 happen once. The order of the first two matters: the new CLI sends a field that the v0.4.0
server refuses.

1. **Release the server first:** merge the web and Convex release v0.5.0, and wait for its deploy.
2. **Release the CLI:** merge the `rumik-cli` release. Then, on each machine:

   ```bash
   npm install -g rumik-cli
   rumik skill install
   ```

3. **Create the key:** in the app, Settings > Agents > Mint key, covering only the team that will hold the work.
   Scopes: `read`, `drafts:write`, `publish`, `lease` and `workflow:write`. Setting up statuses needs a member
   who leads the team or administers the workspace.

   ```bash
   rumik auth login --key rmk_...
   rumik doctor
   ```

4. **Prepare the team, then import.** Statuses first: the import never creates one. It uses the status with the
   same name, else the first one of the same category:

   ```bash
   rumik workflow apply --team CORE --preset agentic --dry-run
   rumik workflow apply --team CORE --preset agentic
   LINEAR_API_KEY=lin_api_... rumik import linear --from-team ENG --team CORE --dry-run
   LINEAR_API_KEY=lin_api_... rumik import linear --from-team ENG --team CORE
   ```

   Open issues only, unless `--include-closed` is given. Leave closed ones in Linear: they spend the 500-issue cap.
   About 60 writes go out per minute, so an issue with five comments takes about six seconds. A second run is safe.

5. **Link each repository** and commit the file:

   ```bash
   rumik link --team CORE --project "Rumik" --queue "Ready for Agent work"
   git add rumik.json
   ```

6. **Work.** From then on an agent in that repository needs two commands per issue:

   ```bash
   rumik issues next --start
   rumik issues finish CORE-11 --status "In Review" --comment "Done in the linked PR."
   ```

7. **Stop writing in Linear** the day the import runs. Nothing syncs back, so an issue edited in both places has two
   versions.

## What the import does not bring

`rumik import linear` copies the description, status, priority, labels, project, estimate, dates and comments. It
does not create missing statuses, labels or projects, assign people, or bring cycles, relations or
attachments. The two-stage importer in `packages/linear-importer` creates more of that structure, but it runs only
against a development deployment. A public import from the app is planned, not built.

## Issues to create

The first issues of the linked team, once steps 1 to 5 are done. Each one is a title and its reason.

| Title                                                                    | Priority | Why                                                                                                       |
| ------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------- |
| Raise the caps of our own workspace                                      | high     | 500 issues and 50 documents will not hold our history; `quotas.override` on the operator API changes them |
| Commit `rumik.json` in every active repository                           | high     | Until then an agent there has to be told the team                                                         |
| Teach our agent skills to take and finish issues with `rumik`            | high     | The planning, building and pull request skills do not name Rumik, so an agent has to be told              |
| Connect the GitHub App and check the `agentic` rules on one pull request | high     | They move the issue to In Review and Done without anyone typing it                                        |
| Build the public Linear import (`/import/v1`)                            | medium   | Structure, people, cycles and files; the plan waits for the owner's decisions                             |
| Give `rumik-mcp` the same shortcuts                                      | medium   | `rumik_issue_start` does not return the description, and there is no "next" or "finish" tool              |
| Measure tokens per finished issue: Rumik, Linear and GitHub              | medium   | We believe the CLI is cheaper; nothing has measured it                                                    |
| Show the linked repository on the team page                              | low      | Today the link is only visible in the repository                                                          |
