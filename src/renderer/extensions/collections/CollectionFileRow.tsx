import type { CollectionFileInfo } from '@acidify/cecilia-core/model/collection';
import { Button, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, FolderOpen, X } from 'lucide-react';

import { FileIcon } from '@/components/FileIcon';
import { cancelDownload, startCollectionDownload, usePendingDownload } from '@/lib/download';
import { fileSize } from '@/lib/format';
import { errorMessage, shell } from '@/lib/rpc';
import { collectionDownloadKey } from './state';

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
  const pending = usePendingDownload(accountId, fileInfo.fid ? key : undefined);

  const download = useMutation({
    mutationFn: () => {
      if (!accountId) throw new Error('当前账号不可用');
      return startCollectionDownload({ accountId, cid, key, fileInfo });
    },
    onSuccess: (result) => {
      if (result.status === 'downloaded') toast(`已下载 ${result.fileName}`);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const cancel = useMutation({
    mutationFn: ({ accountId: id, key: downloadKey }: { accountId: string; key: string }) =>
      cancelDownload(id, downloadKey),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const reveal = useMutation(
    shell.downloads.reveal.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const downloading = downloadState?.status === 'downloading' || pending;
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
    if (downloading) {
      if (accountId) cancel.mutate({ accountId, key });
      return;
    }
    if (saved) {
      reveal.mutate({ path: saved.path });
      return;
    }
    if (!online || !accountId || !fileInfo.fid) return;
    download.mutate();
  };

  return (
    <div
      className={`flex items-center gap-3 rounded-xl border border-separator bg-default/40 ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'}`}
    >
      <FileIcon name={fileInfo.name || 'file'} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-sm">{fileInfo.name || '未命名文件'}</p>
        {subtitle && <p className="mt-0.5 truncate text-muted text-xs tabular-nums">{subtitle}</p>}
      </div>
      <Button
        size="sm"
        variant={saved ? 'secondary' : 'ghost'}
        aria-label={downloading ? `取消下载：${fileInfo.name || '未命名文件'}` : undefined}
        isDisabled={downloading ? !accountId || cancel.isPending : !saved && (!online || !accountId || !fileInfo.fid)}
        onPress={handleAction}
        className="shrink-0"
      >
        {downloading ? (
          <X className="size-3.5" aria-hidden="true" />
        ) : saved ? (
          <FolderOpen className="size-3.5" aria-hidden="true" />
        ) : (
          <Download className="size-3.5" aria-hidden="true" />
        )}
        {downloading ? '取消' : saved ? revealLabel : '下载'}
      </Button>
    </div>
  );
}
