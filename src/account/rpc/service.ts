import { type Logger, serviceToken } from '@fraqjs/kernel';
import type { MessagePortMain } from 'electron';

import { servePort } from './port-server.ts';
import type { CoreRouter } from './router.ts';

/** Accepts RPC connections, one MessagePort per window. */
export class RpcServer {
  static readonly token = serviceToken<RpcServer>('cecilia/RpcServer');
  private readonly connections = new Set<() => void>();
  private readonly router: CoreRouter;
  private readonly logger: Logger;

  constructor(router: CoreRouter, logger: Logger) {
    this.router = router;
    this.logger = logger;
  }

  connect(port: MessagePortMain) {
    const close = servePort(port, {
      router: this.router,
      createContext: () => ({ logger: this.logger }),
      onError: (error, path) => this.logger.error(`RPC ${path} failed`, error),
    });
    this.connections.add(close);
    port.on('close', () => this.connections.delete(close));
  }

  dispose() {
    for (const close of this.connections) close();
    this.connections.clear();
  }
}
