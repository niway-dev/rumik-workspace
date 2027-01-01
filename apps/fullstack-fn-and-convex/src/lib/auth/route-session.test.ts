// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { forgetLastSession, readLastSession } from "./last-session";
import { getRouteSession } from "./route-session";

const { getAuthSession } = vi.hoisted(() => ({ getAuthSession: vi.fn() }));
vi.mock("./get-auth-session", () => ({ getAuthSession }));

const ADA = { token: "token-ada", userId: "ada" };
const offline = ({ fetch }: { fetch: (url: string) => Promise<Response> }) =>
  fetch("/_serverFn/session");

beforeEach(() => {
  forgetLastSession();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
});
afterEach(() => vi.unstubAllGlobals());

test("a request with no answer keeps the last session", async () => {
  getAuthSession.mockResolvedValueOnce(ADA);
  await getRouteSession();

  getAuthSession.mockImplementationOnce(offline);
  await expect(getRouteSession()).resolves.toEqual(ADA);
});

test("an answer asked for before a sign-out does not bring the old session back", async () => {
  let answer: (session: typeof ADA) => void = () => undefined;
  getAuthSession.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  const late = getRouteSession();

  forgetLastSession();
  answer(ADA);
  await late;

  expect(readLastSession()).toBeNull();
  getAuthSession.mockImplementationOnce(offline);
  await expect(getRouteSession()).rejects.toThrow("Failed to fetch");
});

test("an error the server answered with is not taken for being offline", async () => {
  getAuthSession.mockResolvedValueOnce(ADA);
  await getRouteSession();

  getAuthSession.mockRejectedValueOnce(new TypeError("x is not a function"));
  await expect(getRouteSession()).rejects.toThrow("x is not a function");
});
