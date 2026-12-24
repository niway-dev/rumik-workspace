import { useCallback } from "react";
import { toast } from "sonner";
import { Button, Input, isPlainEnter } from "@rumik/web-ui";

import { errorMessage } from "@/lib/convex-errors";

/** Runs a write and surfaces a failure as a toast; resolves to whether it succeeded. */
export function useRun() {
  return useCallback(async (action: () => Promise<unknown>): Promise<boolean> => {
    try {
      await action();
      return true;
    } catch (error) {
      toast.error(errorMessage(error));
      return false;
    }
  }, []);
}

/** The editable name of a catalog row, with a Save button that shows only when it changed. */
export function NameEditor(props: {
  kind: string;
  name: string;
  draft: string;
  dirty: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  const { kind, name, draft, dirty, onChange, onSave } = props;
  return (
    <>
      <Input
        aria-label={`Name of ${kind} ${name}`}
        value={draft}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (isPlainEnter(event) && dirty) {
            event.preventDefault();
            onSave();
          }
        }}
      />
      {dirty ? (
        <Button size="sm" aria-label={`Save ${name}`} onClick={onSave}>
          Save
        </Button>
      ) : null}
    </>
  );
}
