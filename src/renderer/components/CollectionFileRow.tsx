import type { CollectionFileInfo } from '@acidify/cecilia-core/model/collection';
import { Button, Chip, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FolderOpen } from 'lucide-react';

import { FileIcon } from '@/components/FileIcon';
import { collectionDownloadKey } from '@/lib/collections';
import { fileSize } from '@/lib/format';
import { coreClient, errorMessage, shell, shellClient } from '@/lib/rpc';

interface Props {
  cid: string;
  fileInfo: CollectionFileInfo;
  online: boolean;
  compact?: boolean;
}

/** Displays one QQ Collection file/video attachment with direct-to-Downloads saving and live progress. */
export default function CollectionFileRow({ cid, fileInfo, online, compact = false }: Props) {
  const info = useQuery(shell.system.info.queryOptions());
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const accountId = accounts.data?.activeId ?? null;
  const key = collectionDownloadKey(cid, fileInfo.fid);

  const downloadState = useQuery({
    ...shell.downloads.list.queryOptions({ accountId: accountId ?? '' }),
    enabled: accountId !== null && Boolean(fileInfo.fid),
    select: (downloads) => downloads[key],
  }).data;

  const download = useMutation({
    mutationFn: async () => {
      if (!accountId) throw new Error('当前账号不可用');
      const link = await coreClient.collections.fileDownloadUrl.mutate({
        cid,
        fileInfo,
      });
      return shellClient.downloads.startCollection.mutate({
        accountId,
        cid,
        fileId: fileInfo.fid,
        name: fileInfo.name || fileInfo.fid,
        size: fileInfo.size,
        url: link.url,
        cookie: link.cookie || undefined,
      });
    },
    onSuccess: (result) => toast(`已下载 ${result.fileName}`),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const reveal = useMutation(
    shell.downloads.reveal.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const downloading = downloadState?.status === 'downloading' || download.isPending;
  const active = downloadState?.status === 'downloading' ? downloadState : undefined;
  const saved = !downloading && downloadState?.status === 'downloaded' ? downloadState : undefined;

  const percent =
    active && active.total > 0 ? Math.min(100, Math.round((active.received / active.total) * 100)) : undefined;
  const revealLabel = info.data?.platform === 'darwin' ? '在访达中显示' : '打开所在文件夹';

  let subtitle = fileInfo.size > 0 ? fileSize(fileInfo.size) : '';
  if (downloading) {
    if (percent !== undefined && active) {
      subtitle = `正在下载 ${percent}%（${fileSize(active.received)} / ${fileSize(active.total)}）`;
    } else {
      subtitle = '准备下载…';
    }
  }

  const handleAction = () => {
    if (saved) {
      reveal.mutate({ path: saved.path });
      return;
    }
    if (!online || !accountId || !fileInfo.fid || downloading) return;
    download.mutate();
  };

  return (
    <div
      className={`flex items-center gap-3 rounded-xl border border-separator bg-default/40 ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'}`}
    >
      <FileIcon name={fileInfo.name || 'file'} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-sm">{fileInfo.name || '未命名文件'}</p>
        {(subtitle || saved) && (
          <div className="mt-0.5 flex items-center gap-2 text-muted text-xs tabular-nums">
            {subtitle && <span className="truncate">{subtitle}</span>}
            {saved && (
              <Chip size="sm" variant="soft" color="success" className="h-4.5 px-1.5 text-[10px]">
                已下载
              </Chip>
            )}
          </div>
        )}
      </div>
      <Button
        size="sm"
        variant={saved ? 'secondary' : 'ghost'}
        isDisabled={!saved && (!online || !accountId || !fileInfo.fid || downloading)}
        onPress={handleAction}
        className="shrink-0"
      >
        {downloading ? (
          <Spinner size="sm" color="current" className="size-3.5" />
        ) : saved ? (
          <FolderOpen className="size-3.5" aria-hidden="true" />
        ) : (
          <Download className="size-3.5" aria-hidden="true" />
        )}
        {downloading ? '下载中' : saved ? revealLabel : '下载'}
      </Button>
    </div>
  );
}
