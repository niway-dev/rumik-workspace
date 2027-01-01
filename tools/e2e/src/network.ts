import type { BrowserContext, WebSocketRoute } from "@playwright/test";
import { PORTS } from "./config";

type ClientMessage = { type: string; requestId?: number; udfPath?: string };
type ServerMessage = { type: string; requestId?: number };

// Why the socket and not only the network: docs/features/ci-and-release.md.
export class Network {
  private online = true;
  private readonly sockets = new Set<{ page: WebSocketRoute; server: WebSocketRoute }>();
  private losing: { fn: string; lost: () => void } | null = null;
  private waiting: { fn: string; called: () => void } | null = null;

  private constructor(private readonly context: BrowserContext) {}

  // Before the first page opens: a page loaded earlier keeps its own sockets.
  static async attach(context: BrowserContext): Promise<Network> {
    const network = new Network(context);
    await context.routeWebSocket(
      (url) => url.port === String(PORTS.convex),
      (page) => network.connect(page),
    );
    return network;
  }

  async goOffline() {
    this.cut();
    await this.context.setOffline(true);
  }

  async goOnline() {
    this.online = true;
    await this.context.setOffline(false);
  }

  async loseAnswerTo(fn: string): Promise<void> {
    await new Promise<void>((lost) => {
      this.losing = { fn, lost };
    });
    await this.context.setOffline(true);
  }

  async nextCallOf(fn: string): Promise<void> {
    await new Promise<void>((called) => {
      this.waiting = { fn, called };
    });
  }

  private cut() {
    this.online = false;
    for (const { page, server } of this.sockets) {
      void page.close();
      void server.close();
    }
    this.sockets.clear();
  }

  private connect(page: WebSocketRoute) {
    if (!this.online) {
      void page.close();
      return;
    }
    const server = page.connectToServer();
    const socket = { page, server };
    this.sockets.add(socket);
    const awaited = new Set<number>();

    page.onMessage((message) => {
      const sent = JSON.parse(String(message)) as ClientMessage;
      if (sent.type === "Mutation") {
        if (sent.udfPath === this.losing?.fn) awaited.add(sent.requestId!);
        if (sent.udfPath === this.waiting?.fn) {
          this.waiting?.called();
          this.waiting = null;
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (this.losing !== null && awaited.size > 0) {
        const answer = JSON.parse(String(message)) as ServerMessage;
        if (answer.type === "MutationResponse" && awaited.has(answer.requestId!)) {
          const { lost } = this.losing;
          this.losing = null;
          this.cut();
          lost();
          return;
        }
      }
      page.send(message);
    });
    page.onClose(() => {
      this.sockets.delete(socket);
      void server.close();
    });
    server.onClose(() => {
      this.sockets.delete(socket);
      void page.close();
    });
  }
}
