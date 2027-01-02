import {
  canManageGroupAnnouncements,
  type GroupAnnouncement,
  isRobotUin,
  maxGroupAnnouncementLength,
} from '@acidify/cecilia-core/model/contact';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { type ImageFormat, maxImageSize, sniffImageFormat } from '@acidify/cecilia-core/model/segment';
import {
  AlertDialog,
  Button,
  Chip,
  Dropdown,
  Label,
  Modal,
  Separator,
  Spinner,
  Switch,
  TextArea,
  TextField,
  toast,
} from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ChevronLeft,
  Copy,
  ExternalLink,
  ImageOff,
  ImagePlus,
  Link2,
  Megaphone,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { type ChatActions, ChatActionsContext, useChatActions } from '@/components/ChatActions';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { type GalleryItem, ImageViewerProvider, useImageViewer } from '@/components/ImageViewer';
import { LinkedText } from '@/components/LinkedText';
import { RobotIcon } from '@/components/MemberBadge';
import PeerAvatar from '@/components/PeerAvatar';
import PersonButton from '@/components/PersonButton';
import { useLinkResolution } from '@/lib/extensions/registry';
import { messageTime } from '@/lib/format';
import { imageFormatOf } from '@/lib/image-drop';
import { getReducedMotion } from '@/lib/media';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, errorMessage, queryClient } from '@/lib/rpc';

/** Announcement lists stay fresh briefly so reopening does not flash a spinner. */
const listStaleTime = 30_000;
const acceptedImageTypes = 'image/png,image/jpeg,image/gif,image/webp,image/bmp,image/tiff';

type ImageDraft =
  | { kind: 'none' }
  | { kind: 'keep'; url: string }
  | { kind: 'upload'; data: Uint8Array; format: ImageFormat; previewUrl: string; name: string };

type EditorSession = { key: number; mode: 'create' } | { key: number; mode: 'edit'; announcement: GroupAnnouncement };

export function AnnouncementImage({ id, url }: { id: string; url: string }) {
  const openViewer = useImageViewer();
  const imageRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<string>();
  const [broken, setBroken] = useState<string>();
  const failed = broken === url;
  const ready = loaded === url && !failed;

  useLayoutEffect(() => {
    const element = imageRef.current;
    if (element?.complete && element.naturalWidth > 0) setLoaded(url);
  }, [url]);

  if (failed) {
    return (
      <div className="mt-3 flex h-24 w-48 items-center justify-center gap-1.5 rounded-xl bg-default text-muted text-xs">
        <ImageOff className="size-4 shrink-0 opacity-70" aria-hidden="true" />
        图片加载失败
      </div>
    );
  }

  return (
    <button
      type="button"
      aria-label="查看公告图片"
      onClick={() => openViewer?.({ id, segment: { type: 'url', url, summary: '公告图片' } })}
      className={`mt-3 block max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-separator/60 bg-default outline-none transition hover:opacity-95 focus-visible:ring-2 focus-visible:ring-focus ${
        ready ? '' : 'min-h-32 min-w-44'
      }`}
    >
      <img
        ref={imageRef}
        src={url}
        alt="公告图片"
        draggable={false}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(url)}
        onError={() => setBroken(url)}
        className={`block max-h-56 max-w-full object-contain transition-opacity duration-200 ease-out ${ready ? 'opacity-100' : 'opacity-0'}`}
      />
    </button>
  );
}

function selectedTextIn(container: HTMLElement) {
  const selection = window.getSelection();
  if (
    !selection ||
    selection.isCollapsed ||
    selection.rangeCount === 0 ||
    !selection.anchorNode ||
    !selection.focusNode
  ) {
    return '';
  }
  if (!container.contains(selection.anchorNode) || !container.contains(selection.focusNode)) return '';
  return selection.toString();
}

function AnnouncementCard({
  peer,
  announcement,
  imageId,
  sender,
  highlighted = false,
  canManage = false,
  onEdit,
  onDelete,
}: {
  peer: Peer;
  announcement: GroupAnnouncement;
  imageId: string;
  sender: string;
  highlighted?: boolean;
  canManage?: boolean;
  onEdit?: (announcement: GroupAnnouncement) => void;
  onDelete?: (announcement: GroupAnnouncement) => void;
}) {
  const openLink = useExternalLink();
  const articleRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLParagraphElement>(null);
  const [menu, setMenu] = useState<{ at: MenuPosition; text: string; linkHref?: string }>();
  const linkAction = useLinkResolution(menu?.linkHref);
  const manageable = canManage && Boolean(announcement.id);

  useEffect(() => {
    if (!highlighted) return;
    articleRef.current?.scrollIntoView({ block: 'center', behavior: getReducedMotion() ? 'instant' : 'smooth' });
  }, [highlighted]);

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    const selected = contentRef.current ? selectedTextIn(contentRef.current) : '';
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const linkHref = link?.getAttribute('href') ?? undefined;
    const text = selected || announcement.content;
    if (!text && !linkHref && !manageable) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({
      at: { x: event.clientX, y: event.clientY },
      text,
      ...(linkHref ? { linkHref } : {}),
    });
  };

  const hasCopyOrLink = Boolean(menu?.linkHref || menu?.text);

  return (
    <article
      ref={articleRef}
      onContextMenu={onContextMenu}
      className={`rounded-2xl border bg-surface px-4 py-3.5 transition-shadow ${
        highlighted ? 'border-focus/60 ring-2 ring-focus/30' : 'border-separator'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {announcement.senderUin > 0 && (
          <PersonButton
            chat={peer}
            uin={announcement.senderUin}
            name={sender}
            placement="right top"
            className="flex shrink-0 rounded-full"
          >
            <PeerAvatar peer={{ scene: 'friend', uin: announcement.senderUin }} name={sender} size="sm" />
          </PersonButton>
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-1.5">
            {sender &&
              (announcement.senderUin > 0 ? (
                <PersonButton
                  chat={peer}
                  uin={announcement.senderUin}
                  name={sender}
                  title={sender}
                  placement="bottom"
                  className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-sm font-medium text-foreground text-sm leading-5 transition-colors hover:text-accent"
                >
                  {isRobotUin(announcement.senderUin) && <RobotIcon />}
                  <span className="truncate">{sender}</span>
                </PersonButton>
              ) : (
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate font-medium text-sm leading-5" title={sender}>
                    {sender}
                  </span>
                </span>
              ))}
            {announcement.isPinned && (
              <Chip size="sm" variant="soft" color="accent" className="shrink-0 gap-0.5 px-1.5 text-[11px]">
                <Pin className="size-3" aria-hidden="true" />
                置顶
              </Chip>
            )}
          </div>
          {announcement.time > 0 && (
            <time
              dateTime={new Date(announcement.time * 1000).toISOString()}
              className="text-muted text-xs leading-4 tabular-nums"
            >
              {messageTime(announcement.time)}
            </time>
          )}
        </div>
        {manageable && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="编辑公告"
              className="text-muted hover:text-foreground"
              onPress={() => onEdit?.(announcement)}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="删除公告"
              className="text-muted hover:text-danger"
              onPress={() => onDelete?.(announcement)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      {announcement.content && (
        <p ref={contentRef} className="selectable mt-2.5 whitespace-pre-wrap wrap-anywhere text-sm leading-relaxed">
          <LinkedText text={announcement.content} />
        </p>
      )}
      {announcement.imageUrl && <AnnouncementImage id={imageId} url={announcement.imageUrl} />}
      <ContextMenu at={menu?.at} onClose={() => setMenu(undefined)}>
        <Dropdown.Menu
          aria-label="公告操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            const text = menu?.text ?? '';
            const linkHref = menu?.linkHref;
            setMenu(undefined);
            if (key === 'open-link' && linkHref) openLink?.(linkHref);
            if (key === 'copy-link' && linkHref) {
              navigator.clipboard.writeText(linkHref).catch(() => toast.danger('复制失败'));
            }
            if (key === 'copy' && text) {
              navigator.clipboard.writeText(text).catch(() => toast.danger('复制失败'));
            }
            if (key === 'edit' && manageable) onEdit?.(announcement);
            if (key === 'delete' && manageable) onDelete?.(announcement);
          }}
        >
          {menu?.linkHref &&
            (linkAction?.kind === 'handle' ? (
              <ContextMenuItem
                id="open-link"
                icon={linkAction.icon ?? <ExternalLink className="size-3.5" />}
                label={linkAction.label}
              />
            ) : (
              linkAction?.kind !== 'block' && (
                <ContextMenuItem id="open-link" icon={<ExternalLink className="size-3.5" />} label="打开链接" />
              )
            ))}
          {menu?.linkHref && <ContextMenuItem id="copy-link" icon={<Link2 className="size-3.5" />} label="复制链接" />}
          {menu?.linkHref && menu.text && <Separator />}
          {menu?.text && <ContextMenuItem id="copy" icon={<Copy className="size-3.5" />} label="复制" />}
          {manageable && hasCopyOrLink && <Separator />}
          {manageable && <ContextMenuItem id="edit" icon={<Pencil className="size-3.5" />} label="编辑" />}
          {manageable && (
            <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除" />
          )}
        </Dropdown.Menu>
      </ContextMenu>
    </article>
  );
}

function OptionSwitchRow({
  title,
  isSelected,
  isDisabled,
  onChange,
}: {
  title: string;
  isSelected: boolean;
  isDisabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="px-4 py-2.5">
      <Switch isSelected={isSelected} isDisabled={isDisabled} onChange={onChange} className="w-full">
        <Switch.Content className="flex w-full items-center justify-between gap-4">
          <span className="font-medium text-sm">{title}</span>
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
        </Switch.Content>
      </Switch>
    </div>
  );
}

function AnnouncementEditor({
  group,
  initial,
  onBack,
  onClose,
  onPublished,
  onBusyChange,
}: {
  group: number;
  initial: EditorSession;
  onBack: () => void;
  onClose: () => void;
  onPublished: (id: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const initialAnnouncement = initial.mode === 'edit' ? initial.announcement : undefined;
  const [editingId, setEditingId] = useState<string | null>(initialAnnouncement?.id ?? null);
  const [content, setContent] = useState(initialAnnouncement?.content ?? '');
  const [image, setImage] = useState<ImageDraft>(() =>
    initialAnnouncement?.imageUrl ? { kind: 'keep', url: initialAnnouncement.imageUrl } : { kind: 'none' },
  );
  const [isPinned, setIsPinned] = useState(initialAnnouncement?.isPinned ?? false);
  const [showTipWindow, setShowTipWindow] = useState(initialAnnouncement?.showTipWindow ?? true);
  const [confirmRequired, setConfirmRequired] = useState(initialAnnouncement?.confirmRequired ?? true);
  const [showEditCard, setShowEditCard] = useState(initialAnnouncement?.showEditCard ?? false);
  const [formError, setFormError] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [readingImage, setReadingImage] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const previewUrlRef = useRef<string>(undefined);

  const createMutation = useMutation(core.contacts.createAnnouncement.mutationOptions());
  const editMutation = useMutation(core.contacts.editAnnouncement.mutationOptions());

  const submitting = readingImage || createMutation.isPending || editMutation.isPending;

  useEffect(() => {
    onBusyChange(submitting);
    return () => onBusyChange(false);
  }, [submitting, onBusyChange]);

  useEffect(() => {
    const currentUrl = image.kind === 'upload' ? image.previewUrl : undefined;
    const previousUrl = previewUrlRef.current;
    if (previousUrl && previousUrl !== currentUrl) URL.revokeObjectURL(previousUrl);
    previewUrlRef.current = currentUrl;
  }, [image]);

  useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    [],
  );

  const pickImageFile = async (file: File) => {
    setFormError(undefined);
    if (file.size === 0) {
      setFormError('无效的图片');
      return;
    }
    if (file.size > maxImageSize) {
      setFormError('公告图片不能超过 30 MB');
      return;
    }
    setReadingImage(true);
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      const format = sniffImageFormat(data) ?? imageFormatOf(file.type);
      if (!format) {
        setFormError('仅支持 PNG、JPEG、GIF、WebP、BMP 或 TIFF 图片');
        return;
      }
      setImage({
        kind: 'upload',
        data,
        format,
        previewUrl: URL.createObjectURL(file),
        name: file.name || '公告图片',
      });
    } catch {
      setFormError('读取图片失败');
    } finally {
      setReadingImage(false);
    }
  };

  const onFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void pickImageFile(file);
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    if (submitting) return;
    const items = [...event.clipboardData.items];
    const imageFile = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
    if (!imageFile) return;
    event.preventDefault();
    void pickImageFile(imageFile);
  };

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (submitting || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  };

  const onDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (submitting) return;
    const file = [...event.dataTransfer.files].find((candidate) => candidate.type.startsWith('image/'));
    if (file) void pickImageFile(file);
  };

  const trimmed = content.trim();
  const canSubmit = !submitting && trimmed.length > 0 && trimmed.length <= maxGroupAnnouncementLength;

  const submit = () => {
    if (!canSubmit) return;
    setFormError(undefined);
    const finishSuccess = (id: string) => {
      void queryClient.invalidateQueries({ queryKey: core.contacts.announcements.queryKey({ group }) });
      onPublished(id);
    };

    if (editingId !== null) {
      editMutation.mutate(
        {
          group,
          announcementId: editingId,
          content: trimmed,
          image:
            image.kind === 'upload'
              ? { kind: 'upload', data: image.data, format: image.format }
              : image.kind === 'keep'
                ? { kind: 'keep' }
                : { kind: 'none' },
          isPinned,
          confirmRequired,
          showTipWindow,
          showEditCard,
        },
        {
          onSuccess: (result) => {
            if (result.status === 'published') {
              finishSuccess(result.id);
              return;
            }
            // Original was deleted before publishing failed; switch to create mode so retrying publishes directly.
            void queryClient.invalidateQueries({ queryKey: core.contacts.announcements.queryKey({ group }) });
            setEditingId(null);
            if (image.kind === 'keep') {
              setImage({ kind: 'none' });
              setFormError(`${result.error}（如需附带图片请重新添加）`);
            } else {
              setFormError(result.error);
            }
          },
          onError: (error) => setFormError(errorMessage(error)),
        },
      );
      return;
    }

    createMutation.mutate(
      {
        group,
        content: trimmed,
        ...(image.kind === 'upload' ? { image: { data: image.data, format: image.format } } : {}),
        isPinned,
        confirmRequired,
        showTipWindow,
        showEditCard,
      },
      {
        onSuccess: (result) => finishSuccess(result.id),
        onError: (error) => setFormError(errorMessage(error)),
      },
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  };

  const isEditing = editingId !== null;
  const heading = isEditing ? '编辑群公告' : '发布群公告';
  const previewSrc = image.kind === 'keep' ? image.url : image.kind === 'upload' ? image.previewUrl : undefined;

  return (
    <>
      <header className="grid h-12 shrink-0 grid-cols-[4.5rem_1fr_4.5rem] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="返回公告列表"
            isDisabled={submitting}
            onPress={onBack}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
        </div>
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">{heading}</Modal.Heading>
        <div className="flex items-center justify-end">
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" isDisabled={submitting} onPress={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div
        className={`flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-4 transition-[background-color,box-shadow] ${
          dragging ? 'bg-accent-soft/40 ring-2 ring-accent/50 ring-inset' : ''
        }`}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <TextField
          variant="secondary"
          value={content}
          onChange={(next) => {
            setContent(next);
            if (formError) setFormError(undefined);
          }}
          isDisabled={submitting}
        >
          <div className="flex items-center justify-between gap-2">
            <Label className="font-medium text-muted text-xs">公告内容</Label>
            {content.length > maxGroupAnnouncementLength * 0.8 && (
              <span
                className={`text-xs tabular-nums ${
                  trimmed.length > maxGroupAnnouncementLength ? 'text-danger' : 'text-muted'
                }`}
              >
                {trimmed.length} / {maxGroupAnnouncementLength}
              </span>
            )}
          </div>
          <TextArea
            autoFocus
            placeholder="输入公告内容，可粘贴或拖入配图…"
            rows={6}
            maxLength={maxGroupAnnouncementLength}
            className="resize-y"
          />
        </TextField>

        {isEditing && <p className="text-muted text-xs">保存时将删除原公告并重新发布。</p>}

        <div className="flex flex-col gap-2">
          <input ref={imageInputRef} type="file" accept={acceptedImageTypes} hidden onChange={onFileInputChange} />
          {previewSrc ? (
            <div className="flex items-center gap-3 rounded-2xl border border-separator bg-surface p-2.5">
              <img
                src={previewSrc}
                alt={image.kind === 'upload' ? image.name : '公告图片'}
                draggable={false}
                referrerPolicy="no-referrer"
                className="size-16 shrink-0 rounded-xl border border-separator/60 bg-default object-cover"
              />
              <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  isDisabled={submitting}
                  onPress={() => imageInputRef.current?.click()}
                >
                  <ImagePlus className="size-3.5" aria-hidden="true" />
                  更换图片
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  isDisabled={submitting}
                  onPress={() => {
                    setImage({ kind: 'none' });
                    setFormError(undefined);
                  }}
                >
                  移除
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button
                variant="secondary"
                size="sm"
                isDisabled={submitting}
                onPress={() => imageInputRef.current?.click()}
              >
                <ImagePlus className="size-3.5" aria-hidden="true" />
                添加图片
              </Button>
            </div>
          )}
        </div>

        <div className="divide-y divide-separator rounded-2xl border border-separator bg-surface">
          <OptionSwitchRow title="置顶公告" isSelected={isPinned} isDisabled={submitting} onChange={setIsPinned} />
          <OptionSwitchRow
            title="弹窗提醒"
            isSelected={showTipWindow}
            isDisabled={submitting}
            onChange={setShowTipWindow}
          />
          <OptionSwitchRow
            title="需要群成员确认"
            isSelected={confirmRequired}
            isDisabled={submitting}
            onChange={setConfirmRequired}
          />
          <OptionSwitchRow
            title="提醒新成员修改群名片"
            isSelected={showEditCard}
            isDisabled={submitting}
            onChange={setShowEditCard}
          />
        </div>

        {formError && <p className="text-danger text-xs">{formError}</p>}
      </div>

      <footer className="flex shrink-0 items-center justify-end gap-2 border-separator border-t bg-surface px-4 py-3">
        <Button variant="secondary" size="sm" isDisabled={submitting} onPress={onBack}>
          取消
        </Button>
        <Button variant="primary" size="sm" isDisabled={!canSubmit} isPending={submitting} onPress={submit}>
          {isEditing ? '保存并发布' : '发布'}
        </Button>
      </footer>
    </>
  );
}

function DeleteAnnouncementDialog({
  group,
  announcement,
  onClose,
}: {
  group: number;
  announcement: GroupAnnouncement | null;
  onClose: () => void;
}) {
  const lastRef = useRef<GroupAnnouncement>(undefined);
  if (announcement) lastRef.current = announcement;
  const active = announcement ?? lastRef.current;

  const remove = useMutation({
    ...core.contacts.deleteAnnouncement.mutationOptions(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: core.contacts.announcements.queryKey({ group }) });
      onClose();
    },
  });
  const resetRemove = remove.reset;

  useEffect(() => {
    if (announcement) resetRemove();
  }, [announcement, resetRemove]);

  const close = () => {
    if (remove.isPending) return;
    resetRemove();
    onClose();
  };

  const preview = active?.content.trim();

  return (
    <AlertDialog.Backdrop
      isOpen={announcement !== null}
      onOpenChange={(open) => !open && close()}
      isDismissable={!remove.isPending}
      isKeyboardDismissDisabled={remove.isPending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-84 max-w-[calc(100vw-2rem)]">
          <AlertDialog.Header>
            <AlertDialog.Heading>删除群公告？</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p>删除后群成员将无法继续查看这条公告。</p>
            {preview && (
              <p className="mt-2 line-clamp-3 whitespace-pre-wrap wrap-anywhere rounded-xl bg-default/60 px-3 py-2 text-muted text-xs">
                {preview}
              </p>
            )}
            {remove.error && <p className="mt-2 text-danger text-xs">{errorMessage(remove.error)}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus isDisabled={remove.isPending} onPress={close}>
              取消
            </Button>
            <Button
              variant="danger"
              isPending={remove.isPending}
              onPress={() => announcement && remove.mutate({ group, announcementId: announcement.id })}
            >
              删除
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function GroupAnnouncementsContent({
  group,
  highlightId,
  onClose,
  onBusyChange,
}: {
  group: number;
  highlightId?: string;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const peer = useMemo<Peer>(() => ({ scene: 'group', uin: group }), [group]);
  const parentActions = useChatActions();
  const dialogActions = useMemo<ChatActions | undefined>(
    () =>
      parentActions && {
        mention: (targetUin, name) => {
          onClose();
          parentActions.mention(targetUin, name);
        },
        openChat: (targetUin) => {
          onClose();
          parentActions.openChat(targetUin);
        },
        nudge: parentActions.nudge,
      },
    [parentActions, onClose],
  );
  const login = useQuery(core.login.state.queryOptions());
  const announcements = useQuery(core.contacts.announcements.queryOptions({ group }, { staleTime: listStaleTime }));
  const members = useQuery(core.contacts.members.queryOptions({ group }));
  const friendRemarks = useGroupFriendRemarks();

  const [editor, setEditor] = useState<EditorSession | null>(null);
  const [deleting, setDeleting] = useState<GroupAnnouncement | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState(highlightId);
  const nextEditorKey = useRef(1);

  useEffect(() => {
    setActiveHighlightId(highlightId);
  }, [highlightId]);

  const selfUin = login.data?.kind === 'online' ? login.data.self.uin : undefined;
  const selfMember = useMemo(
    () => (selfUin !== undefined ? members.data?.find((member) => member.uin === selfUin) : undefined),
    [members.data, selfUin],
  );
  const canManage = login.data?.kind === 'online' && canManageGroupAnnouncements(selfMember);

  const memberNames = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.uin, displayMemberName(member, friendRemarks)])),
    [members.data, friendRemarks],
  );
  const nameOf = (uin: number) => (uin > 0 ? (memberNames.get(uin) ?? String(uin)) : '');

  const items = announcements.data ?? [];
  const pictures = useMemo<GalleryItem[]>(
    () =>
      items.flatMap((item, index) =>
        item.imageUrl
          ? [
              {
                id: item.id || `announcement:${index}`,
                segment: { type: 'url', url: item.imageUrl, summary: '公告图片' },
              },
            ]
          : [],
      ),
    [items],
  );

  const openCreate = () => {
    setEditor({ key: nextEditorKey.current++, mode: 'create' });
  };

  const openEdit = (announcement: GroupAnnouncement) => {
    setEditor({ key: nextEditorKey.current++, mode: 'edit', announcement });
  };

  if (editor) {
    return (
      <AnnouncementEditor
        key={editor.key}
        group={group}
        initial={editor}
        onBack={() => setEditor(null)}
        onClose={onClose}
        onPublished={(id) => {
          setActiveHighlightId(id);
          setEditor(null);
        }}
        onBusyChange={onBusyChange}
      />
    );
  }

  let body: ReactNode;
  if (announcements.isPending) {
    body = (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  } else if (announcements.isError) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-danger text-sm">{errorMessage(announcements.error)}</p>
        <Button
          variant="secondary"
          size="sm"
          onPress={() => void announcements.refetch()}
          isPending={announcements.isFetching}
        >
          重试
        </Button>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted">
        <Megaphone className="size-8 opacity-40" />
        <p className="text-sm">暂无群公告</p>
      </div>
    );
  } else {
    body = (
      <ImageViewerProvider items={pictures}>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="flex flex-col gap-3">
            {items.map((item, index) => {
              const key = item.id || `announcement:${index}`;
              return (
                <AnnouncementCard
                  key={key}
                  peer={peer}
                  announcement={item}
                  imageId={key}
                  sender={nameOf(item.senderUin)}
                  highlighted={Boolean(activeHighlightId && item.id === activeHighlightId)}
                  canManage={canManage}
                  onEdit={openEdit}
                  onDelete={setDeleting}
                />
              );
            })}
          </div>
        </div>
      </ImageViewerProvider>
    );
  }

  return (
    <ChatActionsContext value={dialogActions}>
      <header className="grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-separator border-b bg-surface px-3.5">
        <div className="flex items-center">
          {canManage && (
            <Button variant="primary" size="sm" onPress={openCreate}>
              <Plus className="size-3.5" aria-hidden="true" />
              发布公告
            </Button>
          )}
        </div>
        <Modal.Heading className="truncate text-center font-medium text-foreground text-sm">群公告</Modal.Heading>
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="刷新"
            isDisabled={announcements.isFetching}
            onPress={() => void announcements.refetch()}
          >
            <RefreshCw
              className={`size-4 ${announcements.isFetching && !announcements.isPending ? 'animate-spin' : ''}`}
            />
          </Button>
          <Button variant="ghost" size="sm" isIconOnly aria-label="关闭" onPress={onClose}>
            <X className="size-4" />
          </Button>
        </div>
      </header>
      {body}
      <DeleteAnnouncementDialog group={group} announcement={deleting} onClose={() => setDeleting(null)} />
    </ChatActionsContext>
  );
}

interface Props {
  group: number;
  highlightId?: string;
  isOpen: boolean;
  onClose: () => void;
}

/** Modal viewer and manager for a group's published announcements, with create/edit/delete for owners and admins. */
export default function GroupAnnouncementsDialog({ group, highlightId, isOpen, onClose }: Props) {
  const [busy, setBusy] = useState(false);

  return (
    <Modal.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && !busy && onClose()}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      className="app-no-drag"
    >
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog className="h-[min(80vh,600px)] overflow-hidden rounded-2xl bg-background p-0">
          {isOpen && (
            <GroupAnnouncementsContent
              group={group}
              highlightId={highlightId}
              onClose={onClose}
              onBusyChange={setBusy}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
