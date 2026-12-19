import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import { appError, ERROR_CODES, type ErrorCode } from "../convex/lib/errors";
import {
  describeArgumentFailure,
  errorResponse,
  okResponse,
  parseAgentRequest,
  rateLimitedResponse,
  statusForCode,
} from "../convex/lib/agentTransport";
import { hashToken, newAgentKey } from "../convex/lib/tokens";

const URL_ROUTE = "https://x.convex.site/agent/v1/agent.whoami";

function request(
  init: { headers?: Record<string, string>; body?: BodyInit | null; url?: string } = {},
): Request {
  const key = newAgentKey();
  return new Request(init.url ?? URL_ROUTE, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, ...init.headers },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
}

async function refusal(req: Request) {
  const result = await parseAgentRequest(req);
  if (result.ok) throw new Error("expected a refusal");
  return { response: result.response, body: await result.response.json() };
}

describe("parseAgentRequest refusals", () => {
  it("refuses a request with an Origin header with 403", async () => {
    const { response, body } = await refusal(request({ headers: { origin: "https://evil.io" } }));
    expect(response.status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
  });

  it("refuses an rmk_ key in the path or the query with 400", async () => {
    const key = newAgentKey();
    for (const url of [`${URL_ROUTE}?key=${key}`, `https://x.convex.site/agent/v1/${key}`]) {
      const { response, body } = await refusal(request({ url }));
      expect(response.status).toBe(400);
      expect(body.error.code).toBe("VALIDATION");
      expect(JSON.stringify(body)).not.toContain(key);
    }
  });

  it("refuses a missing Authorization header with 401 and WWW-Authenticate", async () => {
    const req = new Request(URL_ROUTE, { method: "POST" });
    const { response, body } = await refusal(req);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(body.error.code).toBe("UNAUTHENTICATED");
  });

  it("refuses another scheme and a malformed token with 401", async () => {
    const key = newAgentKey();
    const cases = [
      `Basic ${key}`,
      key,
      "Bearer",
      "Bearer rmk_short",
      `Bearer ${key}x`,
      `Bearer ${key.replace("rmk_", "abc_")}`,
      "Bearer not.a.jwt",
    ];
    for (const value of cases) {
      const { response } = await refusal(request({ headers: { authorization: value } }));
      expect(response.status, value).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
    }
  });

  it("accepts a lowercase scheme", async () => {
    const key = newAgentKey();
    const result = await parseAgentRequest(
      request({ headers: { authorization: `bearer ${key}` } }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.keyHash).toBe(await hashToken(key));
  });

  it("refuses a body over 64 KiB with 413, by content-length and by real size", async () => {
    const big = JSON.stringify({ pad: "x".repeat(65 * 1024) });
    const byLength = await refusal(
      request({ body: big, headers: { "content-length": String(big.length) } }),
    );
    expect(byLength.response.status).toBe(413);
    // A lying content-length does not help: the bytes read are counted too.
    const lying = await refusal(request({ body: big, headers: { "content-length": "10" } }));
    expect(lying.response.status).toBe(413);
  });

  it("takes the byte limit of the route, and stays pure", async () => {
    const body = JSON.stringify({ pad: "x".repeat(100 * 1024) });
    const parsed = await parseAgentRequest(request({ body }), { maxBodyBytes: 1_200 * 1024 });
    expect(parsed.ok).toBe(true);
    const tooBig = JSON.stringify({ pad: "x".repeat(1_300 * 1024) });
    const byLength = await parseAgentRequest(
      request({ body: tooBig, headers: { "content-length": String(tooBig.length) } }),
      { maxBodyBytes: 1_200 * 1024 },
    );
    expect(byLength.ok).toBe(false);
    if (!byLength.ok) expect(byLength.response.status).toBe(413);
    const lying = await parseAgentRequest(
      request({ body: tooBig, headers: { "content-length": "10" } }),
      { maxBodyBytes: 1_200 * 1024 },
    );
    expect(lying.ok).toBe(false);
    // Without an option the default stays 64 KiB.
    const { response } = await refusal(request({ body }));
    expect(response.status).toBe(413);
  });

  it("counts bytes, not characters", async () => {
    const body = JSON.stringify({ pad: "é".repeat(40 * 1024) });
    expect(body.length).toBeLessThan(64 * 1024);
    const { response } = await refusal(request({ body }));
    expect(response.status).toBe(413);
  });

  it("refuses a body that is not a JSON object with 400 VALIDATION", async () => {
    for (const body of ["{nope", "[1]", "null", "7", '"text"']) {
      const { response, body: json } = await refusal(request({ body }));
      expect(response.status, body).toBe(400);
      expect(json.error.code).toBe("VALIDATION");
    }
  });

  it("refuses the reserved names", async () => {
    for (const name of ["keyHash", "source", "leaseTokenHash"]) {
      const { response, body } = await refusal(request({ body: JSON.stringify({ [name]: "x" }) }));
      expect(response.status, name).toBe(400);
      expect(body.error.code).toBe("VALIDATION");
    }
  });

  it("refuses an unknown Rumik-Client", async () => {
    const { response } = await refusal(request({ headers: { "rumik-client": "browser" } }));
    expect(response.status).toBe(400);
  });

  it("does not echo the key in any refusal body", async () => {
    const key = newAgentKey();
    const { body } = await refusal(
      request({ headers: { authorization: `Basic ${key}` }, body: "{}" }),
    );
    expect(JSON.stringify(body)).not.toContain(key);
  });
});

describe("parseAgentRequest success", () => {
  it("hashes the key and reads an empty body as {}", async () => {
    const key = newAgentKey();
    const result = await parseAgentRequest(
      request({ headers: { authorization: `Bearer ${key}` } }),
    );
    expect(result).toEqual({
      ok: true,
      keyHash: await hashToken(key),
      source: "cli",
      body: {},
    });
  });

  it("takes the source from Rumik-Client", async () => {
    const result = await parseAgentRequest(request({ headers: { "rumik-client": "mcp" } }));
    expect(result.ok && result.source).toBe("mcp");
  });

  it("replaces leaseToken by its hash and never returns the raw token", async () => {
    const token = "t".repeat(43);
    const result = await parseAgentRequest(
      request({ body: JSON.stringify({ key: "RMK-1", leaseToken: token }) }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body).toEqual({ key: "RMK-1", leaseTokenHash: await hashToken(token) });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it("refuses a short or non-string leaseToken", async () => {
    for (const leaseToken of ["short", 7, null]) {
      const { response, body } = await refusal(request({ body: JSON.stringify({ leaseToken }) }));
      expect(response.status).toBe(400);
      expect(body.error.code).toBe("VALIDATION");
    }
  });
});

describe("statusForCode and errorResponse", () => {
  const expected: Record<ErrorCode, number> = {
    UNAUTHENTICATED: 401,
    MEMBER_REVOKED: 403,
    FORBIDDEN: 403,
    ACCESS_LOST: 403,
    NOT_FOUND: 404,
    VALIDATION: 400,
    CONFLICT: 409,
    LAST_OWNER: 409,
    ALREADY_MEMBER: 409,
    TRIAL_LIMIT_REACHED: 403,
    RATE_LIMITED: 429,
    QUOTA_EXCEEDED: 403,
    INTERNAL: 500,
  };

  it("maps every error code", () => {
    for (const code of ERROR_CODES) expect(statusForCode(code), code).toBe(expected[code]);
  });

  it("maps an AppError with its extra fields", async () => {
    const response = errorResponse(
      appError("CONFLICT", "taken", {
        reason: "leased",
        field: "key",
        opSeq: 4,
        currentRev: 3,
        secret: "no",
      }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: {
        code: "CONFLICT",
        message: "taken",
        data: { reason: "leased", field: "key", opSeq: 4, currentRev: 3 },
      },
    });
  });

  it("adds WWW-Authenticate to a 401 only", () => {
    expect(errorResponse(appError("UNAUTHENTICATED", "no")).headers.get("www-authenticate")).toBe(
      "Bearer",
    );
    expect(errorResponse(appError("FORBIDDEN", "no")).headers.get("www-authenticate")).toBeNull();
  });

  it("omits data when there is no extra field", async () => {
    const body = await errorResponse(appError("NOT_FOUND", "gone")).json();
    expect(body).toEqual({ error: { code: "NOT_FOUND", message: "gone" } });
  });

  it("maps a Convex argument validation failure to 400", async () => {
    const response = errorResponse(
      new Error("[Request ID: 1] Server Error\nArgumentValidationError: Object is missing key 'x'"),
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("VALIDATION");
    expect(JSON.stringify(body)).not.toContain("missing key");
  });

  describe("argument validation errors name the argument, never the detail", () => {
    const backend = (body: string) =>
      new Error(`[Request ID: abc] Server Error\nArgumentValidationError: ${body}`);
    const dump =
      'Object: {key: "RMK-1", keyHash: "deadbeefdeadbeef", source: "cli", leaseTokenHash: "cafebabe", operationId: 12}\nValidator: v.object({key: v.string(), operationId: v.string(), leaseTokenHash: v.string(), keyHash: v.string()})';

    it("names an unknown argument, from the backend's text and from convex-test's", () => {
      expect(
        describeArgumentFailure(
          `Object contains extra field \`unexpected\` that is not in the validator.\n\n${dump}`,
        ),
      ).toEqual({
        message: 'Unknown argument "unexpected".',
        reason: "unknown_field",
        field: "unexpected",
      });
      expect(
        describeArgumentFailure("Validator error: Unexpected field `bogus` in object"),
      ).toEqual({
        message: 'Unknown argument "bogus".',
        reason: "unknown_field",
        field: "bogus",
      });
    });

    it("names a missing argument and nests it under its path", () => {
      expect(
        describeArgumentFailure(
          `Object is missing the required field \`operationId\`. Consider wrapping the field validator in \`v.optional(...)\` if this is expected.\n\n${dump}`,
        ),
      ).toEqual({
        message: 'Missing required argument "operationId".',
        reason: "missing_field",
        field: "operationId",
      });
      expect(
        describeArgumentFailure("Path: .body\nObject is missing the required field `baseRev`.\n"),
      ).toEqual({
        message: 'Missing required argument "body.baseRev".',
        reason: "missing_field",
        field: "body.baseRev",
      });
      expect(
        describeArgumentFailure("Validator error: Missing required field `teamKey` in object"),
      ).toMatchObject({
        field: "teamKey",
      });
    });

    it("names a wrongly typed argument and the expected type, never the value", () => {
      const text = `Value does not match validator.\nPath: .patch.title\nValue: 12\nValidator: v.string()`;
      expect(describeArgumentFailure(text)).toEqual({
        message: 'Argument "patch.title" has the wrong type; expected string.',
        reason: "wrong_type",
        field: "patch.title",
      });
      expect(
        describeArgumentFailure("Path: .labelIds[0]\nValue: 1\nValidator: v.string()").field,
      ).toBe("labelIds[0]");
      expect(describeArgumentFailure("Validator error: Expected `number`, got `x`")).toEqual({
        message: "An argument has the wrong type; expected number.",
        reason: "wrong_type",
      });
      // A validator that is not a plain type word is not repeated.
      expect(
        describeArgumentFailure(
          'Path: .status\nValue: "x"\nValidator: v.union(v.literal("draft"))',
        ),
      ).toMatchObject({ message: 'Argument "status" has the wrong type.' });
    });

    it("never repeats a value, a validator, a hash, the source or a stack", () => {
      const poisoned = [
        `Path: .keyHash\nObject contains extra field \`source\` that is not in the validator.\n\n${dump}`,
        `Object is missing the required field \`keyHash\`.\n\n${dump}`,
        `Path: .patch.source\nValue: "cafebabe"\nValidator: v.string()\n    at /home/app/convex/agentApi.ts:42:7`,
        "Object contains extra field `x y; DROP TABLE` that is not in the validator.",
        `Path: ../../etc/passwd\nValue: "x"\nValidator: v.string()`,
      ];
      for (const text of poisoned) {
        const result = describeArgumentFailure(text);
        const shown = JSON.stringify(result);
        for (const secret of [
          "deadbeef",
          "cafebabe",
          "keyHash",
          "source",
          "/home",
          "DROP",
          "passwd",
          "Validator",
          "at /",
        ]) {
          expect(shown, `${text} -> ${shown}`).not.toContain(secret);
        }
      }
    });

    it("shows leaseToken where the action's argument is leaseTokenHash", () => {
      expect(
        describeArgumentFailure(
          "Object contains extra field `leaseTokenHash` that is not in the validator.",
        ),
      ).toMatchObject({ message: 'Unknown argument "leaseToken".', field: "leaseToken" });
    });

    it("falls back to the generic message when nothing is identifiable", async () => {
      expect(describeArgumentFailure("something else entirely")).toEqual({
        message: "The request arguments are invalid.",
        reason: "invalid",
      });
      const response = errorResponse(backend("Value does not match validator."));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: {
          code: "VALIDATION",
          message: "The request arguments are invalid.",
          data: { reason: "invalid" },
        },
      });
    });

    it("builds a 400 VALIDATION response carrying data.field", async () => {
      const response = errorResponse(
        backend(
          `Object contains extra field \`unexpected\` that is not in the validator.\n\n${dump}`,
        ),
      );
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        error: {
          code: "VALIDATION",
          message: 'Unknown argument "unexpected".',
          data: { reason: "unknown_field", field: "unexpected" },
        },
      });
      for (const secret of [
        "deadbeef",
        "cafebabe",
        "keyHash",
        "leaseTokenHash",
        "Validator",
        "Request ID",
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it("does not treat an application error as a validation failure", async () => {
      const response = errorResponse(
        appError("VALIDATION", "title must not be empty", { field: "title" }),
      );
      expect(await response.json()).toEqual({
        error: { code: "VALIDATION", message: "title must not be empty", data: { field: "title" } },
      });
    });
  });

  it("hides every other error behind a fixed 500", async () => {
    for (const error of [
      new Error("db password is hunter2"),
      "boom",
      new ConvexError("not an app error"),
      appError("INTERNAL", "broken invariant at table x"),
    ]) {
      const response = errorResponse(error);
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body).toEqual({ error: { code: "INTERNAL", message: "Something went wrong." } });
    }
  });

  it("builds the 429 with a Retry-After of at least one second", async () => {
    const response = rateLimitedResponse(1500);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect((await response.json()).error.code).toBe("RATE_LIMITED");
    expect(rateLimitedResponse(0).headers.get("retry-after")).toBe("1");

    const fromModel = errorResponse(
      appError("RATE_LIMITED", "Too many comments", { retryAfterMs: 2500 }),
    );
    expect(fromModel.status).toBe(429);
    expect(fromModel.headers.get("retry-after")).toBe("3");
    expect(await fromModel.json()).toEqual({
      error: {
        code: "RATE_LIMITED",
        message: "Too many comments",
        data: { retryAfterMs: 2500 },
      },
    });

    const trial = errorResponse(
      appError("TRIAL_LIMIT_REACHED", "Limit reached", { resource: "issues", limit: 500 }),
    );
    expect(trial.status).toBe(403);
    expect(await trial.json()).toEqual({
      error: {
        code: "TRIAL_LIMIT_REACHED",
        message: "Limit reached",
        data: { resource: "issues", limit: 500 },
      },
    });
  });

  it("builds a 200 data envelope, never cached and with no CORS headers", async () => {
    const responses = [okResponse({ a: 1 }), errorResponse(new Error("x")), rateLimitedResponse(1)];
    expect(await responses[0]!.json()).toEqual({ data: { a: 1 } });
    for (const response of responses) {
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect([...response.headers.keys()].filter((h) => h.startsWith("access-control-"))).toEqual(
        [],
      );
    }
  });
});
