import { Button } from "@/ui/button";
import styles from "./account.module.css";

/** The app does not launch the browser (no opener plugin), so a URL is selectable text plus Copy. */
export function CopyLink({ url }: { url: string }) {
  return (
    <div className={styles.copyRow}>
      <code className={styles.url}>{url}</code>
      <Button onClick={() => void navigator.clipboard.writeText(url)}>Copy</Button>
    </div>
  );
}
