import { describe, expect, it, vi } from "vitest";
import { deliverResetPasswordEmail } from "../convex/lib/authEmail";

const input = { email: "alice@company.com", url: "https://rumik.dev/api/auth/reset-password/tok" };
const resendEnv = {
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "re_key",
  MAIL_FROM: "no-reply@rumik.dev",
};

function logger() {
  return { log: vi.fn(), error: vi.fn() };
}

describe("deliverResetPasswordEmail", () => {
  it("logs the link and sends nothing when the provider is none", async () => {
    const log = logger();
    const fetchImpl = vi.fn();
    await deliverResetPasswordEmail(input, {}, fetchImpl as never, log);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining(input.url));
  });

  it("sends through the provider and logs the message id", async () => {
    const log = logger();
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id: "msg_9" }), { status: 200 }),
    );
    await deliverResetPasswordEmail(input, resendEnv, fetchImpl as never, log);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(log.log).toHaveBeenCalledWith(expect.stringContaining("msg_9"));
    expect(log.error).not.toHaveBeenCalled();
  });

  it("never rejects on a provider failure and logs it without the recipient address", async () => {
    const log = logger();
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ name: "validation_error", message: `bad ${input.email}` }), {
          status: 422,
        }),
    );
    await expect(
      deliverResetPasswordEmail(input, resendEnv, fetchImpl as never, log),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(input.email);
  });

  it("never rejects on a misconfigured provider", async () => {
    const log = logger();
    await expect(
      deliverResetPasswordEmail(input, { EMAIL_PROVIDER: "resend" }, vi.fn() as never, log),
    ).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalledOnce();
  });
});
