import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { OnboardingFlowView, type OnboardingFlowViewProps } from "./onboarding-flow-view";

const setup = (onSignOut: () => Promise<unknown>) => {
  const onNotify = vi.fn();
  const props = {
    email: "ada@example.com",
    host: "app.rumik.dev",
    webUrl: "https://app.rumik.dev",
    siteUrl: "https://x.convex.site",
    inviteLinkForToken: (token: string) => token,
    actions: {} as OnboardingFlowViewProps["actions"],
    onNotify,
    onNavigateStep: vi.fn(),
    onComplete: vi.fn(),
  };
  render(<OnboardingFlowView {...props} onSignOut={onSignOut} />);
  return { onNotify, button: screen.getByRole("button", { name: "Sign out" }) };
};

describe("OnboardingFlowView sign out", () => {
  it("offers Sign out again when the member cancels it", async () => {
    const onSignOut = vi.fn(async () => false);
    const { button, onNotify } = setup(onSignOut);

    await userEvent.setup().click(button);

    await waitFor(() => expect(onSignOut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(button).toBeEnabled());
    expect(onNotify).not.toHaveBeenCalled();
  });

  it("stays busy while a sign-out that went through leaves the page", async () => {
    const { button } = setup(async () => true);

    await userEvent.setup().click(button);

    expect(button).toBeDisabled();
  });
});
