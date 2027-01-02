import { createFileRoute } from "@tanstack/react-router";
import { DataProtectionContent } from "@/components/legal/data-protection-content";

export const Route = createFileRoute("/data-protection")({
  head: () => ({
    meta: [
      { title: "Data Protection — Rumik" },
      {
        name: "description",
        content:
          "How Rumik Cloud (rumik.dev) protects your data, in plain words, and where the limits are.",
      },
    ],
  }),
  component: DataProtectionContent,
});
