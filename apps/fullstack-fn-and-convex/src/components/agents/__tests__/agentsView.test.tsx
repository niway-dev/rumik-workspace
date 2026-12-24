import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations, expectOverlayContract } from "@rumik/web-ui/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentsView,
  KeysTable,
  formatMinute,
  keyState,
  type AgentKeyView,
  type AgentView,
  type MintInput,
} from "../agents-view";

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

function setup(overrides: Partial<Parameters<typeof AgentsView>[0]> = {}) {
  const onCreate = vi.fn().mockResolvedValue(undefined);
  const onArchive = vi.fn().mockResolvedValue(undefined);
  const onMint = vi.fn<
    (id: string, input: MintInput) => Promise<{ key: string; keyPrefix: string }>
  >(async () => ({
    key: "rmk_SECRETSECRETSECRETSECRETSECRETSECRETSEC",
    keyPrefix: "rmk_SECRETSE",
  }));
  render(
    <AgentsView
      agents={[agent]}
      teams={teams}
      siteUrl={SITE}
      renderKeys={() => <p>keys of the agent</p>}
      onCreate={onCreate}
      onArchive={onArchive}
      onMint={onMint}
      {...overrides}
    />,
  );
  return { onCreate, onArchive, onMint };
}

afterEach(() => vi.restoreAllMocks());

describe("agents", () => {
  it("has no axe violations", async () => {
    setup();
    await expectNoAxeViolations(document.body);
  });

  it("creates an agent from its trimmed name and clears the field", async () => {
    const { onCreate } = setup();
    const input = screen.getByLabelText("Agent name");
    expect(screen.getByRole("button", { name: "Create agent" })).toBeDisabled();
    await userEvent.type(input, "  Codex  ");
    await userEvent.click(screen.getByRole("button", { name: "Create agent" }));
    expect(onCreate).toHaveBeenCalledWith("Codex");
    await vi.waitFor(() => expect(input).toHaveValue(""));
  });

  it("archives an agent and lists archived ones without actions", async () => {
    const { onArchive } = setup({
      agents: [agent, { ...agent, id: "a2", name: "Old bot", status: "archived" }],
    });
    expect(screen.getByText("Old bot")).toBeInTheDocument();
    expect(screen.getByText("Archived")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Archive Claude Code" }));
    expect(onArchive).toHaveBeenCalledWith("a1");
  });

  it("says when there are no agents", () => {
    setup({ agents: [] });
    expect(screen.getByText(/No agents yet/)).toBeInTheDocument();
  });
});

describe("minting a key", () => {
  it("keeps the keyboard contract, and Escape mints nothing", async () => {
    const { onMint } = setup();
    await expectOverlayContract({
      source: "apps/fullstack-fn-and-convex/src/components/agents/agents-view.tsx",
      trigger: () => screen.getByRole("button", { name: "Mint key" }),
      overlay: () => screen.queryByRole("dialog"),
      modal: true,
    });
    expect(onMint).not.toHaveBeenCalled();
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
    expect(screen.getByLabelText("Expires")).toHaveValue("90");

    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(onMint).toHaveBeenCalledWith("a1", {
      scopes: ["read", "drafts:write", "lease"],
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
    await userEvent.selectOptions(screen.getByLabelText("Expires"), "none");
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

  it("keeps the form open when the mint fails", async () => {
    const { onMint } = setup({ onMint: vi.fn().mockRejectedValue(new Error("nope")) });
    void onMint;
    await userEvent.click(screen.getByRole("button", { name: "Mint key" }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Mint key" }),
    );
    expect(await screen.findByLabelText("Label (optional)")).toBeInTheDocument();
  });
});

describe("connecting the CLI", () => {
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
    render(<KeysTable keys={[live]} teams={teams} now={NOW} onRevoke={vi.fn()} />);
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
    render(<KeysTable keys={[bare]} teams={teams} now={NOW} onRevoke={vi.fn()} />);
    const row = screen.getByRole("row", { name: /rmk_AbCd1234/ });
    expect(row).toHaveTextContent("All my teams");
    expect(row).toHaveTextContent("Never");
  });

  it("revokes an active key and offers no button on a revoked or expired one", async () => {
    const onRevoke = vi.fn().mockResolvedValue(undefined);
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
      <KeysTable keys={[live, revoked, expired]} teams={teams} now={NOW} onRevoke={onRevoke} />,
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
