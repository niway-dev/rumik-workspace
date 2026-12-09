import { handler } from "@/lib/auth/auth-server";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        return handler(request);
      },
      POST: async ({ request }) => {
        return handler(request);
      },
      PUT: async ({ request }) => {
        return handler(request);
      },
      PATCH: async ({ request }) => {
        return handler(request);
      },
      DELETE: async ({ request }) => {
        return handler(request);
      },
    },
  },
});
