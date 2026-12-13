// The Dedicated Worker of the web replica. Stays tiny on purpose (spec 4.2): it takes the Web
// Lock first, and only the leader's worker then imports `open-opfs-replica`, which pulls in the
// 900 KB WASM. Tabs that only queue for the lock never download it.
import { runSqliteWorker } from "./sqlite-worker-host";

runSqliteWorker(self as unknown as Parameters<typeof runSqliteWorker>[0], {
  locks: navigator.locks as unknown as Parameters<typeof runSqliteWorker>[1]["locks"],
  openReplica: async (options) => (await import("./open-opfs-replica")).openOpfsReplica(options),
});
