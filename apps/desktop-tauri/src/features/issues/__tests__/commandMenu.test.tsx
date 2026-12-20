import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { headerNewIssueButton, panelOf, railButton, renderShell } from "./harness";

// jsdom reports no platform, so the shortcuts read as the non-macOS (Ctrl) ones.
describe("the command menu and the new issue shortcuts (desktop)", () => {
  it("opens the command menu with Ctrl+K and closes it with the same chord", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    const menu = await screen.findByRole("dialog");
    expect(menu).toHaveAttribute("data-command-menu");
    expect(screen.getByText("Create new issue")).toBeVisible();
    expect(screen.getByText("Create new doc")).toBeVisible();
    expect(screen.getByText("Search documents")).toBeVisible();

    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens the New issue dialog with Ctrl+N, and the compose button does the same", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}n{/Control}");
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // The rail's New button opens the same compose flow until the New menu arrives.
    await user.click(screen.getByTestId("rail-new"));
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
  });

  it("opens the New issue dialog with C from a screen that is not a team's issues", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(await railButton("home"));
    await user.click(within(await panelOf("home")).getByRole("button", { name: "Today" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Fix login redirect" })).not.toBeInTheDocument(),
    );

    await user.keyboard("c");
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
  });

  it("does not open the command menu over another dialog", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(headerNewIssueButton());
    await screen.findByRole("dialog", { name: /New issue/ });

    await user.keyboard("{Control>}k{/Control}");
    expect(document.querySelector("[data-command-menu]")).toBeNull();
  });

  it("finds an issue by a word and opens its peek on Enter", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Command" });
    await user.keyboard("redirect");
    const result = await screen.findByRole("option", { name: /Fix login redirect/ });
    expect(result).toHaveTextContent("RUM-7");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.querySelector("[data-command-menu]")).toBeNull());
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeVisible();
  });

  it("never lists an earlier query's issue while the new search is pending", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Command" });
    await user.keyboard("redirect");
    await screen.findByRole("option", { name: /Fix login redirect/ });
    // Within the debounce window the replica has not answered "redirectzz" yet.
    await user.keyboard("zz");
    expect(screen.queryByRole("option", { name: /Fix login redirect/ })).toBeNull();
  });
});
