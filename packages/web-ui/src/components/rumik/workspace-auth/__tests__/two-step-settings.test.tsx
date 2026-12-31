import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../../../testing";
import { TwoStepSettings, type TwoStepSettingsClient } from "../two-step-settings";

const KEY = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const URI = `otpauth://totp/Rumik:ada%40example.com?secret=${KEY}&issuer=Rumik`;
const CODES = ["aaaaa-11111", "bbbbb-22222"];
const NEW_CODES = ["ccccc-33333", "ddddd-44444"];

function fakeClient(providers: string[] = ["credential"]) {
  return {
    listAccounts: vi.fn(async () => ({
      data: providers.map((providerId) => ({ providerId })),
      error: null,
    })),
    twoFactor: {
      enable: vi.fn<TwoStepSettingsClient["twoFactor"]["enable"]>(async () => ({
        data: { totpURI: URI, backupCodes: CODES },
        error: null,
      })),
      verifyTotp: vi.fn<TwoStepSettingsClient["twoFactor"]["verifyTotp"]>(async () => ({
        error: null,
      })),
      disable: vi.fn<TwoStepSettingsClient["twoFactor"]["disable"]>(async () => ({
        error: null,
      })),
      generateBackupCodes: vi.fn<TwoStepSettingsClient["twoFactor"]["generateBackupCodes"]>(
        async () => ({ data: { backupCodes: NEW_CODES }, error: null }),
      ),
    },
  };
}

function renderPanel({ enabled = false, client = fakeClient() } = {}) {
  const user = userEvent.setup();
  const view = render(
    <TwoStepSettings client={client} enabled={enabled} label="Two-step sign-in" />,
  );
  const update = (next: boolean) =>
    view.rerender(<TwoStepSettings client={client} enabled={next} label="Two-step sign-in" />);
  return { client, user, update, ...view };
}

async function givePassword(user: ReturnType<typeof userEvent.setup>, password = "hunter22") {
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

describe("TwoStepSettings", () => {
  it("offers to turn it on for an account with a password", async () => {
    renderPanel();
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeInTheDocument();
    expect(screen.getByText("Off")).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });

  it("offers nothing until it knows whether it is on", async () => {
    const client = fakeClient();
    render(<TwoStepSettings client={client} enabled={null} label="Two-step sign-in" />);
    await waitFor(() => expect(client.listAccounts).toHaveBeenCalled());
    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    expect(screen.queryByText("Off")).toBeNull();
  });

  it("says why it is not offered to a Google-only account", async () => {
    renderPanel({ client: fakeClient(["google"]) });
    expect(
      await screen.findByText(
        "You sign in with Google, so there is no password here. Google protects that sign-in: turn on 2-Step Verification in your Google account.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    await expectNoAxeViolations(document.body);
  });

  it("says that Google sign-in is not asked for a code, to an account that has both", async () => {
    renderPanel({ client: fakeClient(["credential", "google"]) });
    expect(
      await screen.findByText(/Signing in with Google is protected by your Google account\./),
    ).toBeInTheDocument();
  });

  it("can check the account again after a failure", async () => {
    const client = fakeClient();
    client.listAccounts.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { user } = renderPanel({ client });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check this account.");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeInTheDocument();
  });

  it("turns on: password, QR code and key, a code, then the recovery codes once", async () => {
    const { client, user, update } = renderPanel();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    expect(client.twoFactor.enable).toHaveBeenCalledWith({ password: "hunter22" });

    expect(
      await screen.findByRole("img", { name: "QR code for your authenticator app" }),
    ).toBeInTheDocument();
    expect(screen.getByText(KEY.match(/.{1,4}/g)!.join(" "))).toBeInTheDocument();
    expect(screen.queryByText(CODES[0]!)).toBeNull();
    await expectNoAxeViolations(document.body);

    await user.type(screen.getByLabelText("Code from the app"), "123456");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(client.twoFactor.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
    update(true);

    for (const code of CODES) expect(await screen.findByText(code)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "QR code for your authenticator app" })).toBeNull();
    await expectNoAxeViolations(document.body);
    await user.click(screen.getByRole("button", { name: "Copy codes" }));
    expect(await navigator.clipboard.readText()).toBe(CODES.join("\n"));
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "I saved them" }));
    expect(screen.queryByText(CODES[0]!)).toBeNull();
    expect(screen.getByText("On")).toBeInTheDocument();
  });

  it("stays on the code after a wrong one", async () => {
    const client = fakeClient();
    client.twoFactor.verifyTotp.mockResolvedValueOnce({ error: { code: "INVALID_CODE" } });
    const { user } = renderPanel({ client });
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    await user.type(await screen.findByLabelText("Code from the app"), "000000");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code is not right. Check your authenticator app and try again.",
    );
    expect(screen.getByLabelText("Code from the app")).toBeInTheDocument();
    expect(screen.queryByText(CODES[0]!)).toBeNull();
  });

  it("says when the password is wrong", async () => {
    const client = fakeClient();
    client.twoFactor.enable.mockResolvedValueOnce({
      data: null,
      error: { code: "INVALID_PASSWORD", status: 400 },
    });
    const { user } = renderPanel({ client });
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user, "wrong-one");
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong password.");
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("forgets the key and codes when cancelled", async () => {
    const { user } = renderPanel();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("img", { name: "QR code for your authenticator app" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("turns off with the password", async () => {
    const { client, user, update } = renderPanel({ enabled: true });
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    await givePassword(user);
    expect(client.twoFactor.disable).toHaveBeenCalledWith({ password: "hunter22" });
    await waitFor(() => expect(screen.queryByLabelText("Password")).toBeNull());
    update(false);
    expect(screen.getByRole("button", { name: "Turn on" })).toBeInTheDocument();
  });

  it("makes new recovery codes with the password and shows them once", async () => {
    const { client, user } = renderPanel({ enabled: true });
    await user.click(await screen.findByRole("button", { name: "New recovery codes" }));
    await givePassword(user);
    expect(client.twoFactor.generateBackupCodes).toHaveBeenCalledWith({ password: "hunter22" });
    for (const code of NEW_CODES) expect(await screen.findByText(code)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "I saved them" }));
    expect(screen.queryByText(NEW_CODES[0]!)).toBeNull();
  });

  it("keeps the key and the codes out of the console and of storage", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const { user, update } = renderPanel();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await givePassword(user);
    await user.type(await screen.findByLabelText("Code from the app"), "123456");
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    update(true);
    await screen.findByText(CODES[0]!);
    const written = JSON.stringify([
      spies.map((spy) => spy.mock.calls),
      { ...localStorage },
      { ...sessionStorage },
    ]);
    expect(written).not.toContain(KEY);
    expect(written).not.toContain(CODES[0]);
    for (const spy of spies) spy.mockRestore();
  });
});
