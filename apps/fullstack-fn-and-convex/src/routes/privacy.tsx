import { createFileRoute } from "@tanstack/react-router";
import { PrivacyPolicyContent } from "@/components/legal/privacy-content";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy — Rumik" },
      {
        name: "description",
        content:
          "How Rumik Cloud (rumik.dev) handles account, workspace, and Google OAuth data, and how self-hosted MIT deployments differ.",
      },
    ],
  }),
  component: PrivacyPolicyContent,
});
