import { toast } from "sonner";

import { errorMessage } from "@/lib/convex-errors";

/** Runs a write and says what the server refused in a toast; resolves to whether it succeeded. */
export async function attempt(action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    toast.error(errorMessage(error));
    return false;
  }
}
