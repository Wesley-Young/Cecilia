import { createRendererRpc, defineRendererPlugin } from '@acidify/cecilia-plugin-sdk/renderer';
import { QrCode } from 'lucide-react';

import type { QmPreviewRpcContract } from './contract';
import { isQmShareUrl, parseQmUrl } from './links';
import { QmShareDialog } from './QmShareDialog';

export const qmPreviewRendererPlugin = defineRendererPlugin({
  activate(ctx) {
    const rpc = createRendererRpc<QmPreviewRpcContract>(ctx);
    ctx.links.registerHandler({
      id: 'qm-share',
      priority: 100,
      resolve(url) {
        const parsed = parseQmUrl(url);
        if (parsed) {
          return {
            kind: 'handle',
            label: '查看二维码',
            icon: <QrCode className="size-3.5" />,
            open: (_href, helpers) => {
              ctx.overlays.open('qm-share', ({ close }) => (
                <QmShareDialog ctx={ctx} rpc={rpc} link={parsed} onClose={close} onOpenPeer={helpers.openPeer} />
              ));
            },
          };
        }
        if (isQmShareUrl(url)) {
          return {
            kind: 'block',
            reason: 'QQ 分享链接请用手机 QQ 扫码打开',
          };
        }
        return null;
      },
    });
  },
});
