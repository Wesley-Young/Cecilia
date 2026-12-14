import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Button, Modal } from '@heroui/react';
import { X } from 'lucide-react';
import { useRef } from 'react';

import { FileIcon } from '@/components/FileIcon';
import PeerAvatar from '@/components/PeerAvatar';
import { fileSize } from '@/lib/format';

export interface PendingDropFile {
  id: number;
  file: File;
}

interface Props {
  peer: Peer;
  peerName: string;
  files: PendingDropFile[] | undefined;
  disabled: boolean;
  disabledReason?: string;
  onRemove: (id: number) => void;
  onCancel: () => void;
  onConfirm: (files: File[]) => void;
}

/** Confirmation dialog shown when files that are not inline images are dropped onto or pasted into the composer. */
export default function SendFilesDialog({
  peer,
  peerName,
  files,
  disabled,
  disabledReason,
  onRemove,
  onCancel,
  onConfirm,
}: Props) {
  // Keep the last non-empty list visible during the modal's exit transition.
  const lastFilesRef = useRef<PendingDropFile[]>([]);
  if (files && files.length > 0) lastFilesRef.current = files;
  const visibleFiles = files ?? lastFilesRef.current;
  const count = visibleFiles.length;
  const totalSize = visibleFiles.reduce((sum, item) => sum + item.file.size, 0);
  const recipient = peerName || String(peer.uin);
  const singleFile = count === 1 ? visibleFiles[0]?.file : undefined;

  return (
    <Modal.Backdrop
      isOpen={files !== undefined && files.length > 0}
      onOpenChange={(open) => !open && onCancel()}
      isDismissable
      className="app-no-drag"
    >
      <Modal.Container>
        <Modal.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
          <Modal.Header className="gap-1.5">
            <Modal.Heading>{count > 1 ? `发送 ${count} 个文件` : '发送文件'}</Modal.Heading>
            <div className="flex min-w-0 items-center gap-1.5 text-muted text-xs">
              <span className="shrink-0">发送给</span>
              <PeerAvatar peer={peer} name={recipient} size="xs" />
              <span className="min-w-0 truncate">{recipient}</span>
            </div>
          </Modal.Header>
          <Modal.Body className="flex flex-col gap-3">
            {singleFile ? (
              <div className="flex items-center gap-3 rounded-xl border border-separator bg-default/50 px-3 py-2.5">
                <FileIcon name={singleFile.name} size="md" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span
                    className="line-clamp-2 wrap-anywhere font-medium text-foreground text-sm leading-snug"
                    title={singleFile.name}
                  >
                    {singleFile.name}
                  </span>
                  <span className="text-muted text-xs leading-4 tabular-nums">{fileSize(singleFile.size)}</span>
                </div>
              </div>
            ) : (
              <>
                <ul className="max-h-60 divide-y divide-separator overflow-y-auto rounded-xl border border-separator bg-default/50">
                  {visibleFiles.map(({ id, file }) => (
                    <li key={id} className="flex items-center gap-3 py-2 pr-1.5 pl-3">
                      <FileIcon name={file.name} size="md" />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate font-medium text-foreground text-sm leading-snug" title={file.name}>
                          {file.name}
                        </span>
                        <span className="text-muted text-xs leading-4 tabular-nums">{fileSize(file.size)}</span>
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
                  ))}
                </ul>
                <div className="flex items-center justify-between px-1 text-muted text-xs tabular-nums">
                  <span>共 {count} 个文件</span>
                  <span>{fileSize(totalSize)}</span>
                </div>
              </>
            )}
            {disabled && <p className="text-danger text-xs tabular-nums">{disabledReason ?? '离线中'}</p>}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" onPress={onCancel}>
              取消
            </Button>
            <Button
              variant="primary"
              autoFocus
              isDisabled={disabled || !files || files.length === 0}
              onPress={() => {
                if (files && files.length > 0 && !disabled) onConfirm(files.map((item) => item.file));
              }}
            >
              发送
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
