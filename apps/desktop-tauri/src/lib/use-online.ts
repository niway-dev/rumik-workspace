import { useEffect, useState } from "react";
import type { ConvexReactClient } from "convex/react";

/** The client has no change event for its connection, so this polls it once a second. */
export function useOnline(client: Pick<ConvexReactClient, "connectionState">): boolean {
  const [online, setOnline] = useState(() => client.connectionState().isWebSocketConnected);
  useEffect(() => {
    const read = () => setOnline(client.connectionState().isWebSocketConnected);
    read();
    const id = setInterval(read, 1000);
    return () => clearInterval(id);
  }, [client]);
  return online;
}
