import { getCeciliaSdk, type RendererExtensionContext } from '@acidify/cecilia-plugin-sdk/renderer';
import { Button, Dialog, Stack, toast } from '@acidify/cecilia-plugin-sdk/ui';
import { Copy, ExternalLink, QrCode } from 'lucide-react';

import { parseHttpUrl } from './decode';

function copyText(text: string) {
  getCeciliaSdk()
    .clipboard.writeText(text)
    .then(() => toast('已复制'))
    .catch(() => toast.danger('复制失败'));
}

export function QrScanDialog({
  ctx,
  results,
  onClose,
}: {
  ctx: RendererExtensionContext;
  results: readonly string[];
  onClose: () => void;
}) {
  const single = results.length === 1 ? results[0] : undefined;
  const singleUrl = single ? parseHttpUrl(single) : null;

  const openUrl = (url: string) => {
    onClose();
    ctx.links.open(url);
  };

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <QrCode className="size-4 text-muted" aria-hidden="true" />
          <span>{results.length > 1 ? `识别到 ${results.length} 个二维码` : '二维码识别结果'}</span>
        </span>
      }
      className="max-w-md"
      footer={
        single !== undefined ? (
          <Stack direction="horizontal" justify="end" gap="sm" className="w-full">
            <Button variant="secondary" size="sm" onPress={onClose}>
              关闭
            </Button>
            {singleUrl ? (
              <>
                <Button variant="secondary" size="sm" onPress={() => copyText(single)}>
                  <Copy className="size-3.5" aria-hidden="true" />
                  复制
                </Button>
                <Button variant="primary" size="sm" onPress={() => openUrl(singleUrl)}>
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  打开链接
                </Button>
              </>
            ) : (
              <Button variant="primary" size="sm" onPress={() => copyText(single)}>
                <Copy className="size-3.5" aria-hidden="true" />
                复制内容
              </Button>
            )}
          </Stack>
        ) : (
          <Stack direction="horizontal" justify="end" gap="sm" className="w-full">
            <Button variant="secondary" size="sm" onPress={onClose}>
              关闭
            </Button>
          </Stack>
        )
      }
    >
      {single !== undefined ? (
        <div className="max-h-60 overflow-y-auto rounded-xl border border-separator bg-default/40 px-3.5 py-2.5">
          <p
            className={`selectable whitespace-pre-wrap break-all text-foreground text-sm leading-relaxed ${
              singleUrl ? 'font-mono text-xs' : ''
            }`}
          >
            {single}
          </p>
        </div>
      ) : (
        <Stack gap="sm">
          {results.map((value) => {
            const url = parseHttpUrl(value);
            return (
              <div key={value} className="flex flex-col gap-2 rounded-xl border border-separator bg-default/40 p-3">
                <p
                  className={`selectable max-h-36 overflow-y-auto whitespace-pre-wrap break-all text-foreground text-sm leading-relaxed ${
                    url ? 'font-mono text-xs' : ''
                  }`}
                >
                  {value}
                </p>
                <Stack direction="horizontal" justify="end" gap="xs">
                  <Button variant="ghost" size="sm" onPress={() => copyText(value)}>
                    <Copy className="size-3.5" aria-hidden="true" />
                    复制
                  </Button>
                  {url && (
                    <Button variant="secondary" size="sm" onPress={() => openUrl(url)}>
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      打开链接
                    </Button>
                  )}
                </Stack>
              </div>
            );
          })}
        </Stack>
      )}
    </Dialog>
  );
}
