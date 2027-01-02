import type { Peer } from '@acidify/cecilia-core/model/peer';
import { maxVideoSize } from '@acidify/cecilia-core/model/segment';
import { Button, Modal, Spinner } from '@heroui/react';
import { AlertCircle, Film, HardDrive, Maximize2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { FileIcon } from '@/components/FileIcon';
import PeerAvatar from '@/components/PeerAvatar';
import { fileSize, videoDuration } from '@/lib/format';
import { type ProbedVideo, probeVideo } from '@/lib/video-probe';

export interface PendingDropVideo {
  id: number;
  file: File;
}

export interface ConfirmedVideoItem {
  file: File;
  meta: ProbedVideo;
}

type ProbeEntry =
  | { status: 'probing' }
  | { status: 'ready'; meta: ProbedVideo; previewUrl: string }
  | { status: 'error'; message: string };

interface Props {
  peer: Peer;
  peerName: string;
  videos: PendingDropVideo[] | undefined;
  disabled: boolean;
  disabledReason?: string;
  onRemove: (id: number) => void;
  onCancel: () => void;
  onConfirm: (items: ConfirmedVideoItem[]) => void;
  onSendAsFiles: (files: File[]) => void;
}

function revokePreview(entry: ProbeEntry | undefined) {
  if (entry?.status === 'ready') URL.revokeObjectURL(entry.previewUrl);
}

/** Confirmation dialog shown when video files are dropped onto or pasted into a friend or group conversation. */
export default function SendVideoDialog({
  peer,
  peerName,
  videos,
  disabled,
  disabledReason,
  onRemove,
  onCancel,
  onConfirm,
  onSendAsFiles,
}: Props) {
  // Keep the last non-empty list visible during the modal's exit transition.
  const lastVideosRef = useRef<PendingDropVideo[]>([]);
  if (videos && videos.length > 0) lastVideosRef.current = videos;
  const visibleVideos = videos ?? lastVideosRef.current;

  const [entries, setEntries] = useState<ReadonlyMap<number, ProbeEntry>>(() => new Map());
  const controllersRef = useRef(new Map<number, AbortController>());
  const previewUrlsRef = useRef(new Map<number, string>());

  useEffect(() => {
    const activeIds = new Set((videos ?? []).map((item) => item.id));

    // Abort and clean up any videos that were removed or when the dialog closed.
    for (const [id, controller] of [...controllersRef.current.entries()]) {
      if (!activeIds.has(id)) {
        controller.abort();
        controllersRef.current.delete(id);
      }
    }
    if (!videos || videos.length === 0) {
      // Let the modal exit animation finish before revoking preview object URLs.
      const timer = setTimeout(() => {
        for (const url of previewUrlsRef.current.values()) URL.revokeObjectURL(url);
        previewUrlsRef.current.clear();
        setEntries((prev) => (prev.size > 0 ? new Map() : prev));
      }, 250);
      return () => clearTimeout(timer);
    }

    setEntries((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [id, entry] of prev) {
        if (!activeIds.has(id)) {
          revokePreview(entry);
          previewUrlsRef.current.delete(id);
          next.delete(id);
          changed = true;
        }
      }
      for (const item of videos) {
        if (next.has(item.id)) continue;
        changed = true;
        if (item.file.size > maxVideoSize) {
          next.set(item.id, { status: 'error', message: '视频超过 100 MB 限制，可改以文件发送' });
        } else {
          next.set(item.id, { status: 'probing' });
        }
      }
      return changed ? next : prev;
    });

    for (const item of videos) {
      if (item.file.size > maxVideoSize) continue;
      if (controllersRef.current.has(item.id)) continue;
      if (previewUrlsRef.current.has(item.id)) continue;
      const controller = new AbortController();
      controllersRef.current.set(item.id, controller);
      void probeVideo(item.file, { signal: controller.signal })
        .then((meta) => {
          controllersRef.current.delete(item.id);
          if (controller.signal.aborted) return;
          const previewBytes = new Uint8Array(meta.thumb.byteLength);
          previewBytes.set(meta.thumb);
          const previewUrl = URL.createObjectURL(new Blob([previewBytes], { type: 'image/jpeg' }));
          previewUrlsRef.current.set(item.id, previewUrl);
          setEntries((prev) => {
            const next = new Map(prev);
            revokePreview(prev.get(item.id));
            next.set(item.id, { status: 'ready', meta, previewUrl });
            return next;
          });
        })
        .catch((error: unknown) => {
          controllersRef.current.delete(item.id);
          if (controller.signal.aborted) return;
          const message =
            error instanceof Error && error.message
              ? `${error.message}，可改以文件发送`
              : '无法解析该视频，可改以文件发送';
          setEntries((prev) => {
            const next = new Map(prev);
            next.set(item.id, { status: 'error', message });
            return next;
          });
        });
    }
  }, [videos]);

  useEffect(() => {
    const controllers = controllersRef.current;
    const previewUrls = previewUrlsRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      for (const url of previewUrls.values()) URL.revokeObjectURL(url);
      previewUrls.clear();
    };
  }, []);

  const isOpen = videos !== undefined && videos.length > 0;
  const count = visibleVideos.length;
  const totalSize = visibleVideos.reduce((sum, item) => sum + item.file.size, 0);
  const recipient = peerName || String(peer.uin);
  const singleVideo = count === 1 ? visibleVideos[0] : undefined;
  const singleEntry = singleVideo ? entries.get(singleVideo.id) : undefined;

  const readyItems: ConfirmedVideoItem[] = [];
  let probingCount = 0;
  let errorCount = 0;
  for (const item of visibleVideos) {
    const entry = entries.get(item.id);
    if (!entry || entry.status === 'probing') probingCount += 1;
    else if (entry.status === 'ready') readyItems.push({ file: item.file, meta: entry.meta });
    else errorCount += 1;
  }

  const allFailed = count > 0 && probingCount === 0 && readyItems.length === 0;
  const canSendVideos = !disabled && isOpen && probingCount === 0 && readyItems.length > 0;
  const allFiles = visibleVideos.map((item) => item.file);
  const primaryButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (isOpen && (canSendVideos || allFailed)) {
      primaryButtonRef.current?.focus();
    }
  }, [allFailed, canSendVideos, isOpen]);

  const handleConfirm = () => {
    if (!canSendVideos) return;
    onConfirm(readyItems);
  };

  const handleSendAsFiles = () => {
    if (disabled || !isOpen || allFiles.length === 0) return;
    onSendAsFiles(allFiles);
  };

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onCancel()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-[420px] max-w-[calc(100vw-2rem)]">
          <Modal.Header className="gap-1.5">
            <Modal.Heading>{count > 1 ? `发送 ${count} 个视频` : '发送视频'}</Modal.Heading>
            <div className="flex min-w-0 items-center gap-1.5 text-muted text-xs">
              <span className="shrink-0">发送给</span>
              <PeerAvatar peer={peer} name={recipient} size="xs" />
              <span className="min-w-0 truncate">{recipient}</span>
            </div>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-3">
            {singleVideo ? (
              <div className="flex flex-col gap-2.5">
                {singleEntry?.status === 'error' ? (
                  <div className="flex items-start gap-3 rounded-xl border border-separator bg-default/50 px-3.5 py-3">
                    <FileIcon name={singleVideo.file.name} size="md" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span
                        className="line-clamp-2 wrap-anywhere font-medium text-foreground text-sm leading-snug"
                        title={singleVideo.file.name}
                      >
                        {singleVideo.file.name}
                      </span>
                      <span className="text-muted text-xs leading-4 tabular-nums">
                        {fileSize(singleVideo.file.size)}
                      </span>
                      <p className="mt-0.5 flex items-start gap-1.5 text-danger text-xs leading-relaxed">
                        <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                        <span>{singleEntry.message}</span>
                      </p>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="relative flex h-48 w-full items-center justify-center overflow-hidden rounded-xl border border-separator bg-viewer">
                      {singleEntry?.status === 'ready' ? (
                        <>
                          <img
                            src={singleEntry.previewUrl}
                            alt="视频封面"
                            draggable={false}
                            className="size-full object-contain"
                          />
                          <span className="pointer-events-none absolute right-2.5 bottom-2.5 rounded-full bg-viewer/75 px-2 py-0.5 font-medium text-[11px] text-viewer-foreground/95 leading-tight tabular-nums backdrop-blur-xs">
                            {videoDuration(singleEntry.meta.duration)}
                          </span>
                        </>
                      ) : (
                        <div className="flex flex-col items-center gap-2 text-viewer-foreground/75 text-xs">
                          <Spinner size="sm" color="current" />
                          <span>正在解析视频</span>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col gap-1 px-0.5">
                      <span
                        className="truncate font-medium text-foreground text-sm leading-snug"
                        title={singleVideo.file.name}
                      >
                        {singleVideo.file.name}
                      </span>
                      <div className="flex flex-wrap items-center gap-3 text-muted text-xs leading-4 tabular-nums">
                        {singleEntry?.status === 'ready' && (
                          <span className="inline-flex items-center gap-1">
                            <Maximize2 className="size-3 shrink-0" aria-hidden="true" />
                            {singleEntry.meta.width}×{singleEntry.meta.height}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <HardDrive className="size-3 shrink-0" aria-hidden="true" />
                          {fileSize(singleVideo.file.size)}
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <>
                <ul className="max-h-64 divide-y divide-separator overflow-y-auto rounded-xl border border-separator bg-default/50">
                  {visibleVideos.map(({ id, file }) => {
                    const entry = entries.get(id);
                    return (
                      <li key={id} className="flex items-center gap-3 py-2 pr-1.5 pl-2.5">
                        <div className="relative flex h-11 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-viewer">
                          {entry?.status === 'ready' ? (
                            <>
                              <img src={entry.previewUrl} alt="" draggable={false} className="size-full object-cover" />
                              <span className="pointer-events-none absolute right-1 bottom-1 rounded bg-viewer/75 px-1 py-px font-medium text-[10px] text-viewer-foreground/95 leading-tight tabular-nums">
                                {videoDuration(entry.meta.duration)}
                              </span>
                            </>
                          ) : entry?.status === 'error' ? (
                            <AlertCircle className="size-4 text-danger" aria-hidden="true" />
                          ) : (
                            <Spinner size="sm" color="current" className="text-viewer-foreground/75" />
                          )}
                        </div>
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="truncate font-medium text-foreground text-sm leading-snug" title={file.name}>
                            {file.name}
                          </span>
                          {entry?.status === 'error' ? (
                            <span className="truncate text-danger text-xs leading-4" title={entry.message}>
                              {entry.message}
                            </span>
                          ) : (
                            <div className="flex items-center gap-2.5 text-muted text-xs leading-4 tabular-nums">
                              {entry?.status === 'ready' && (
                                <span>
                                  {entry.meta.width}×{entry.meta.height}
                                </span>
                              )}
                              <span>{fileSize(file.size)}</span>
                            </div>
                          )}
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          isIconOnly
                          aria-label={`移除 ${file.name}`}
                          onPress={() => onRemove(id)}
                          className="size-7 shrink-0 rounded-full text-muted hover:text-foreground"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
                <div className="flex items-center justify-between px-1 text-muted text-xs tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Film className="size-3.5 shrink-0" aria-hidden="true" />共 {count} 个视频
                  </span>
                  <span>{fileSize(totalSize)}</span>
                </div>
                {errorCount > 0 && readyItems.length > 0 && (
                  <p className="px-1 text-danger text-xs leading-relaxed">
                    有 {errorCount} 个视频无法解析，将以视频发送其余 {readyItems.length} 个，或改以文件发送全部。
                  </p>
                )}
              </>
            )}
            {disabled && <p className="text-danger text-xs tabular-nums">{disabledReason ?? '离线中'}</p>}
          </Modal.Body>
          <Modal.Footer className="flex items-center gap-2">
            {!allFailed && (
              <Button
                variant="ghost"
                isDisabled={disabled || !isOpen || allFiles.length === 0}
                onPress={handleSendAsFiles}
                className="mr-auto"
              >
                以文件发送
              </Button>
            )}
            <Button variant="secondary" onPress={onCancel}>
              取消
            </Button>
            {allFailed ? (
              <Button
                ref={primaryButtonRef}
                variant="primary"
                autoFocus
                isDisabled={disabled || !isOpen || allFiles.length === 0}
                onPress={handleSendAsFiles}
              >
                {count > 1 ? '全部改以文件发送' : '改以文件发送'}
              </Button>
            ) : (
              <Button
                ref={primaryButtonRef}
                variant="primary"
                autoFocus
                isPending={probingCount > 0}
                isDisabled={!canSendVideos}
                onPress={handleConfirm}
              >
                {count > 1 && errorCount > 0 ? `发送 ${readyItems.length} 个视频` : '发送'}
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
