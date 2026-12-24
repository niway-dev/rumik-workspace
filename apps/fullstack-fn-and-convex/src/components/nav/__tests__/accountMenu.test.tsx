import { render, screen } from "@testing-library/react";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { expect, it, vi } from "vitest";
import { AccountMenu } from "../account-menu";

it("keeps the keyboard contract, and Escape signs nobody out", async () => {
  const onSignOut = vi.fn();
  render(
    <AccountMenu email="ada@acme.test" name="Ada" onPreferences={vi.fn()} onSignOut={onSignOut} />,
  );
  await expectOverlayContract({
    source: "apps/fullstack-fn-and-convex/src/components/nav/account-menu.tsx",
    trigger: () => screen.getByRole("button", { name: "Account" }),
    overlay: () => screen.queryByRole("menu"),
  });
  expect(onSignOut).not.toHaveBeenCalled();
});
