import type { ConvexQueryClient } from "@convex-dev/react-query";
import { QueryCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { errorData, errorMessage } from "./convex-errors";
import { reportError } from "./telemetry";

// Create a new QueryClient per request (required for SSR)
export function createQueryClient(convexQueryClient: ConvexQueryClient) {
  return new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: convexQueryClient.hashFn(),
        queryFn: convexQueryClient.queryFn(),
      },
    },
    queryCache: new QueryCache({
      onError: (error, query) => {
        // A revoked member is sent away by the workspace layout; a toast would only repeat it.
        if (errorData(error)?.code === "MEMBER_REVOKED") return;
        reportError(error, { source: "query" });
        toast.error(errorData(error) ? errorMessage(error) : `Error: ${error.message}`, {
          action: {
            label: "retry",
            onClick: query.invalidate,
          },
        });
      },
    }),
  });
}
