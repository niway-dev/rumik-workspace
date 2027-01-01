import { readFile } from "node:fs/promises";
import { expect, request, type APIRequestContext, type Browser } from "@playwright/test";
import { api } from "@rumik/convex-api/convex/_generated/api.js";
import { newLogicalId } from "@rumik/domain/scope";
import { ConvexHttpClient } from "convex/browser";
import { CONVEX_URL, FUNCTION_LOG, WEB_URL } from "./config";

export const PASSWORD = "correct-horse-battery";

export async function verificationLink(email: string): Promise<string> {
  const marker = `verification link for ${email}: `;
  let link = "";
  await expect(async () => {
    const log = await readFile(FUNCTION_LOG, "utf8");
    const line = log.split("\n").findLast((entry) => entry.includes(marker));
    link = line?.split(marker)[1]?.match(/^[^\s']+/)?.[0] ?? "";
    expect(link, `no verification link for ${email} in the deployment's log`).not.toBe("");
  }).toPass({ timeout: 15_000, intervals: [100] });
  return link;
}

export class Member {
  private constructor(
    readonly name: string,
    readonly email: string,
    readonly http: APIRequestContext,
    readonly convex: ConvexHttpClient,
  ) {}

  static async signUp(name: string): Promise<Member> {
    const email = `${name.toLowerCase()}-${newLogicalId()}@e2e.test`;
    const http = await request.newContext({
      baseURL: WEB_URL,
      extraHTTPHeaders: { origin: WEB_URL },
    });
    const signUp = await http.post("/api/auth/sign-up/email", {
      data: { name, email, password: PASSWORD },
    });
    expect(signUp.ok(), await signUp.text()).toBe(true);
    const verified = await http.get(await verificationLink(email));
    expect(verified.ok()).toBe(true);
    const answer = await http.get("/api/auth/convex/token");
    expect(answer.ok(), await answer.text()).toBe(true);
    const convex = new ConvexHttpClient(CONVEX_URL);
    convex.setAuth(((await answer.json()) as { token: string }).token);
    return new Member(name, email, http, convex);
  }

  async newContext(browser: Browser) {
    return await browser.newContext({ storageState: await this.http.storageState() });
  }

  async dispose() {
    await this.http.dispose();
  }
}

export class Workspace {
  private readonly added: Member[] = [];

  private constructor(
    readonly owner: Member,
    readonly id: string,
    readonly slug: string,
    readonly teamId: string,
    readonly teamKey: string,
  ) {}

  static async create(owner: Member): Promise<Workspace> {
    const slug = `e2e-${newLogicalId().slice(-12)}`;
    await owner.convex.mutation(api.workspaces.createWorkspace, {
      name: "Acme",
      slug,
      issuePrefix: "ACM",
      timezone: "UTC",
      displayName: owner.name,
      firstTeam: { name: "Core", key: "CORE" },
    });
    const mine = await owner.convex.query(api.workspaces.listMyWorkspaces, {});
    const workspace = mine.find((row) => row.slug === slug);
    if (workspace === undefined) throw new Error(`Workspace ${slug} was not created.`);
    const teams = await owner.convex.query(api.teams.listTeams, {
      workspaceId: workspace.workspaceId,
    });
    const team = teams[0];
    if (team === undefined) throw new Error(`Workspace ${slug} has no team.`);
    return new Workspace(owner, workspace.workspaceId, slug, team.teamId, team.key);
  }

  get issuesPath() {
    return `/w/${this.slug}/team/${this.teamKey}/issues`;
  }

  async addMember(name: string): Promise<Member> {
    const member = await Member.signUp(name);
    this.added.push(member);
    const { token } = await this.owner.convex.mutation(api.invitations.createInvitation, {
      workspaceId: this.id,
      email: member.email,
      role: "member",
      teamIds: [this.teamId],
    });
    await member.convex.mutation(api.invitations.acceptInvitation, { token });
    return member;
  }

  async dispose() {
    for (const member of [this.owner, ...this.added]) await member.dispose();
  }

  async removeFromTeam(member: Member) {
    const members = await this.owner.convex.query(api.members.listMembers, {
      workspaceId: this.id,
    });
    const row = members.find((candidate) => candidate.email === member.email);
    if (row === undefined) throw new Error(`${member.email} is not in the workspace.`);
    await this.owner.convex.mutation(api.teams.removeTeamMember, {
      workspaceId: this.id,
      teamId: this.teamId,
      memberId: row.memberId,
    });
  }

  async createIssue(title: string, as = this.owner): Promise<string> {
    const issueId = newLogicalId();
    await as.convex.mutation(api.issues.createIssue, {
      workspaceId: this.id,
      operationId: newLogicalId(),
      issueId,
      teamId: this.teamId,
      title,
    });
    return issueId;
  }

  async serverIssues() {
    return await this.owner.convex.query(api.issues.listTeamIssues, {
      workspaceId: this.id,
      teamId: this.teamId,
    });
  }

  async serverTitles() {
    return (await this.serverIssues()).map((issue) => issue.title).sort();
  }
}
