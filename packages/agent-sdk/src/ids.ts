import { newLogicalId } from "@rumik/domain/scope";

export { newLogicalId as newUuidV7 };

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * A lease token: 32 random bytes as 43 URL-safe characters (the server needs at least 32). The
 * caller keeps it; only its hash is stored, and `leases.renew` and `leases.release` need the same one.
 * It never starts with "-": `--lease-token -abc` reads as another flag, so such a draw is thrown away.
 */
export function newLeaseToken(): string {
  const bytes = new Uint8Array(32);
  do {
    crypto.getRandomValues(bytes);
  } while (BASE64URL[bytes[0]! >> 2] === "-");
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += BASE64URL[(acc >> bits) & 63];
    }
  }
  if (bits > 0) out += BASE64URL[(acc << (6 - bits)) & 63];
  return out;
}
