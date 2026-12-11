import { Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';

import { fileSize, transferSpeed } from '@/lib/format';
import { shell } from '@/lib/rpc';
import type { UploadProgress } from '@/lib/upload';

export interface UploadProgressBannerProps {
  /** Action verb shown before the file name (e.g. `'正在发送'` or `'正在上传'`). */
  verb: string;
  fileName: string;
  /** Optional target folder name shown after the file name. */
  destination?: string | undefined;
  index: number;
  totalFiles: number;
  progress: UploadProgress;
  className?: string;
}

/**
 * Compact transfer status strip displaying active file upload progress, transferred bytes, and estimated transfer
 * speed with a bottom progress bar. Used across both the chat composer and the group files dialog.
 */
export function UploadProgressBanner({
  verb,
  fileName,
  destination,
  index,
  totalFiles,
  progress,
  className = '',
}: UploadProgressBannerProps) {
  const backend = useQuery(shell.backend.state.queryOptions());
  const isRemote = backend.data?.mode === 'remote';
  const hasProgress = progress.total > 0 && progress.uploaded > 0;
  const percent = hasProgress ? Math.min(100, Math.round((progress.uploaded / progress.total) * 100)) : undefined;
  const speed = progress.bytesPerSecond !== undefined ? transferSpeed(progress.bytesPerSecond) : '';
  const totalLabel = progress.total > 0 ? fileSize(progress.total) : '';
  const bytesLabel = hasProgress
    ? `${fileSize(progress.uploaded)} / ${totalLabel}`
    : totalLabel
      ? `0 B / ${totalLabel}`
      : '';
  const statusLabel =
    percent !== undefined
      ? `${percent}%`
      : progress.phase === 'staging'
        ? isRemote
          ? '准备传输'
          : '准备文件'
        : '准备上传';
  const batchLabel = totalFiles > 1 ? `(${index}/${totalFiles}) ` : '';

  return (
    <div
      className={`relative shrink-0 border-separator border-b bg-accent-soft/60 px-4 py-2 text-accent-soft-foreground ${className}`}
    >
      <div className="flex items-center gap-2 text-xs leading-4">
        <Spinner size="sm" color="current" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium tabular-nums" title={fileName}>
          {verb} {batchLabel}
          {fileName}
          {destination ? ` 到 ${destination}` : ''}
        </span>
        <span className="shrink-0 font-medium tabular-nums">{statusLabel}</span>
      </div>
      <div className="mt-1 flex items-center justify-between gap-3 pl-5.5 text-[11px] text-accent-soft-foreground/80 leading-4 tabular-nums">
        <span className="flex min-w-0 items-center gap-2 truncate">
          {progress.phase === 'staging' && <span className="shrink-0">{isRemote ? '传输至服务端' : '准备文件'}</span>}
          {bytesLabel && <span className="truncate">{bytesLabel}</span>}
        </span>
        <span className="shrink-0">{speed}</span>
      </div>
      <span
        role="progressbar"
        aria-label={`${verb} ${fileName}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="absolute inset-x-0 bottom-0 h-[3px] bg-separator/60"
      >
        <span
          className={`block h-full bg-accent transition-[width] duration-150 ease-out ${
            percent === undefined ? 'w-1/3 animate-pulse' : ''
          }`}
          style={percent === undefined ? undefined : { width: `${percent}%` }}
        />
      </span>
    </div>
  );
}
