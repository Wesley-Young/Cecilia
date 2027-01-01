import { AppError, type AppErrorKind } from '@acidify/cecilia-core/errors';
import type { Logger } from '@fraqjs/kernel';
import { initTRPC, type TRPC_ERROR_CODE_KEY, TRPCError } from '@trpc/server';
import { z } from 'zod';

export type RpcCallerRole = 'host' | 'window';

export interface RpcContext {
  logger: Logger;
  caller: RpcCallerRole;
}

const t = initTRPC.context<RpcContext>().create({
  isServer: true,
  errorFormatter({ shape, error }) {
    const validation = error.cause instanceof z.ZodError ? error.cause : undefined;
    return {
      ...shape,
      message:
        error.code === 'INTERNAL_SERVER_ERROR'
          ? '操作失败，请稍后重试'
          : (validation?.issues[0]?.message ?? shape.message),
      data: {
        ...shape.data,
        stack: undefined,
        // Forms show each message next to its field.
        fieldErrors: validation ? (z.flattenError(validation).fieldErrors as Record<string, string[]>) : undefined,
      },
    };
  },
});

const errorCodes = {
  bad_request: 'BAD_REQUEST',
  forbidden: 'FORBIDDEN',
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  precondition_failed: 'PRECONDITION_FAILED',
  too_many_requests: 'TOO_MANY_REQUESTS',
  bad_gateway: 'BAD_GATEWAY',
} as const satisfies Record<AppErrorKind, TRPC_ERROR_CODE_KEY>;

export const router = t.router;

/** Base of every procedure: maps AppError to the matching tRPC error; anything else stays an internal error. */
export const publicProcedure = t.procedure.use(async ({ next }) => {
  const result = await next();
  if (!result.ok && result.error.cause instanceof AppError) {
    const { cause } = result.error;
    throw new TRPCError({ code: errorCodes[cause.kind], message: cause.message, cause });
  }
  return result;
});

/** Procedure restricted exclusively to trusted main-process host callers (blocked from renderer window ports). */
export const hostProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.caller !== 'host') {
    throw new TRPCError({ code: 'FORBIDDEN', message: '该接口仅允许宿主进程调用' });
  }
  return next();
});

export const sceneInput = z.enum(['friend', 'group', 'dataline']);

export const peerInput = z.object({
  scene: sceneInput,
  uin: z.number().int().positive(),
});
