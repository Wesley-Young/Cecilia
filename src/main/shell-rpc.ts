import { type inferRouterOutputs, initTRPC, TRPCError } from '@trpc/server';
import { app, ClipboardItem, clipboard, nativeImage, net, shell } from 'electron';
import { z } from 'zod';

import type { Peer } from '#core/model/peer.ts';

import { access } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';

const t = initTRPC.create({ isServer: true });

const peerInput = z.object({
  scene: z.enum(['friend', 'group']),
  uin: z.number().int().positive(),
});

export interface ShellInfo {
  name: string;
  version: string;
  platform: NodeJS.Platform;
  arch: NodeJS.Architecture;
  electron: string;
  /** Running against the mock client instead of a real account. */
  mock: boolean;
}

/** Reveals a downloaded file in the system file manager; only direct children of Downloads are accepted. */
async function revealDownload(targetPath: string) {
  const downloadsDir = resolve(app.getPath('downloads'));
  const resolved = resolve(targetPath);
  const rel = relative(downloadsDir, resolved);
  if (!rel || rel.startsWith('..') || rel.includes(sep) || resolved === downloadsDir) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: '无效的文件路径' });
  }
  try {
    await access(resolved);
  } catch {
    throw new TRPCError({ code: 'NOT_FOUND', message: '文件已不存在，请重新下载' });
  }
  shell.showItemInFolder(resolved);
}

/** Puts a picture the window shows on the clipboard: a data URL as it is, an https one downloaded first. */
async function copyImage(src: string) {
  let image: Electron.NativeImage;
  if (src.startsWith('data:')) {
    image = nativeImage.createFromDataURL(src);
  } else {
    const response = await net.fetch(src);
    if (!response.ok) throw new TRPCError({ code: 'BAD_GATEWAY', message: '图片下载失败' });
    image = nativeImage.createFromBuffer(Buffer.from(await response.arrayBuffer()));
  }
  // Electron decodes PNG and JPEG everywhere; other formats depend on the platform.
  if (image.isEmpty()) throw new TRPCError({ code: 'BAD_REQUEST', message: '无法复制这种格式的图片' });
  // As PNG, which every app reads.
  await clipboard.write([
    new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) }),
  ]);
}

export interface WindowSession {
  getRestoredChat(): Peer | null;
  setActiveChat(peer: Peer | null): void;
}

/** The main process's own RPC surface, served over app://. Account features live in the core router instead. */
export function createShellRouter(info: ShellInfo, window: WindowSession) {
  return t.router({
    system: {
      info: t.procedure.query(() => info),
    },
    window: {
      restoredChat: t.procedure.query(() => window.getRestoredChat()),
      setActiveChat: t.procedure
        .input(z.object({ peer: peerInput.nullable() }))
        .mutation(({ input }) => window.setActiveChat(input.peer)),
    },
    clipboard: {
      // Only what the window can show: images from the server and ones it holds itself.
      copyImage: t.procedure
        .input(z.object({ src: z.string().regex(/^(https:|data:image\/)/) }))
        .mutation(({ input }) => copyImage(input.src)),
    },
    files: {
      reveal: t.procedure
        .input(z.object({ path: z.string().min(1) }))
        .mutation(({ input }) => revealDownload(input.path)),
    },
  });
}

export type ShellRouter = ReturnType<typeof createShellRouter>;
export type ShellOutputs = inferRouterOutputs<ShellRouter>;
