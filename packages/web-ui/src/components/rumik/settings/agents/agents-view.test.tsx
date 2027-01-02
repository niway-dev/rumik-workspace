import { PEOPLE_IMPORT_NOTICE, PEOPLE_NOTICE_VERSION } from "@rumik/domain/people";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentsView,
  KeysTable,
  formatMinute,
  keyState,
  type AgentKeyView,
  type AgentsViewProps,
  type AgentView,
  type MintInput,
} from "../../../../index";
import { expectNoAxeViolations, expectOverlayContract } from "../../../../testing";

const NOW = 1_800_000_000_000;
const SITE = "https://happy-otter-123.convex.site";
const DAY = 86_400_000;
const teams = [
  { teamId: "t1", name: "Platform" },
  { teamId: "t2", name: "Design" },
];
const agent: AgentView = {
  id: "a1",
  name: "Claude Code",
  status: "active",
  createdAt: NOW - DAY,
  activeKeyCount: 1,
};

function setup(overrides: Partial<AgentsViewProps> = {}) {
  const onCreate = vi.fn().mockResolvedValue(undefined);
  const onArchive = vi.fn();
  const onMint = vi.fn<
    (id: string, input: MintInput) => Promise<{ key: string; keyPrefix: string }>
  >(async () => ({
    key: "rmk_SECRETSECRETSECRETSECRETSECRETSECRETSEC",
    keyPrefix: "rmk_SECRETSE",
  }));
  const props: AgentsViewProps = {
    agents: [agent],
    teams,
    siteUrl: SITE,
    renderKeys: () => <p>keys of the agent</p>,
    onCreate,
    onArchive,
    onMint,
    ...overrides,
  };
  const view = render(<AgentsView {...props} />);
  return {
    onCreate,
    onArchive,
    onMint,
    rerender: (next: Partial<AgentsViewProps>) =>
      view.rerender(<AgentsView {...props} {...next} />),
  };
}

const openNewAgent = () => userEvent.click(screen.getByRole("button", { name: "New agent" }));

afterEach(() => vi.restoreAllMocks());

describe("agents", () => {
  it("has no axe violations", async () => {
    setup();
    await expectNoAxeViolations(document.body);
  });

  it("creates an agent from its trimmed name and closes the dialog", async () => {
    const { onCreate } = setup();
    await openNewAgent();
    expect(screen.getByRole("button", { name: "Create agent" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Agent name"), "  Codex  ");
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    expect(onCreate).toHaveBeenCalledWith("Codex");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the name and says why when the create is refused", async () => {
    setup({ onCreate: vi.fn().mockRejectedValue(new Error("Too many agents")) });
    await openNewAgent();
    await userEvent.type(screen.getByLabelText("Agent name"), "Codex");
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many agents");
    expect(screen.getByLabelText("Agent name")).toHaveValue("Codex");
  });

  it("keeps the keyboard contract of the new agent dialog", async () => {
    const { onCreate } = setup();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/settings/agents/agents-view.tsx",
      trigger: () => screen.getByRole("button", { name: "New agent" }),
      overlay: () => screen.queryByRole("dialog"),
      modal: true,
    });
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("keeps the keyboard contract of an agent's menu", async () => {
    const { onArchive } = setup();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/settings/agents/agents-view.tsx",
      trigger: () => screen.getByRole("button", { name: "Actions for Claude Code" }),
      overlay: () => screen.queryByRole("menu"),
    });
    expect(onArchive).not.toHaveBeenCalled();
  });

  it("archives an agent from its menu and lists archived ones without actions", async () => {
    const { onArchive } = setup({
      agents: [agent, { ...agent, id: "a2", name: "Old bot", status: "archived" }],
    });
    expect(screen.getByText("Old bot")).toBeInTheDocument();
    expect(screen.getByText("Archived")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Actions for Old bot" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Claude Code" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    expect(onArchive).toHaveBeenCalledWith("a1");
  });

  it("says when there are no agents", () => {
    setup({ agents: [] });
    expect(screen.getByText(/No agents yet/)).toBeInTheDocument();
  });

  it("says it is loading rather than that there are none", () => {
    setup({ agents: undefined });
    expect(screen.getByRole("status")).toHaveTextContent("Loading agents");
    expect(screen.queryByText(/No agents yet/)).toBeNull();
  });

  it("draws no write control when the agents are unavailable", () => {
    setup({ agents: undefined, unavailable: "Agents need a connection." });
    expect(screen.getByRole("status")).toHaveTextContent("Agents need a connection.");
    expect(screen.queryByRole("button", { name: "New agent" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mint key" })).toBeNull();
    expect(screen.getByText("Connect the Rumik CLI")).toBeInTheDocument();
  });

  it("keeps a minted key on screen when the agents become unavailable", async () => {
    const { rerender } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    await screen.findByLabelText("New key");
    rerender({ agents: undefined, unavailable: "Agents need a connection." });
    expect(screen.getByLabelText("New key")).toBeInTheDocument();
  });
});

describe("minting a key", () => {
  it("keeps the keyboard contract, and Escape mints nothing", async () => {
    const { onMint } = setup();
    await expectOverlayContract({
      source: "packages/web-ui/src/components/rumik/settings/agents/mint-key-dialog.tsx",
      trigger: () => screen.getByRole("button", { name: "Mint key" }),
      overlay: () => screen.queryByRole("dialog"),
      modal: true,
    });
    expect(onMint).not.toHaveBeenCalled();
  });

  it("cannot be closed while a mint is in flight, so the key is not lost", async () => {
    let finish: (key: { key: string; keyPrefix: string }) => void = () => {};
    setup({
      onMint: vi.fn(
        () =>
          new Promise<{ key: string; keyPrefix: string }>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    finish({ key: "rmk_FAKEFAKEFAKE", keyPrefix: "rmk_FAKE" });
    expect(await screen.findByText("rmk_FAKEFAKEFAKE")).toBeInTheDocument();
  });

  it("asks before Escape closes a new key that was not copied", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole("button", { name: "Mint key" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }));
    await screen.findByLabelText("New key");

    await user.keyboard("{Escape}");
    const question = await screen.findByRole("alertdialog", {
      name: "Close without copying the key?",
    });
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(question).not.toBeInTheDocument());
    expect(screen.getByLabelText("New key")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy" }));
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByLabelText("New key")).not.toBeInTheDocument());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("defaults to read, drafts:write and lease, all teams, no personal scope and 90 days", async () => {
    const { onMint } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    expect(screen.getByRole("checkbox", { name: /^read/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^drafts:write/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^lease/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /^publish/ })).not.toBeChecked();
    expect(screen.getByText("writes live without review")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Personal scope/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Expires: 90 days (default)" })).toBeInTheDocument();

    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(onMint).toHaveBeenCalledWith("a1", {
      scopes: ["read", "drafts:write", "lease"],
      personalScope: false,
      expiresInDays: 90,
    });
  });

  it("offers workflow:write off by default with a warning hint", async () => {
    const { onMint } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    const scope = screen.getByRole("checkbox", { name: /^workflow:write/ });
    expect(scope).not.toBeChecked();
    expect(screen.getByText("edits statuses and GitHub rules in your teams")).toBeInTheDocument();
    await userEvent.click(scope);
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(onMint).toHaveBeenCalledWith("a1", {
      scopes: ["read", "drafts:write", "lease", "workflow:write"],
      personalScope: false,
      expiresInDays: 90,
    });
  });

  it("offers structure:write off by default, saying what it never does", async () => {
    const { onMint } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    const scope = screen.getByRole("checkbox", { name: /^structure:write/ });
    expect(scope).not.toBeChecked();
    expect(
      screen.getByText("creates labels and teams; never deletes, renames or invites"),
    ).toBeInTheDocument();
    await userEvent.click(scope);
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(onMint).toHaveBeenCalledWith("a1", {
      scopes: ["read", "drafts:write", "lease", "structure:write"],
      personalScope: false,
      expiresInDays: 90,
    });
  });

  it("shows the consent notice before people:import is ticked, and sends its version only then", async () => {
    const { onMint } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    const scope = screen.getByRole("checkbox", { name: /^people:import/ });
    expect(scope).not.toBeChecked();
    for (const line of PEOPLE_IMPORT_NOTICE.en.lines) {
      expect(screen.getByText(line)).toBeInTheDocument();
    }
    expect(scope).toHaveAccessibleDescription(
      expect.stringContaining(PEOPLE_IMPORT_NOTICE.en.consent),
    );
    await userEvent.click(scope);
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(onMint).toHaveBeenCalledWith("a1", {
      scopes: ["read", "drafts:write", "lease", "people:import"],
      peopleNoticeVersion: PEOPLE_NOTICE_VERSION,
      personalScope: false,
      expiresInDays: 90,
    });
  });

  it("sends chosen teams, a label, publish and no expiry", async () => {
    const { onMint } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    await userEvent.type(screen.getByLabelText("Label (optional)"), "ci");
    await userEvent.click(screen.getByRole("checkbox", { name: /^publish/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: "All my teams" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Design" }));
    await userEvent.click(screen.getByRole("checkbox", { name: /Personal scope/ }));
    await userEvent.click(screen.getByRole("button", { name: /^Expires:/ }));
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "No expiry" }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(onMint).toHaveBeenCalledWith("a1", {
      label: "ci",
      scopes: ["read", "drafts:write", "lease", "publish"],
      teamIds: ["t2"],
      personalScope: true,
      expiresInDays: null,
    });
  });

  it("will not mint without a scope or with no team picked", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    const mint = () => within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" });
    await userEvent.click(screen.getByRole("checkbox", { name: "All my teams" }));
    expect(mint()).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: "Platform" }));
    expect(mint()).toBeEnabled();
    for (const scope of [/^read/, /^drafts:write/, /^lease/]) {
      await userEvent.click(screen.getByRole("checkbox", { name: scope }));
    }
    expect(mint()).toBeDisabled();
  });

  it("shows the key once with Copy, and drops it when the dialog closes", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );

    const key = "rmk_SECRETSECRETSECRETSECRETSECRETSECRETSEC";
    expect(await screen.findByLabelText("New key")).toHaveTextContent(key);
    await userEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(key);

    // The setup block defaults to CLI, with the key just minted filled into the login command.
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("tab", { name: "CLI" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const block = within(dialog).getByLabelText("CLI setup commands");
    expect(block).toHaveTextContent("bun add -g rumik-cli");
    expect(block).toHaveTextContent(`rumik auth login --url ${SITE} --key ${key}`);
    expect(block).toHaveTextContent(`export RUMIK_URL=${SITE} RUMIK_API_KEY=${key}`);
    expect(block).toHaveTextContent("rumik skill install");
    await userEvent.click(within(dialog).getByRole("button", { name: "Copy commands" }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`--key ${key}`));

    // Switching to the MCP tab shows the same key in the Claude Code command and mcp.json entry.
    expect(within(dialog).queryByLabelText("MCP setup command")).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("tab", { name: "MCP" }));
    expect(within(dialog).getByLabelText("MCP setup command")).toHaveTextContent(
      `--env RUMIK_API_KEY=${key}`,
    );
    expect(within(dialog).getByLabelText("MCP config")).toHaveTextContent(key);

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByText(key)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(key);

    // Reopening Mint key starts a fresh form and never reveals the previous key again.
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    expect(screen.queryByLabelText("New key")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(key);
  });

  it("keeps the form open and says why when the mint fails", async () => {
    setup({ onMint: vi.fn().mockRejectedValue(new Error("Too many keys")) });
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many keys");
    expect(screen.getByLabelText("Label (optional)")).toBeInTheDocument();
  });
});

describe("connecting the CLI", () => {
  it("omits the URL from the Cloud login command", async () => {
    setup({ siteUrl: "https://adamant-lion-638.convex.site" });
    await userEvent.click(screen.getByText("Connect the Rumik CLI"));
    expect(screen.getByLabelText("CLI setup commands")).toHaveTextContent(
      "rumik auth login --key rmk_...",
    );
  });

  it("is always on the screen, closed, with a placeholder and never a stored key", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup();
    const summary = screen.getByText("Connect the Rumik CLI");
    const details = summary.closest("details")!;
    expect(details).not.toHaveAttribute("open");
    await userEvent.click(summary);
    expect(details).toHaveAttribute("open");

    const block = within(details).getByLabelText("CLI setup commands");
    expect(block).toHaveTextContent("bun add -g rumik-cli");
    expect(block).toHaveTextContent(`rumik auth login --url ${SITE} --key rmk_...`);
    expect(block).toHaveTextContent("RUMIK_URL");
    expect(block).toHaveTextContent("rumik skill install");
    expect(block.textContent).not.toMatch(/rmk_[A-Za-z0-9_-]{20,}/);
    await userEvent.click(within(details).getByRole("button", { name: "Copy commands" }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining(`rumik auth login --url ${SITE} --key rmk_...`),
    );
  });
});

describe("connecting an MCP client", () => {
  it("is on the screen, closed, with a placeholder and never a stored key", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup();
    const summary = screen.getByText("Connect an MCP client");
    const details = summary.closest("details")!;
    expect(details).not.toHaveAttribute("open");
    await userEvent.click(summary);

    const command = within(details).getByLabelText("MCP setup command");
    expect(command).toHaveTextContent("claude mcp add rumik");
    expect(command).toHaveTextContent(`--env RUMIK_URL=${SITE}`);
    expect(command).toHaveTextContent("--env RUMIK_API_KEY=rmk_...");
    expect(command).toHaveTextContent("npx -y rumik-mcp");

    const config = JSON.parse(within(details).getByLabelText("MCP config").textContent ?? "");
    expect(config.mcpServers.rumik).toEqual({
      command: "npx",
      args: ["-y", "rumik-mcp"],
      env: { RUMIK_URL: SITE, RUMIK_API_KEY: "rmk_..." },
    });
    expect(details.textContent).not.toMatch(/rmk_[A-Za-z0-9_-]{20,}/);

    await userEvent.click(within(details).getByRole("button", { name: "Copy config" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"mcpServers"'));
  });
});

describe("the keys table", () => {
  const live: AgentKeyView = {
    id: "k1",
    keyPrefix: "rmk_AbCd1234",
    label: "laptop",
    scopes: ["read", "lease"],
    teamIds: ["t1", "t2"],
    personalScope: false,
    createdAt: NOW - 2 * DAY,
    expiresAt: NOW + 30 * DAY,
    lastUsedAt: NOW - 60_000,
  };

  it("lists prefix, scopes, teams, last use and expiry, and never a hash or a full key", () => {
    render(
      <KeysTable
        agentName="Claude Code"
        keys={[live]}
        teams={teams}
        now={NOW}
        onRevoke={vi.fn()}
      />,
    );
    const row = screen.getByRole("row", { name: /rmk_AbCd1234/ });
    expect(row).toHaveTextContent("read, lease");
    expect(row).toHaveTextContent("Platform, Design");
    expect(row).toHaveTextContent(formatMinute(NOW - 60_000));
    expect(row).toHaveTextContent(formatMinute(NOW + 30 * DAY));
    expect(row).toHaveTextContent("laptop");
  });

  it("says all teams, never used and no expiry for a bare key", () => {
    const bare: AgentKeyView = {
      ...live,
      teamIds: undefined,
      lastUsedAt: undefined,
      expiresAt: undefined,
    };
    render(
      <KeysTable
        agentName="Claude Code"
        keys={[bare]}
        teams={teams}
        now={NOW}
        onRevoke={vi.fn()}
      />,
    );
    const row = screen.getByRole("row", { name: /rmk_AbCd1234/ });
    expect(row).toHaveTextContent("All my teams");
    expect(row).toHaveTextContent("Never");
  });

  it("revokes an active key and offers no button on a revoked or expired one", async () => {
    const onRevoke = vi.fn();
    const revoked: AgentKeyView = {
      ...live,
      id: "k2",
      keyPrefix: "rmk_Revoked1",
      revokedAt: NOW - 1,
    };
    const expired: AgentKeyView = {
      ...live,
      id: "k3",
      keyPrefix: "rmk_Expired1",
      expiresAt: NOW - 1,
    };
    render(
      <KeysTable
        agentName="Claude Code"
        keys={[live, revoked, expired]}
        teams={teams}
        now={NOW}
        onRevoke={onRevoke}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Revoke rmk_AbCd1234" }));
    expect(onRevoke).toHaveBeenCalledWith("k1");
    expect(screen.getAllByRole("button", { name: /^Revoke / })).toHaveLength(1);
    expect(screen.getByText("Revoked")).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
    expect(keyState(revoked, NOW)).toBe("revoked");
    expect(keyState(expired, NOW)).toBe("expired");
  });
});
