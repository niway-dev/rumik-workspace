import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../../../testing";
import { TwoStepCodeCard, type TwoStepCodeClient } from "../two-step-code-card";

type Answer = Awaited<ReturnType<TwoStepCodeClient["verifyTotp"]>>;

const ok: Answer = { error: null };

function fakeClient(answer: Answer = ok) {
  return {
    verifyTotp: vi.fn(async (_input: { code: string }) => answer),
    verifyBackupCode: vi.fn(async (_input: { code: string }) => answer),
  };
}

function renderCard(client = fakeClient()) {
  const onVerified = vi.fn();
  const onBack = vi.fn();
  render(
    <TwoStepCodeCard client={{ twoFactor: client }} onVerified={onVerified} onBack={onBack} />,
  );
  return { client, onVerified, onBack, user: userEvent.setup() };
}

describe("TwoStepCodeCard", () => {
  it("asks for the six digits in a field the system can fill", async () => {
    renderCard();
    const field = screen.getByLabelText("Code");
    expect(field).toHaveAttribute("autocomplete", "one-time-code");
    expect(field).toHaveAttribute("inputmode", "numeric");
    expect(screen.getByRole("heading", { name: "Two-step sign-in" })).toBeInTheDocument();
    await expectNoAxeViolations(document.body);
  });

  it("sends only the digits and finishes on a right code", async () => {
    const { client, onVerified, user } = renderCard();
    await user.type(screen.getByLabelText("Code"), "123 456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(client.verifyTotp).toHaveBeenCalledWith({ code: "123456" });
    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
  });

  it("takes a recovery code instead, and goes back to the app code", async () => {
    const { client, onVerified, user } = renderCard();
    await user.click(screen.getByRole("button", { name: "Use a recovery code" }));
    await user.type(screen.getByLabelText("Recovery code"), " AbCde-12345 ");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(client.verifyBackupCode).toHaveBeenCalledWith({ code: "AbCde-12345" });
    await waitFor(() => expect(onVerified).toHaveBeenCalledTimes(1));
    expect(client.verifyTotp).not.toHaveBeenCalled();
  });

  it("returns from the recovery code to the app code", async () => {
    const { user } = renderCard();
    await user.click(screen.getByRole("button", { name: "Use a recovery code" }));
    await user.click(screen.getByRole("button", { name: "Use your authenticator app" }));
    expect(screen.getByLabelText("Code")).toBeInTheDocument();
  });

  it("keeps a failure after a right code apart from a lost connection", async () => {
    const data = { user: { id: "u1" } };
    const onVerified = vi.fn().mockRejectedValueOnce(new Error("boom"));
    render(
      <TwoStepCodeCard
        client={{ twoFactor: fakeClient({ data, error: null }) }}
        onVerified={onVerified}
        onBack={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your code was accepted, but signing in did not finish.",
    );
    expect(screen.queryByLabelText("Code")).toBeNull();
    await expectNoAxeViolations(document.body);

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onVerified).toHaveBeenCalledTimes(2);
    expect(onVerified).toHaveBeenLastCalledWith(data);
  });

  it("goes back to sign in", async () => {
    const { onBack, user } = renderCard();
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      { code: "INVALID_CODE", status: 401 },
      "That code is not right. Check your authenticator app and try again.",
    ],
    [{ status: 429 }, "Too many attempts. Wait a few minutes and try again."],
    [{ status: 503 }, "Something went wrong. Try again."],
  ])("explains %o and lets the person try again", async (error, sentence) => {
    const { onVerified, user } = renderCard(fakeClient({ error }));
    await user.type(screen.getByLabelText("Code"), "000000");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    expect(screen.getByRole("button", { name: "Verify" })).toBeEnabled();
    expect(onVerified).not.toHaveBeenCalled();
    await expectNoAxeViolations(document.body);
  });

  it("explains a wrong recovery code", async () => {
    const { user } = renderCard(fakeClient({ error: { code: "INVALID_BACKUP_CODE" } }));
    await user.click(screen.getByRole("button", { name: "Use a recovery code" }));
    await user.type(screen.getByLabelText("Recovery code"), "nope");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That recovery code is not right, or it was already used.",
    );
  });

  it.each([
    ["INVALID_TWO_FACTOR_COOKIE", "This sign-in attempt expired. Sign in again."],
    ["TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", "Too many wrong codes. Sign in again."],
    ["ACCOUNT_TEMPORARILY_LOCKED", "Too many wrong codes. This account is locked for 15 minutes."],
  ])("ends the attempt on %s, leaving only the way back", async (code, sentence) => {
    const { onBack, user } = renderCard(fakeClient({ error: { code } }));
    await user.type(screen.getByLabelText("Code"), "000000");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    expect(screen.queryByLabelText("Code")).toBeNull();
    expect(screen.queryByRole("button", { name: "Verify" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("explains a lost connection", async () => {
    const client = fakeClient();
    client.verifyTotp.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { user } = renderCard(client);
    await user.type(screen.getByLabelText("Code"), "123456");
    await user.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Can't reach the server. Check your connection and try again.",
    );
  });

  it("never offers to remember the device", () => {
    renderCard();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/trust|remember this device/i)).toBeNull();
  });
});
