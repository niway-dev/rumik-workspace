import { createFileRoute } from "@tanstack/react-router";
import { TermsOfServiceContent } from "@/components/legal/terms-content";

export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: "Terms of Service — Rumik" },
      {
        name: "description",
        content:
          "Terms of Service for Rumik Cloud (rumik.dev) alongside the MIT License for the Rumik open-source core.",
      },
    ],
  }),
  component: TermsOfServiceContent,
});
