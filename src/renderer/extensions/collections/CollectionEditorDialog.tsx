import {
  type CollectionCustomGroup,
  type CollectionEmbeddedMediaUpload,
  type CollectionFileInfo,
  type CollectionPicInfo,
  maxCollectionEmbeddedUploads,
  maxCollectionRpcMediaBytes,
} from '@acidify/cecilia-core/model/collection';
import { maxImageSize } from '@acidify/cecilia-core/model/segment';
import { Button, Input, Label, ListBox, Modal, Select, TextArea, TextField, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { ImagePlus, Paperclip, X } from 'lucide-react';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { FileIcon } from '@/components/FileIcon';
import { fileSize } from '@/lib/format';
import { isInlineImage } from '@/lib/image-drop';
import { core, errorMessage } from '@/lib/rpc';
import { type CollectionEditorState, collectionMediaUrl, invalidateCollectionsQueries } from './state';

interface Props {
  editor: CollectionEditorState | null;
  groups: readonly CollectionCustomGroup[];
  online: boolean;
  onClose: () => void;
  onSaved?: (cid?: string) => void;
}

interface PendingAttachment {
  id: string;
  kind: 'image' | 'file';
  file: File;
  previewUrl?: string;
}

function picIdentity(pic: CollectionPicInfo): string {
  return pic.picId || pic.uri;
}

async function readImageDimensions(file: Blob): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<{ width: number; height: number }>((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth || 1, height: img.naturalHeight || 1 });
      img.onerror = () => resolve({ width: 1, height: 1 });
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function probeVideoMetadata(
  file: File,
): Promise<{ duration: number; cover?: Uint8Array; coverWidth?: number; coverHeight?: number }> {
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const video = document.createElement('video');
      let settled = false;
      const finish = (result: { duration: number; cover?: Uint8Array; coverWidth?: number; coverHeight?: number }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeAttribute('src');
        video.load();
        resolve(result);
      };
      const timer = setTimeout(() => finish({ duration: 0 }), 4000);
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      video.onerror = () => finish({ duration: 0 });
      video.onloadeddata = () => {
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? Math.round(video.duration) : 0;
        const width = video.videoWidth;
        const height = video.videoHeight;
        if (width <= 0 || height <= 0) {
          finish({ duration });
          return;
        }
        try {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            finish({ duration });
            return;
          }
          ctx.drawImage(video, 0, 0, width, height);
          canvas.toBlob(
            (blob) => {
              if (!blob) {
                finish({ duration });
                return;
              }
              void blob
                .arrayBuffer()
                .then((buffer) =>
                  finish({
                    duration,
                    cover: new Uint8Array(buffer),
                    coverWidth: width,
                    coverHeight: height,
                  }),
                )
                .catch(() => finish({ duration }));
            },
            'image/jpeg',
            0.85,
          );
        } catch {
          finish({ duration });
        }
      };
      video.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function CollectionEditorDialog({ editor, groups, online, onClose, onSaved }: Props) {
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [groupId, setGroupId] = useState('0');
  const [keptPics, setKeptPics] = useState<CollectionPicInfo[]>([]);
  const [keptFiles, setKeptFiles] = useState<CollectionFileInfo[]>([]);
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [dragging, setDragging] = useState(false);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nextAttachmentId = useRef(0);
  const pendingRef = useRef<PendingAttachment[]>(pending);
  pendingRef.current = pending;

  const revokeAttachments = useCallback((items: readonly PendingAttachment[]) => {
    for (const item of items) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    }
  }, []);

  useEffect(() => {
    if (!editor) {
      setPending((prev) => {
        revokeAttachments(prev);
        return [];
      });
      setDragging(false);
      return;
    }
    setTitle(editor.initialTitle ?? '');
    setText(editor.initialText ?? '');
    setGroupId(String(editor.initialGroupId ?? 0));
    setKeptPics([...(editor.initialPics ?? [])]);
    setKeptFiles([...(editor.initialFiles ?? [])]);
    setPending((prev) => {
      revokeAttachments(prev);
      return [];
    });
    setDragging(false);
  }, [editor, revokeAttachments]);

  useEffect(() => {
    return () => revokeAttachments(pendingRef.current);
  }, [revokeAttachments]);

  const createTextMutation = useMutation({
    ...core.collections.createText.mutationOptions(),
    onSuccess: (result) => {
      invalidateCollectionsQueries(result.cid);
      onSaved?.(result.cid);
      onClose();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const createMediaMutation = useMutation({
    ...core.collections.createMedia.mutationOptions(),
    onSuccess: (result) => {
      invalidateCollectionsQueries(result.cid);
      onSaved?.(result.cid);
      onClose();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const updateMutation = useMutation({
    ...core.collections.updateText.mutationOptions(),
    onSuccess: () => {
      invalidateCollectionsQueries(editor?.cid);
      onSaved?.(editor?.cid);
      onClose();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const supportsMedia = editor?.mode === 'create' || editor?.itemType !== 'text';
  const submitting =
    preparing || createTextMutation.isPending || createMediaMutation.isPending || updateMutation.isPending;
  const hasAnyContent = Boolean(
    title.trim() || text.trim() || pending.length > 0 || keptPics.length > 0 || keptFiles.length > 0,
  );
  const canSubmit = online && !submitting && hasAnyContent;

  const addFiles = useCallback(
    (incoming: readonly File[], forceKind?: 'image' | 'file') => {
      if (!supportsMedia || incoming.length === 0) return;
      const current = pendingRef.current;
      let totalBytes = current.reduce((sum, item) => sum + item.file.size, 0);
      const next: PendingAttachment[] = [];
      let skippedTooLarge = 0;
      let skippedUnsupported = 0;
      let skippedLimit = 0;

      for (const file of incoming) {
        if (file.size <= 0) continue;
        if (current.length + next.length >= maxCollectionEmbeddedUploads) {
          skippedLimit += 1;
          continue;
        }
        const kind: 'image' | 'file' = forceKind ?? (isInlineImage(file) ? 'image' : 'file');
        if (kind === 'image') {
          if (!isInlineImage(file)) {
            if (file.size > maxImageSize) skippedTooLarge += 1;
            else skippedUnsupported += 1;
            continue;
          }
        }
        if (file.size > maxCollectionRpcMediaBytes || totalBytes + file.size > maxCollectionRpcMediaBytes) {
          skippedTooLarge += 1;
          continue;
        }
        totalBytes += file.size;
        next.push({
          id: `att-${++nextAttachmentId.current}`,
          kind,
          file,
          ...(kind === 'image' ? { previewUrl: URL.createObjectURL(file) } : {}),
        });
      }

      if (next.length > 0) {
        setPending((prev) => [...prev, ...next]);
      }
      if (skippedLimit > 0) {
        toast(`单条收藏最多添加 ${maxCollectionEmbeddedUploads} 个附件`);
      } else if (skippedTooLarge > 0) {
        toast('部分附件超过大小限制（单次总大小上限 50 MB）');
      } else if (skippedUnsupported > 0) {
        toast('部分文件不是受支持的图片格式');
      }
    },
    [supportsMedia],
  );

  const removePending = useCallback((id: string) => {
    setPending((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  }, []);

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>, forceKind?: 'image' | 'file') => {
    const files = event.target.files ? [...event.target.files] : [];
    event.target.value = '';
    addFiles(files, forceKind);
  };

  const onPaste = (event: ClipboardEvent) => {
    if (!supportsMedia || submitting) return;
    const files = [...event.clipboardData.files];
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files);
  };

  const onDragOver = (event: DragEvent) => {
    if (!supportsMedia || submitting) return;
    if (event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      if (!dragging) setDragging(true);
    }
  };

  const onDragLeave = (event: DragEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false);
    }
  };

  const onDrop = (event: DragEvent) => {
    setDragging(false);
    if (!supportsMedia || submitting) return;
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files);
  };

  const buildEmbeddedUploads = async (
    items: readonly PendingAttachment[],
  ): Promise<CollectionEmbeddedMediaUpload[]> => {
    return Promise.all(
      items.map(async (item): Promise<CollectionEmbeddedMediaUpload> => {
        const buffer = await item.file.arrayBuffer();
        const data = new Uint8Array(buffer);
        if (item.kind === 'image') {
          const { width, height } = await readImageDimensions(item.file);
          return {
            type: 'image',
            data,
            width,
            height,
            fileName: item.file.name || undefined,
          };
        }
        return {
          type: 'file',
          data,
          fileName: item.file.name || 'file',
        };
      }),
    );
  };

  const submit = async () => {
    if (!editor || !canSubmit) return;
    const numericGroupId = Number(groupId) || 0;
    const trimmedTitle = title.trim();
    const trimmedText = text.trim();

    setPreparing(true);
    try {
      if (editor.mode === 'edit' && editor.cid) {
        const mediaUploads = pending.length > 0 ? await buildEmbeddedUploads(pending) : undefined;
        setPreparing(false);
        updateMutation.mutate({
          cid: editor.cid,
          title: trimmedTitle,
          text: trimmedText,
          customGroupId: numericGroupId,
          ...(editor.itemType !== 'text'
            ? {
                keepPicIds: keptPics.map(picIdentity),
                keepFileIds: keptFiles.map((file) => file.fid),
                ...(mediaUploads ? { mediaUploads } : {}),
              }
            : {}),
        });
        return;
      }

      // Single standalone media attachment without title/text uses native `createMediaItem`.
      if (!trimmedTitle && !trimmedText && pending.length === 1) {
        const sole = pending[0];
        if (sole) {
          const data = new Uint8Array(await sole.file.arrayBuffer());
          const groupParam = numericGroupId > 0 ? numericGroupId : undefined;
          if (sole.kind === 'image') {
            const { width, height } = await readImageDimensions(sole.file);
            setPreparing(false);
            createMediaMutation.mutate({
              media: {
                type: 'image',
                data,
                width,
                height,
                fileName: sole.file.name || undefined,
              },
              customGroupId: groupParam,
            });
            return;
          }
          if (sole.file.type.startsWith('video/')) {
            const meta = await probeVideoMetadata(sole.file);
            setPreparing(false);
            createMediaMutation.mutate({
              media: {
                type: 'video',
                data,
                fileName: sole.file.name || 'video.mp4',
                duration: meta.duration,
                ...(meta.cover
                  ? {
                      cover: meta.cover,
                      coverWidth: meta.coverWidth,
                      coverHeight: meta.coverHeight,
                    }
                  : {}),
                format: 1,
                title: sole.file.name || '视频收藏',
              },
              customGroupId: groupParam,
            });
            return;
          }
          setPreparing(false);
          createMediaMutation.mutate({
            media: {
              type: 'file',
              data,
              fileName: sole.file.name || 'file',
            },
            customGroupId: groupParam,
          });
          return;
        }
      }

      const mediaUploads = pending.length > 0 ? await buildEmbeddedUploads(pending) : undefined;
      setPreparing(false);
      createTextMutation.mutate({
        title: trimmedTitle || undefined,
        text: trimmedText,
        customGroupId: numericGroupId > 0 ? numericGroupId : undefined,
        ...(mediaUploads ? { mediaUploads } : {}),
      });
    } catch (error) {
      setPreparing(false);
      toast.danger(errorMessage(error));
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
  };

  const heading = editor?.mode === 'edit' ? '编辑收藏' : '新建收藏';
  const pendingImages = pending.filter((item) => item.kind === 'image');
  const pendingFiles = pending.filter((item) => item.kind === 'file');

  return (
    <Modal.Backdrop
      isOpen={editor !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      isDismissable={!submitting}
      className="app-no-drag"
    >
      <Modal.Container placement="center">
        <Modal.Dialog aria-label={heading} className="w-[36rem] max-w-[calc(100vw-2rem)]">
          <Modal.Header>
            <Modal.Heading>{heading}</Modal.Heading>
          </Modal.Header>
          <Modal.Body
            className={`flex max-h-[70vh] flex-col gap-3.5 overflow-y-auto rounded-xl transition-[background-color,box-shadow] ${
              dragging ? 'bg-accent-soft/40 ring-2 ring-accent/50' : ''
            }`}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <TextField value={title} onChange={setTitle} isDisabled={submitting}>
              <Label className="font-medium text-xs text-muted">标题（可选）</Label>
              <Input autoFocus placeholder="输入标题" maxLength={200} />
            </TextField>

            <TextField value={text} onChange={setText} isDisabled={submitting}>
              <Label className="font-medium text-xs text-muted">内容</Label>
              <TextArea
                placeholder={
                  supportsMedia
                    ? '写点什么，或粘贴 / 拖入图片与文件…（Cmd/Ctrl + Enter 保存）'
                    : '写点什么…（Cmd/Ctrl + Enter 保存）'
                }
                rows={6}
                className="resize-y"
              />
            </TextField>

            {supportsMedia && (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={submitting}
                    onPress={() => imageInputRef.current?.click()}
                  >
                    <ImagePlus className="size-3.5" aria-hidden="true" />
                    添加图片
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={submitting}
                    onPress={() => fileInputRef.current?.click()}
                  >
                    <Paperclip className="size-3.5" aria-hidden="true" />
                    添加文件
                  </Button>
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp,image/bmp,image/tiff"
                    multiple
                    hidden
                    onChange={(event) => onFileInputChange(event, 'image')}
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    hidden
                    onChange={(event) => onFileInputChange(event)}
                  />
                </div>

                {(keptPics.length > 0 || pendingImages.length > 0) && (
                  <div className="flex flex-wrap gap-2">
                    {keptPics.map((pic) => {
                      const key = picIdentity(pic);
                      return (
                        <div
                          key={key}
                          className="group relative size-16 overflow-hidden rounded-xl border border-separator bg-default/40"
                        >
                          <img
                            src={collectionMediaUrl(pic.uri)}
                            alt={pic.name || '已有图片'}
                            className="size-full object-cover"
                          />
                          <button
                            type="button"
                            disabled={submitting}
                            aria-label="移除图片"
                            onClick={() => setKeptPics((prev) => prev.filter((item) => picIdentity(item) !== key))}
                            className="absolute top-1 right-1 flex size-5 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white opacity-85 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus"
                          >
                            <X className="size-3" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                    {pendingImages.map((item) => (
                      <div
                        key={item.id}
                        className="group relative size-16 overflow-hidden rounded-xl border border-separator bg-default/40"
                      >
                        <img
                          src={item.previewUrl}
                          alt={item.file.name || '待上传图片'}
                          className="size-full object-cover"
                        />
                        <button
                          type="button"
                          disabled={submitting}
                          aria-label="移除图片"
                          onClick={() => removePending(item.id)}
                          className="absolute top-1 right-1 flex size-5 cursor-pointer items-center justify-center rounded-full bg-black/65 text-white opacity-85 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          <X className="size-3" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {(keptFiles.length > 0 || pendingFiles.length > 0) && (
                  <div className="flex flex-col gap-1.5">
                    {keptFiles.map((file) => (
                      <div
                        key={file.fid}
                        className="flex items-center gap-2.5 rounded-xl border border-separator bg-default/40 px-3 py-2"
                      >
                        <FileIcon name={file.name || 'file'} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-xs">{file.name || '未命名文件'}</p>
                          {file.size > 0 && (
                            <p className="text-muted text-[11px] tabular-nums">{fileSize(file.size)}</p>
                          )}
                        </div>
                        <Button
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          aria-label="移除文件"
                          isDisabled={submitting}
                          onPress={() => setKeptFiles((prev) => prev.filter((item) => item.fid !== file.fid))}
                          className="size-7 text-muted hover:text-foreground"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                    {pendingFiles.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center gap-2.5 rounded-xl border border-separator bg-default/40 px-3 py-2"
                      >
                        <FileIcon name={item.file.name || 'file'} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-xs">{item.file.name || '未命名文件'}</p>
                          <p className="text-muted text-[11px] tabular-nums">{fileSize(item.file.size)}</p>
                        </div>
                        <Button
                          isIconOnly
                          size="sm"
                          variant="ghost"
                          aria-label="移除文件"
                          isDisabled={submitting}
                          onPress={() => removePending(item.id)}
                          className="size-7 text-muted hover:text-foreground"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {groups.length > 0 && (
              <Select
                aria-label="自定义分组"
                value={groupId}
                onChange={(key) => {
                  if (key !== null) setGroupId(String(key));
                }}
                isDisabled={submitting}
              >
                <Label className="font-medium text-xs text-muted">分组</Label>
                <Select.Trigger>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    <ListBox.Item id="0" textValue="未分组">
                      未分组
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                    {groups.map((group) => (
                      <ListBox.Item key={group.groupId} id={String(group.groupId)} textValue={group.name}>
                        {group.name}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" isDisabled={submitting} onPress={onClose}>
              取消
            </Button>
            <Button variant="primary" isDisabled={!canSubmit} isPending={submitting} onPress={() => void submit()}>
              {editor?.mode === 'edit' ? '保存' : '创建'}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
