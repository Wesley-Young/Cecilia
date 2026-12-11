import { Button, Modal, SearchField, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FolderOpen, RefreshCw, Trash2, X } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { VList } from 'virtua';

import { FileIcon } from '@/components/FileIcon';
import { fileSize, listTime } from '@/lib/format';
import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

type DownloadedFileEntry = ShellOutputs['downloads']['entries'][number];

interface RowProps {
  entry: DownloadedFileEntry;
  revealLabel: string;
  trashLabel: string;
  trashing: boolean;
  disabled: boolean;
  onReveal: (entry: DownloadedFileEntry) => void;
  onTrash: (entry: DownloadedFileEntry) => void;
}

function DownloadedFileRow({ entry, revealLabel, trashLabel, trashing, disabled, onReveal, onTrash }: RowProps) {
  return (
    <div className="group flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-default-hover">
      <button
        type="button"
        onClick={() => onReveal(entry)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        <FileIcon name={entry.fileName} size="md" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium text-sm leading-snug" title={entry.fileName}>
            {entry.fileName}
          </span>
          {entry.downloadedAt > 0 && (
            <span className="truncate text-muted text-xs leading-4 tabular-nums">{listTime(entry.downloadedAt)}</span>
          )}
        </span>
        <span className="shrink-0 text-muted text-xs tabular-nums">{fileSize(entry.size)}</span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          aria-label={`${revealLabel}：${entry.fileName}`}
          isDisabled={disabled}
          onPress={() => onReveal(entry)}
        >
          <FolderOpen className="size-3.5 text-muted" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          aria-label={`${trashLabel}：${entry.fileName}`}
          isDisabled={disabled}
          isPending={trashing}
          onPress={() => onTrash(entry)}
        >
          {trashing ? (
            <Spinner size="sm" color="current" className="size-3.5" />
          ) : (
            <Trash2 className="size-3.5 text-muted" aria-hidden="true" />
          )}
        </Button>
      </div>
    </div>
  );
}

function DownloadedFilesContent({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [trashingKey, setTrashingKey] = useState<string | null>(null);
  const info = useQuery(shell.system.info.queryOptions());
  const isMac = info.data?.platform === 'darwin';
  const revealLabel = isMac ? '在访达中显示' : '打开所在文件夹';
  const trashLabel = isMac ? '移到废纸篓' : '移到回收站';

  const entriesQuery = useQuery(
    shell.downloads.entries.queryOptions(
      { accountId },
      {
        staleTime: 0,
        refetchOnMount: 'always',
      },
    ),
  );

  const openDownloadsFolder = useMutation({
    ...shell.storage.openFolder.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const reveal = useMutation({
    ...shell.downloads.reveal.mutationOptions(),
    onError: (error) => {
      toast.danger(errorMessage(error));
      void entriesQuery.refetch();
    },
  });

  const trash = useMutation({
    ...shell.downloads.trash.mutationOptions(),
    onMutate: ({ key }) => setTrashingKey(key),
    onSuccess: (_data, { key }) => {
      queryClient.setQueryData(shell.downloads.entries.queryKey({ accountId }), (current) =>
        current ? current.filter((item) => item.key !== key) : current,
      );
      toast(isMac ? '已移到废纸篓' : '已移到回收站');
    },
    onError: (error) => toast.danger(errorMessage(error)),
    onSettled: () => setTrashingKey(null),
  });

  const entries = entriesQuery.data ?? [];
  const totalBytes = useMemo(() => entries.reduce((sum, item) => sum + item.size, 0), [entries]);
  const index = useMemo(() => new SearchIndex(entries, (item) => ({ names: [item.fileName] })), [entries]);
  const filtered = useMemo(() => index.search(query), [index, query]);

  const refreshing = entriesQuery.isFetching && !entriesQuery.isPending;

  let body: ReactNode;
  if (entriesQuery.isPending) {
    body = (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (entriesQuery.isError) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(entriesQuery.error)}</p>
        <Button size="sm" variant="secondary" onPress={() => void entriesQuery.refetch()} isPending={refreshing}>
          重试
        </Button>
      </div>
    );
  } else if (entries.length === 0) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-6 text-center">
        <p className="font-medium text-sm">暂无已下载文件</p>
        <p className="text-muted text-xs">聊天中下载的文件会保存在系统下载目录</p>
      </div>
    );
  } else if (filtered.length === 0) {
    body = (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-muted text-sm">没有匹配的文件</div>
    );
  } else {
    body = (
      <VList className="min-h-0 flex-1 divide-y divide-separator">
        {filtered.map((entry) => (
          <DownloadedFileRow
            key={entry.key}
            entry={entry}
            revealLabel={revealLabel}
            trashLabel={trashLabel}
            trashing={trashingKey === entry.key}
            disabled={trash.isPending}
            onReveal={(item) => reveal.mutate({ path: item.path })}
            onTrash={(item) => trash.mutate({ accountId, key: item.key })}
          />
        ))}
      </VList>
    );
  }

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div />
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">已下载文件</Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新"
            isDisabled={entriesQuery.isFetching}
            onPress={() => void entriesQuery.refetch()}
          >
            <RefreshCw className={`size-4 ${refreshing ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      <div className="flex shrink-0 items-center gap-2 border-separator border-b bg-surface/50 px-3.5 py-2">
        <SearchField
          variant="secondary"
          aria-label="搜索已下载文件"
          value={query}
          onChange={setQuery}
          className="min-w-0 flex-1"
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="搜索文件名" autoFocus />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        <Button
          variant="secondary"
          size="sm"
          isPending={openDownloadsFolder.isPending}
          onPress={() => openDownloadsFolder.mutate({ target: 'downloads' })}
          className="shrink-0"
        >
          <FolderOpen className="size-3.5" aria-hidden="true" />
          打开下载目录
        </Button>
      </div>
      {body}
      {entries.length > 0 && (
        <footer className="flex shrink-0 items-center justify-between border-separator border-t bg-surface/50 px-4 py-2 text-muted text-xs tabular-nums">
          <span>
            {query.trim() ? `匹配 ${filtered.length} / ${entries.length} 个文件` : `共 ${entries.length} 个文件`}
          </span>
          <span>合计 {fileSize(totalBytes)}</span>
        </footer>
      )}
    </>
  );
}

interface Props {
  accountId: string | null;
  isOpen: boolean;
  onClose: () => void;
}

/** Modal list of files downloaded by the active account, with search, reveal, and move-to-trash actions. */
export default function DownloadedFilesDialog({ accountId, isOpen, onClose }: Props) {
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,560px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && accountId !== null && <DownloadedFilesContent accountId={accountId} onClose={onClose} />}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
