import { serviceToken } from '@fraqjs/kernel';
import { protocol } from 'electron';

import type { ShellInfo } from '#main/shell-rpc.ts';
import type { AssetOptions } from './assets.ts';
import { appOrigin, appScheme } from './scheme.ts';

export interface ProtocolOptions extends AssetOptions {
  info: ShellInfo;
  /** Local cache directory for downloaded system face packages. */
  facesDir: string;
  /** Root directory containing per-profile client cache folders (`<profileId>/custom-faces/`, `<profileId>/voice-cache/`). */
  profilesDir: string;
}

/** Serves app://cecilia: `/api/trpc` goes to the shell router, everything else is the renderer. */
export class AppProtocol {
  static readonly token = serviceToken<AppProtocol>('cecilia/AppProtocol');
  /** The origin pages are loaded from. */
  readonly origin = appOrigin;

  dispose() {
    protocol.unhandle(appScheme);
  }
}
