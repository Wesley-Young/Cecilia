import { type Logger, serviceToken } from '@fraqjs/kernel';

import type { CoreRouter } from './router.ts';

/** Holds the account's `CoreRouter` so transport layers (MessagePort or HTTP/2) can serve it without coupling. */
export class CoreRpc {
  static readonly token = serviceToken<CoreRpc>('cecilia/CoreRpc');
  readonly router: CoreRouter;
  readonly logger: Logger;

  constructor(router: CoreRouter, logger: Logger) {
    this.router = router;
    this.logger = logger;
  }
}
