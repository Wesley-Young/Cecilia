import {
  maxProtocolCommandsPerPlugin,
  maxProtocolPayloadBytes,
  type RawSsoPushPacket,
} from '@acidify/cecilia-core/model/protocol';
import type { ProtocolService } from '@acidify/cecilia-core/protocol/service';
import { z } from 'zod';

import { hostProcedure } from '../procedures.ts';

const pluginIdSchema = z.string().trim().min(1).max(64);
const cmdSchema = z.string().trim().min(1).max(128);

const sendInput = z.object({
  pluginId: pluginIdSchema,
  cmd: cmdSchema,
  payload: z
    .instanceof(Uint8Array)
    .refine((bytes) => bytes.byteLength <= maxProtocolPayloadBytes, '协议请求体超过大小上限'),
  timeoutMs: z.number().int().positive().optional(),
});

const pushesInput = z.object({
  pluginId: pluginIdSchema,
  commands: z.array(cmdSchema).min(1).max(maxProtocolCommandsPerPlugin),
});

const resolveUidInput = z.object({
  pluginId: pluginIdSchema,
  uin: z.number().int().positive(),
  groupHint: z.number().int().positive().optional(),
  cacheOnly: z.boolean().optional(),
});

const resolveUinInput = z.object({
  pluginId: pluginIdSchema,
  uid: z.string().trim().min(1).max(128),
  cacheOnly: z.boolean().optional(),
});

/** Host-only routes for plugin protocol packet send/receive, static context lookup, and `uin <-> uid` resolution. */
export function protocolRoutes(protocol: ProtocolService) {
  return {
    context: hostProcedure.query(() => protocol.getContext()),
    send: hostProcedure.input(sendInput).mutation(({ input }) => protocol.sendPacket(input)),
    resolveUid: hostProcedure.input(resolveUidInput).query(({ input }) =>
      protocol.resolveUid(input.pluginId, input.uin, {
        groupHint: input.groupHint,
        cacheOnly: input.cacheOnly,
      }),
    ),
    resolveUin: hostProcedure
      .input(resolveUinInput)
      .query(({ input }) => protocol.resolveUin(input.pluginId, input.uid, { cacheOnly: input.cacheOnly })),
    pushes: hostProcedure.input(pushesInput).subscription(async function* ({ input, signal }) {
      const queue: RawSsoPushPacket[] = [];
      let wake: (() => void) | undefined;
      let done = false;

      const notify = () => {
        const fn = wake;
        wake = undefined;
        fn?.();
      };

      const stop = protocol.subscribePushes(input, (packet) => {
        if (done) return;
        // Bound buffered pushes in case a consumer lags behind high-frequency server traffic.
        if (queue.length >= 256) queue.shift();
        queue.push(packet);
        notify();
      });

      const onAbort = () => {
        done = true;
        stop();
        notify();
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        while (!done) {
          if (queue.length === 0) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            continue;
          }
          const next = queue.shift();
          if (next) yield next;
        }
      } finally {
        done = true;
        signal?.removeEventListener('abort', onAbort);
        stop();
      }
    }),
  };
}
