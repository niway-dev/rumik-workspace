import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";
import { Member, Workspace } from "./member";
import { Network } from "./network";

export { expect };

export class Client {
  constructor(
    readonly workspace: Workspace,
    readonly context: BrowserContext,
    readonly network: Network,
    readonly page: Page,
  ) {}

  async newTab(): Promise<Client> {
    return new Client(this.workspace, this.context, this.network, await this.context.newPage());
  }

  async openBoard(title: string) {
    await this.page.goto(this.workspace.issuesPath);
    await expect(this.card(title)).toBeVisible();
    await expect(this.status("Synced")).toBeVisible();
  }

  status(text: string) {
    return this.page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) });
  }

  card(title: string) {
    return this.page
      .getByRole("region", { name: "Issue board" })
      .getByRole("group", { name: `, ${title}` });
  }

  async createIssue(title: string) {
    await this.page.getByRole("button", { name: "New issue" }).click();
    const composer = this.page.getByRole("dialog");
    await composer.getByLabel("Title").fill(title);
    await composer.getByRole("button", { name: "Create issue" }).click();
    await expect(composer).toBeHidden();
  }

  async openIssue(title: string) {
    await this.card(title).getByText(title, { exact: true }).click();
    const peek = this.page.getByRole("complementary", { name: "Issue peek" });
    await expect(peek.getByLabel("Title", { exact: true })).toHaveValue(title);
    return peek;
  }

  async renameIssue(from: string, to: string) {
    const title = (await this.openIssue(from)).getByLabel("Title", { exact: true });
    await title.fill(to);
    await title.blur();
    await expect(this.card(to)).toBeVisible();
  }
}

type Fixtures = {
  workspace: Workspace;
  open: (member: Member) => Promise<Client>;
};

export const test = base.extend<Fixtures>({
  workspace: async ({}, use) => {
    const workspace = await Workspace.create(await Member.signUp("Ada"));
    await use(workspace);
    await workspace.dispose();
  },
  open: async ({ browser, workspace }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (member) => {
      const context = await member.newContext(browser);
      contexts.push(context);
      const network = await Network.attach(context);
      return new Client(workspace, context, network, await context.newPage());
    });
    for (const context of contexts) await context.close();
  },
});
