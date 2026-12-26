import { Button } from "@rumik/web-ui";
import styles from "./account.module.css";

/**
 * The app does not launch the browser (no opener plugin), so a URL is selectable text plus a
 * button that copies it. `label` names the button when "Copy" alone is not clear enough.
 */
export function CopyLink({ url, label = "Copy" }: { url: string; label?: string }) {
  return (
    <div className={styles.copyRow}>
      <code className={styles.url}>{url}</code>
      <Button
        type="button"
        variant="outline"
        onClick={() => void navigator.clipboard.writeText(url)}
      >
        {label}
      </Button>
    </div>
  );
}
