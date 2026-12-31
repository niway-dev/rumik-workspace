import type { TestConvex } from "./helpers";

export const ORIGIN = "http://localhost:3004";
export const PASSWORD = "correct horse battery";

export async function totpFrom(totpURI: string): Promise<string> {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const encoded = new URL(totpURI).searchParams.get("secret")!;
  const bits = [...encoded].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Uint8Array.from(bits.match(/.{8}/g) ?? [], (byte) => Number.parseInt(byte, 2));
  const counter = new DataView(new ArrayBuffer(8));
  counter.setUint32(4, Math.floor(Date.now() / 30_000));
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, counter.buffer));
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, "0");
}

export const wrongCode = (code: string) =>
  String((Number(code) + 500_000) % 1_000_000).padStart(6, "0");

function setCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const raw = headers.getSetCookie?.() ?? [response.headers.get("set-cookie") ?? ""];
  return raw
    .flatMap((value) => value.split(/,(?=\s*[\w.-]+=)/))
    .filter((value) => value.trim() !== "");
}

export function browser(t: TestConvex, address = "198.51.100.1") {
  const jar = new Map<string, string>();
  const request = async (path: string, body?: unknown) => {
    const response = await t.fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: ORIGIN,
        "x-forwarded-for": address,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(jar.size === 0
          ? {}
          : { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; ") }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of setCookies(response)) {
      const [pair] = cookie.split(";");
      const at = pair!.indexOf("=");
      const name = pair!.slice(0, at).trim();
      const value = pair!.slice(at + 1).trim();
      if (value === "" || /max-age=0\b/i.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
    return response;
  };
  return {
    jar,
    post: (path: string, body: unknown = {}) => request(`/api/auth${path}`, body),
    get: (path: string) => request(`/api/auth${path}`),
    session: async () => await (await request("/api/auth/get-session")).json(),
    signIn: (email: string, password = PASSWORD) =>
      request("/api/auth/sign-in/email", { email, password }),
  };
}
