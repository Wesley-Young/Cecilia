import {
  defineRendererPlugin,
  type MediaViewerImage,
  type RendererExtensionContext,
} from '@acidify/cecilia-plugin-sdk/renderer';
import { toast } from '@acidify/cecilia-plugin-sdk/ui';
import { ScanQrCode } from 'lucide-react';

import { decodeQrCodesFromImage } from './decode';
import { QrScanDialog } from './QrScanDialog';

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function formatError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '二维码识别失败';
}

export const qrScanRendererPlugin = defineRendererPlugin({
  activate(ctx: RendererExtensionContext) {
    let activeScan: AbortController | undefined;

    const scanImage = async (image: MediaViewerImage) => {
      activeScan?.abort();
      const controller = new AbortController();
      activeScan = controller;
      try {
        const media = await ctx.media.read(image, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const results = await decodeQrCodesFromImage(media.data, media.mimeType);
        if (controller.signal.aborted) return;
        if (results.length === 0) {
          toast('未识别到二维码');
          return;
        }
        ctx.overlays.open('qr-scan', ({ close }) => <QrScanDialog ctx={ctx} results={results} onClose={close} />);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        toast.danger(formatError(error));
      } finally {
        if (activeScan === controller) activeScan = undefined;
      }
    };

    ctx.subscriptions.add(() => {
      activeScan?.abort();
      activeScan = undefined;
    });

    ctx.menus.register('menu.image-viewer', {
      id: 'scan-qr',
      label: '识别二维码',
      icon: <ScanQrCode className="size-3.5" aria-hidden="true" />,
      priority: 70,
      when: ({ ready }) => ready,
      onAction: async ({ image }) => {
        await scanImage(image);
      },
    });
  },
});
