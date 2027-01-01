// @vitest-environment jsdom
import { expect, test } from "vitest";
import { forgetLastSession, readLastSession, seedLastSession } from "./last-session";

const ADA = { token: "token-ada", userId: "ada" };

test("the rendered session counts until a sign-out, and never again after it", () => {
  seedLastSession(ADA);
  expect(readLastSession()).toEqual(ADA);

  forgetLastSession();
  seedLastSession(ADA);
  expect(readLastSession()).toBeNull();
});
