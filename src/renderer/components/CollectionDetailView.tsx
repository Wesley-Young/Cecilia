import {
  type CollectionAuthor,
  type CollectionContent,
  type CollectionCustomGroup,
  type CollectionItem,
  type CollectionPicInfo,
  collectionItemTitle,
  extractCollectionPlainText,
  isEditableCollection,
  stripCollectionRawHtml,
} from '@acidify/cecilia-core/model/collection';
import { Button, Skeleton, toast } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Copy, ExternalLink, Film, Folder, Forward, MapPin, Mic, Pencil, Trash2, User, Users } from 'lucide-react';
import { useEffect, useMemo } from 'react';

import CollectionFileRow from '@/components/CollectionFileRow';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { type GalleryItem, useImageViewer } from '@/components/ImageViewer';
import { LinkedText } from '@/components/LinkedText';
import PeerAvatar from '@/components/PeerAvatar';
import {
  collectionAudioSeconds,
  collectionDisplayTime,
  collectionMediaUrl,
  resolveRichMediaHeading,
} from '@/lib/collections';
import { videoDuration, voiceDuration } from '@/lib/format';
import { core, errorMessage } from '@/lib/rpc';

/** Displays the sender (and group chat, when collected from a group) with clear visual hierarchy. */
export function CollectionSourceMeta({ author }: { author: CollectionAuthor }) {
  const authorText = author.strId.trim() || (author.numId > 0 ? String(author.numId) : '');
  const groupName = author.groupName.trim();
  if (!authorText && !groupName) return null;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-muted text-xs">
      {authorText && (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {author.numId > 0 ? (
            <PeerAvatar peer={{ scene: 'friend', uin: author.numId }} name={authorText} size="2xs" />
          ) : (
            <User className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className={`max-w-36 truncate ${groupName ? 'font-medium text-foreground/80' : ''}`}>{authorText}</span>
        </span>
      )}
      {authorText && groupName && <span className="text-muted/75">来自</span>}
      {groupName && (
        <span className="inline-flex max-w-48 items-center gap-1 text-muted">
          <Users className="size-3 shrink-0 opacity-75" aria-hidden="true" />
          <span className="truncate">{groupName}</span>
        </span>
      )}
    </div>
  );
}

interface Props {
  item: CollectionItem;
  groups: readonly CollectionCustomGroup[];
  online: boolean;
  onEdit: (item: CollectionItem, content: CollectionContent | null) => void;
  onForward: (item: CollectionItem, content: CollectionContent | null) => void;
  onDelete: (item: CollectionItem) => void;
  onGalleryChange: (items: readonly GalleryItem[]) => void;
}

function collectItemPics(item: CollectionItem, content: CollectionContent | null): CollectionPicInfo[] {
  const pics: CollectionPicInfo[] = [];
  const seen = new Set<string>();
  const add = (pic: CollectionPicInfo | null | undefined) => {
    if (!pic?.uri) return;
    const key = pic.picId || pic.uri;
    if (seen.has(key)) return;
    seen.add(key);
    pics.push(pic);
  };
  for (const section of content?.richMedia?.sections ?? []) {
    for (const entry of section.items) add(entry.picInfo);
  }
  for (const pic of content?.richMedia?.picList ?? []) add(pic);
  for (const pic of item.summary?.richMedia?.picList ?? []) add(pic);
  for (const pic of item.summary?.gallery?.picList ?? []) add(pic);
  for (const pic of item.summary?.link?.picList ?? []) add(pic);
  add(item.summary?.video?.previewPicInfo);
  return pics;
}

export default function CollectionDetailView({
  item: initialItem,
  groups,
  online,
  onEdit,
  onForward,
  onDelete,
  onGalleryChange,
}: Props) {
  const openLink = useExternalLink();
  const viewer = useImageViewer();

  const detailQuery = useQuery({
    ...core.collections.detail.queryOptions({ cid: initialItem.cid }),
    enabled: online,
    staleTime: 2 * 60_000,
    retry: false,
  });

  const item = detailQuery.data?.item ?? initialItem;
  const content = detailQuery.data?.content ?? null;
  const summary = item.summary;
  const editable = isEditableCollection(item);
  const groupName = groups.find((group) => group.groupId === item.customGroupId)?.name;

  const allPics = useMemo(() => collectItemPics(item, content), [item, content]);
  const galleryItems = useMemo<GalleryItem[]>(
    () =>
      allPics.map((pic, index) => ({
        id: `collection:${item.cid}:${pic.picId || index}`,
        segment: {
          type: 'url',
          url: collectionMediaUrl(pic.uri),
          summary: pic.name || pic.note || '收藏图片',
        },
      })),
    [allPics, item.cid],
  );

  useEffect(() => {
    onGalleryChange(galleryItems);
  }, [galleryItems, onGalleryChange]);

  const openPic = (pic: CollectionPicInfo, fallbackIndex = 0) => {
    const index = allPics.findIndex(
      (entry) => entry === pic || (pic.picId && entry.picId === pic.picId) || entry.uri === pic.uri,
    );
    const galleryItem = galleryItems[index >= 0 ? index : fallbackIndex];
    if (galleryItem) viewer?.(galleryItem);
  };

  const copyContent = () => {
    const plain = extractCollectionPlainText(item, content) || item.shareUrl || collectionItemTitle(item);
    if (!plain) return;
    navigator.clipboard
      .writeText(plain)
      .then(() => toast('已复制内容'))
      .catch(() => toast.danger('复制失败'));
  };

  const timeText = collectionDisplayTime(item.modifyTime || item.collectTime || item.createTime);
  const richMediaSections = content?.richMedia?.sections ?? [];
  const hasRichSections = richMediaSections.some((section) => section.items.length > 0);
  const inlinePicKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const section of richMediaSections) {
      for (const entry of section.items) {
        if (entry.picInfo?.uri) keys.add(entry.picInfo.picId || entry.picInfo.uri);
      }
    }
    return keys;
  }, [richMediaSections]);
  const trailingPics = useMemo(
    () => allPics.filter((pic) => !inlinePicKeys.has(pic.picId || pic.uri)),
    [allPics, inlinePicKeys],
  );
  const richSectionText = useMemo(
    () =>
      richMediaSections
        .map((section) =>
          section.items
            .map((entry) => entry.paragraph?.text ?? entry.anchor?.text ?? '')
            .filter(Boolean)
            .join(''),
        )
        .filter(Boolean)
        .join('\n'),
    [richMediaSections],
  );
  const richFallbackText = content?.richMedia?.rawData
    ? stripCollectionRawHtml(content.richMedia.rawData)
    : summary?.richMedia?.brief || '';
  const richResolved = resolveRichMediaHeading(
    summary?.richMedia?.title,
    hasRichSections ? richSectionText : richFallbackText,
  );
  const fileAttachment = summary?.file?.fileInfo ?? summary?.file?.srcFileInfo ?? null;
  const richFiles = content?.richMedia?.fileList ?? [];

  const displayHeading =
    item.type === 'rich_media'
      ? richResolved.heading
      : item.type === 'link'
        ? (summary?.link?.title.trim() ?? '')
        : item.type === 'video'
          ? (summary?.video?.title.trim() ?? '')
          : item.type === 'location'
            ? (summary?.location?.name.trim() ?? '')
            : '';

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-5 py-5">
      <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5">
        {displayHeading && (
          <h3 className="selectable break-words font-semibold text-base leading-snug">{displayHeading}</h3>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5 text-muted text-xs">
            <CollectionSourceMeta author={item.author} />
            {groupName && (
              <span className="inline-flex max-w-44 items-center gap-1">
                <Folder className="size-3 shrink-0 opacity-75" aria-hidden="true" />
                <span className="truncate">{groupName}</span>
              </span>
            )}
          </div>
          {timeText && <span className="shrink-0 text-muted text-xs tabular-nums">{timeText}</span>}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-separator border-t pt-3">
          {editable && (
            <Button size="sm" variant="secondary" isDisabled={!online} onPress={() => onEdit(item, content)}>
              <Pencil className="size-3.5" aria-hidden="true" />
              编辑
            </Button>
          )}
          <Button size="sm" variant="ghost" isDisabled={!online} onPress={() => onForward(item, content)}>
            <Forward className="size-3.5" aria-hidden="true" />
            转发到会话
          </Button>
          <Button size="sm" variant="ghost" onPress={copyContent}>
            <Copy className="size-3.5" aria-hidden="true" />
            复制
          </Button>
          {item.shareUrl && (
            <Button size="sm" variant="ghost" onPress={() => openLink?.(item.shareUrl)}>
              <ExternalLink className="size-3.5" aria-hidden="true" />
              打开分享页
            </Button>
          )}
          <Button
            size="sm"
            variant="danger-soft"
            isDisabled={!online}
            onPress={() => onDelete(item)}
            className="ml-auto"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            删除
          </Button>
        </div>
      </div>

      {detailQuery.isPending && (
        <div className="flex flex-col gap-3 rounded-2xl border border-separator bg-surface p-5">
          <Skeleton className="h-4 w-3/4 rounded-md" />
          <Skeleton className="h-4 w-full rounded-md" />
          <Skeleton className="h-4 w-2/3 rounded-md" />
        </div>
      )}

      {detailQuery.isError && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-separator bg-surface px-4 py-3">
          <p className="text-danger text-xs">{errorMessage(detailQuery.error)}</p>
          <Button size="sm" variant="secondary" onPress={() => void detailQuery.refetch()}>
            重试
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-4 rounded-2xl border border-separator bg-surface p-5">
        {item.type === 'text' && (
          <div className="selectable whitespace-pre-wrap break-words text-sm leading-relaxed">
            <LinkedText text={content?.text?.data || summary?.text?.brief || '（空文本）'} />
          </div>
        )}

        {item.type === 'rich_media' && (
          <div className="flex flex-col gap-3">
            {summary?.richMedia?.subTitle && <p className="text-muted text-xs">{summary.richMedia.subTitle}</p>}
            {hasRichSections ? (
              <div className="flex flex-col gap-2.5">
                {richMediaSections.map((section, sectionIdx) => {
                  const sectionKey = `sec-${sectionIdx}-${section.items.length}`;
                  return (
                    <div key={sectionKey} className="flex flex-col gap-2">
                      {section.items.map((entry, itemIdx) => {
                        if (entry.paragraph?.text) {
                          const pKey = `${sectionKey}-p-${itemIdx}-${entry.paragraph.text.slice(0, 16)}`;
                          return (
                            <p
                              key={pKey}
                              className="selectable whitespace-pre-wrap break-words text-sm leading-relaxed"
                            >
                              <LinkedText text={entry.paragraph.text} />
                            </p>
                          );
                        }
                        if (entry.anchor?.url) {
                          const anchorUrl = entry.anchor.url;
                          const aKey = `${sectionKey}-a-${itemIdx}-${anchorUrl}`;
                          return (
                            <button
                              key={aKey}
                              type="button"
                              onClick={() => openLink?.(anchorUrl)}
                              className="inline-flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-lg text-left text-accent-soft-foreground text-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                            >
                              <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{entry.anchor.text || anchorUrl}</span>
                            </button>
                          );
                        }
                        if (entry.picInfo?.uri) {
                          const pic = entry.picInfo;
                          const picKey = `${sectionKey}-img-${pic.picId || pic.uri}-${itemIdx}`;
                          return (
                            <button
                              key={picKey}
                              type="button"
                              onClick={() => openPic(pic)}
                              className="group relative w-fit max-w-full cursor-pointer overflow-hidden rounded-xl border border-separator outline-none focus-visible:ring-2 focus-visible:ring-focus"
                            >
                              <img
                                src={collectionMediaUrl(pic.uri)}
                                alt={pic.name || pic.note || '收藏图片'}
                                className="max-h-96 max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.01]"
                              />
                            </button>
                          );
                        }
                        return null;
                      })}
                    </div>
                  );
                })}
              </div>
            ) : (
              richResolved.body && (
                <div className="selectable whitespace-pre-wrap break-words text-sm leading-relaxed">
                  <LinkedText text={richResolved.body} />
                </div>
              )
            )}

            {trailingPics.length > 0 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {trailingPics.map((pic, index) => (
                  <button
                    key={pic.picId || index}
                    type="button"
                    onClick={() => openPic(pic, index)}
                    className="group aspect-4/3 cursor-pointer overflow-hidden rounded-xl border border-separator bg-default/40 outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <img
                      src={collectionMediaUrl(pic.uri)}
                      alt={pic.name || '收藏图片'}
                      className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                  </button>
                ))}
              </div>
            )}

            {summary?.richMedia?.originalUri &&
              (() => {
                const originalUri = summary.richMedia.originalUri;
                return (
                  <button
                    type="button"
                    onClick={() => openLink?.(originalUri)}
                    className="flex items-center gap-2 rounded-xl border border-separator bg-default/40 px-3 py-2 text-left text-xs transition-colors hover:bg-default-hover"
                  >
                    <ExternalLink className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate font-mono text-muted">{originalUri}</span>
                  </button>
                );
              })()}

            {richFiles.length > 0 && (
              <div className="flex flex-col gap-2 pt-1">
                {richFiles.map((file) => (
                  <CollectionFileRow key={file.fid} cid={item.cid} fileInfo={file} online={online} />
                ))}
              </div>
            )}
          </div>
        )}

        {item.type === 'link' &&
          summary?.link &&
          (() => {
            const link = summary.link;
            const cover = link.picList[0];
            return (
              <div className="flex flex-col gap-3">
                {cover?.uri && (
                  <button
                    type="button"
                    onClick={() => openPic(cover, 0)}
                    className="w-fit max-w-full cursor-pointer overflow-hidden rounded-xl border border-separator outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <img
                      src={collectionMediaUrl(cover.uri)}
                      alt={link.title || '封面'}
                      className="max-h-64 max-w-full object-cover"
                    />
                  </button>
                )}
                {link.publisher && <span className="text-muted text-xs">来源：{link.publisher}</span>}
                {link.brief && (
                  <p className="selectable whitespace-pre-wrap break-words text-sm leading-relaxed">{link.brief}</p>
                )}
                {link.url && (
                  <div className="flex items-center gap-2 rounded-xl border border-separator bg-default/40 px-3 py-2">
                    <span className="selectable min-w-0 flex-1 truncate font-mono text-muted text-xs">{link.url}</span>
                    <Button size="sm" variant="secondary" onPress={() => openLink?.(link.url)}>
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      打开链接
                    </Button>
                  </div>
                )}
              </div>
            );
          })()}

        {item.type === 'gallery' && summary?.gallery && (
          <div className="flex flex-col gap-3">
            {summary.gallery.notes && (
              <p className="selectable whitespace-pre-wrap break-words text-sm leading-relaxed">
                <LinkedText text={summary.gallery.notes} />
              </p>
            )}
            {summary.gallery.picList.length > 0 ? (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {summary.gallery.picList.map((pic, index) => (
                  <button
                    key={pic.picId || index}
                    type="button"
                    onClick={() => openPic(pic, index)}
                    className="group aspect-4/3 cursor-pointer overflow-hidden rounded-xl border border-separator bg-default/40 outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <img
                      src={collectionMediaUrl(pic.uri)}
                      alt={pic.name || pic.note || `图片 ${index + 1}`}
                      className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                    />
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-muted text-sm">暂无图片预览</p>
            )}
          </div>
        )}

        {item.type === 'file' &&
          (fileAttachment ? (
            <CollectionFileRow cid={item.cid} fileInfo={fileAttachment} online={online} />
          ) : (
            <p className="text-muted text-sm">无法读取文件元信息</p>
          ))}

        {item.type === 'video' &&
          summary?.video &&
          (() => {
            const video = summary.video;
            const previewPic = video.previewPicInfo;
            return (
              <div className="flex flex-col gap-3">
                {previewPic?.uri && (
                  <button
                    type="button"
                    onClick={() => openPic(previewPic, 0)}
                    className="group relative w-fit max-w-full cursor-pointer overflow-hidden rounded-xl border border-separator outline-none focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <img
                      src={collectionMediaUrl(previewPic.uri)}
                      alt={video.title || '视频封面'}
                      className="max-h-72 max-w-full object-cover"
                    />
                    {video.duration > 0 && (
                      <span className="absolute right-2.5 bottom-2.5 inline-flex items-center gap-1 rounded-lg bg-black/65 px-2 py-0.5 font-medium text-white text-xs tabular-nums">
                        <Film className="size-3" aria-hidden="true" />
                        {videoDuration(video.duration)}
                      </span>
                    )}
                  </button>
                )}
                {video.storeFileInfo && (
                  <CollectionFileRow cid={item.cid} fileInfo={video.storeFileInfo} online={online} />
                )}
              </div>
            );
          })()}

        {item.type === 'audio' &&
          summary?.audio &&
          (() => {
            const audioSeconds = collectionAudioSeconds(summary.audio.duration);
            return (
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2.5">
                  <span className="flex size-9 items-center justify-center rounded-xl bg-accent-soft text-accent-soft-foreground">
                    <Mic className="size-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="font-medium text-sm">语音收藏</p>
                    {audioSeconds > 0 && (
                      <p className="text-muted text-xs tabular-nums">{voiceDuration(audioSeconds)}</p>
                    )}
                  </div>
                </div>
                {summary.audio.stt && (
                  <div className="rounded-xl bg-default/50 p-3.5">
                    <p className="mb-1 font-medium text-muted text-xs">转写文字</p>
                    <p className="selectable whitespace-pre-wrap break-words text-sm leading-relaxed">
                      {summary.audio.stt}
                    </p>
                  </div>
                )}
                {summary.audio.note && (
                  <p className="selectable whitespace-pre-wrap break-words text-muted text-sm">{summary.audio.note}</p>
                )}
              </div>
            );
          })()}

        {item.type === 'location' && summary?.location && (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-start gap-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-soft-foreground">
                <MapPin className="size-4" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                {summary.location.name && <p className="selectable font-medium text-sm">{summary.location.name}</p>}
                {summary.location.address && (
                  <p className="selectable mt-0.5 text-muted text-xs">{summary.location.address}</p>
                )}
              </div>
            </div>
            {(summary.location.latitude !== 0 || summary.location.longitude !== 0) && (
              <p className="selectable font-mono text-muted text-xs tabular-nums">
                {summary.location.latitude.toFixed(6)}, {summary.location.longitude.toFixed(6)}
              </p>
            )}
            {summary.location.note && (
              <p className="selectable whitespace-pre-wrap break-words text-sm leading-relaxed">
                {summary.location.note}
              </p>
            )}
          </div>
        )}

        {item.type === 'unknown' && (
          <p className="text-muted text-sm">暂不支持预览该类型收藏（type={item.rawType}）。</p>
        )}
      </div>
    </div>
  );
}
