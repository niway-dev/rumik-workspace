import * as server from "@rumik/convex-api/convex/lib/attachmentFiles";
import * as client from "@rumik/web-ui";
import { describe, expect, it } from "vitest";
import en from "../../../../../packages/i18n/messages/en.json";
import es from "../../../../../packages/i18n/messages/es.json";

const MIB = 1024 * 1024;

describe("file size limits", () => {
  it("are the same where a file is picked and where the server accepts it", () => {
    expect(client.MAX_IMAGE_BYTES).toBe(server.MAX_IMAGE_BYTES);
    expect(client.MAX_VIDEO_BYTES).toBe(server.MAX_VIDEO_BYTES);
    expect(client.MAX_PDF_BYTES).toBe(server.MAX_PDF_BYTES);
  });

  it.each([
    ["en", en],
    ["es", es],
  ])("are the numbers the %s refusal names", (_locale, catalog) => {
    const words = JSON.stringify(catalog);
    const named = (key: string) => new RegExp(`"${key}":"[^"]*?(\\d+) MB`).exec(words)?.[1];
    expect(Number(named("imageTooBig"))).toBe(server.MAX_IMAGE_BYTES / MIB);
    expect(Number(named("videoTooBig"))).toBe(server.MAX_VIDEO_BYTES / MIB);
    expect(Number(named("pdfTooBig"))).toBe(server.MAX_PDF_BYTES / MIB);
  });
});
