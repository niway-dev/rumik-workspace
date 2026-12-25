import { toast } from "sonner";
import type { FieldSaveResult } from "@rumik/web-ui";

import { errorData, errorMessage } from "@/lib/convex-errors";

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

/** Runs the write of one field: a refusal of `field` goes back to it, any other failure is a toast. */
export async function saveField(
  field: string,
  action: () => Promise<unknown>,
): Promise<FieldSaveResult> {
  try {
    await action();
    return null;
  } catch (error) {
    const data = errorData(error);
    if (data?.field !== field) {
      toast.error(errorMessage(error));
      return false;
    }
    return data.code === "VALIDATION" ? data.message : errorMessage(error);
  }
}
