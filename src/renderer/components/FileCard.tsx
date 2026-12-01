import { Dropdown, Separator, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import {
  Download,
  File,
  FileArchive,
  FileBox,
  FileBraces,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  type LucideIcon,
  Presentation,
  Undo2,
} from 'lucide-react';
import { type MouseEvent, useState } from 'react';

import type { Peer } from '#core/model/peer.ts';
import { fileDownloadKey, type Segment } from '#core/model/segment.ts';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { fileSize } from '@/lib/format';
import { core, errorMessage, shell } from '@/lib/rpc';

export type FileSegment = Extract<Segment, { type: 'file' }>;

/** Message ownership context needed to resolve a private or group file download URL. */
export interface FileContext {
  peer: Peer;
  outgoing: boolean;
}

type FileCategory =
  | 'pdf'
  | 'doc'
  | 'sheet'
  | 'slide'
  | 'archive'
  | 'image'
  | 'video'
  | 'audio'
  | 'json'
  | 'code'
  | 'package'
  | 'text'
  | 'other';

const extensionCategory: Record<string, FileCategory> = {
  pdf: 'pdf',
  doc: 'doc',
  docx: 'doc',
  odt: 'doc',
  pages: 'doc',
  rtf: 'doc',
  xls: 'sheet',
  xlsx: 'sheet',
  csv: 'sheet',
  tsv: 'sheet',
  numbers: 'sheet',
  ods: 'sheet',
  ppt: 'slide',
  pptx: 'slide',
  key: 'slide',
  odp: 'slide',
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  bz2: 'archive',
  xz: 'archive',
  zst: 'archive',
  cab: 'archive',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image',
  ico: 'image',
  heic: 'image',
  heif: 'image',
  avif: 'image',
  tif: 'image',
  tiff: 'image',
  psd: 'image',
  mp4: 'video',
  mov: 'video',
  mkv: 'video',
  avi: 'video',
  webm: 'video',
  flv: 'video',
  wmv: 'video',
  m4v: 'video',
  '3gp': 'video',
  mp3: 'audio',
  flac: 'audio',
  wav: 'audio',
  aac: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  opus: 'audio',
  wma: 'audio',
  mid: 'audio',
  midi: 'audio',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  ts: 'code',
  tsx: 'code',
  js: 'code',
  jsx: 'code',
  mjs: 'code',
  cjs: 'code',
  py: 'code',
  rs: 'code',
  go: 'code',
  java: 'code',
  kt: 'code',
  kts: 'code',
  c: 'code',
  cpp: 'code',
  cc: 'code',
  h: 'code',
  hpp: 'code',
  cs: 'code',
  swift: 'code',
  rb: 'code',
  php: 'code',
  sh: 'code',
  bash: 'code',
  zsh: 'code',
  ps1: 'code',
  bat: 'code',
  html: 'code',
  htm: 'code',
  css: 'code',
  scss: 'code',
  less: 'code',
  sql: 'code',
  xml: 'code',
  yml: 'code',
  yaml: 'code',
  toml: 'code',
  ini: 'code',
  vue: 'code',
  svelte: 'code',
  dmg: 'package',
  pkg: 'package',
  exe: 'package',
  msi: 'package',
  apk: 'package',
  ipa: 'package',
  deb: 'package',
  rpm: 'package',
  appimage: 'package',
  iso: 'package',
  txt: 'text',
  md: 'text',
  markdown: 'text',
  log: 'text',
  epub: 'text',
};

const categoryIcons = {
  pdf: FileText,
  doc: FileText,
  sheet: FileSpreadsheet,
  slide: Presentation,
  archive: FileArchive,
  image: FileImage,
  video: FilePlay,
  audio: FileMusic,
  json: FileBraces,
  code: FileCode,
  package: FileBox,
  text: FileText,
  other: File,
} satisfies Record<FileCategory, LucideIcon>;

const categoryTones = {
  pdf: 'bg-file-pdf text-file-pdf-foreground',
  doc: 'bg-file-doc text-file-doc-foreground',
  sheet: 'bg-file-sheet text-file-sheet-foreground',
  slide: 'bg-file-slide text-file-slide-foreground',
  archive: 'bg-file-archive text-file-archive-foreground',
  image: 'bg-file-image text-file-image-foreground',
  video: 'bg-file-video text-file-video-foreground',
  audio: 'bg-file-audio text-file-audio-foreground',
  json: 'bg-file-code text-file-code-foreground',
  code: 'bg-file-code text-file-code-foreground',
  package: 'bg-file-package text-file-package-foreground',
  text: 'bg-file-other text-file-other-foreground',
  other: 'bg-file-other text-file-other-foreground',
} satisfies Record<FileCategory, string>;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

/**
 * File attachment card. Always renders on the neutral card surface, matching `ForwardCard`; clicking downloads the
 * file to the OS Downloads directory with live progress, or reveals it in the file manager once saved.
 */
export function FileCard({
  segment,
  context,
  onRecall,
  className = '',
}: {
  segment: FileSegment;
  /** Absent inside forwarded bundles, where the file still displays but cannot be downloaded. */
  context?: FileContext;
  onRecall?: () => void;
  className?: string;
}) {
  const key = context ? fileDownloadKey(context.peer, segment.fileId) : undefined;
  const info = useQuery(shell.system.info.queryOptions());
  const stateQuery = useQuery({
    ...core.media.downloads.queryOptions(),
    enabled: context !== undefined,
    select: (downloads) => (key ? downloads[key] : undefined),
  });
  const state = stateQuery.data;
  const downloading = state?.status === 'downloading';
  const saved = state?.status === 'downloaded' ? state : undefined;
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const download = useMutation(
    core.media.downloadFile.mutationOptions({
      onSuccess: (result) => toast(`已下载 ${result.fileName}`),
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const forget = useMutation(core.media.forgetDownload.mutationOptions());

  const reveal = useMutation(
    shell.files.reveal.mutationOptions({
      onError: (error) => {
        if (context && error instanceof TRPCClientError && error.data?.code === 'NOT_FOUND') {
          forget.mutate({ peer: context.peer, fileId: segment.fileId });
        }
        toast.danger(errorMessage(error));
      },
    }),
  );

  const ext = extensionOf(segment.name);
  const category: FileCategory = extensionCategory[ext] ?? 'other';
  const Icon = categoryIcons[category];
  const sizeLabel = segment.size > 0 ? fileSize(segment.size) : '';
  const revealLabel = info.data?.platform === 'darwin' ? '在访达中显示' : '打开所在文件夹';
  const percent =
    downloading && state.total > 0 ? Math.min(100, Math.round((state.received / state.total) * 100)) : undefined;

  let meta: string;
  if (downloading) {
    if (percent !== undefined) {
      meta = `${percent}% · ${fileSize(state.received)} / ${fileSize(state.total)}`;
    } else if (state.received > 0) {
      meta = `下载中 · ${fileSize(state.received)}`;
    } else {
      meta = '准备下载…';
    }
  } else {
    meta = [sizeLabel, saved ? '已下载' : ''].filter(Boolean).join(' · ');
  }

  const startDownload = () => {
    if (!context || downloading) return;
    download.mutate({
      peer: context.peer,
      fileId: segment.fileId,
      hash: segment.hash,
      outgoing: context.outgoing,
      name: segment.name,
      size: segment.size,
    });
  };

  const revealSaved = () => {
    if (!saved) return;
    reveal.mutate({ path: saved.path });
  };

  const onPress = () => {
    if (downloading) return;
    if (saved) revealSaved();
    else startDownload();
  };

  const hasMenu = context !== undefined || onRecall !== undefined;
  const onContextMenu = hasMenu
    ? (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        setMenuAt({ x: event.clientX, y: event.clientY });
      }
    : undefined;

  const content = (
    <>
      <span className="flex items-center gap-3 px-3 py-2.5">
        <span
          aria-hidden="true"
          className={`flex size-11 shrink-0 items-center justify-center rounded-xl ${categoryTones[category]}`}
        >
          <Icon className="size-6" strokeWidth={1.75} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 wrap-anywhere font-medium text-[14px] leading-snug">{segment.name}</span>
          {meta && <span className="truncate text-muted text-xs tabular-nums">{meta}</span>}
        </span>
        {context && (
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center text-muted transition-colors group-hover:text-foreground"
          >
            {downloading ? (
              <Spinner size="sm" />
            ) : saved ? (
              <FolderOpen className="size-4" />
            ) : (
              <Download className="size-4" />
            )}
          </span>
        )}
      </span>
      {downloading && (
        <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px] bg-separator/60">
          <span
            className={`block h-full bg-accent transition-[width] duration-150 ease-out ${
              percent === undefined ? 'w-1/3 animate-pulse' : ''
            }`}
            style={percent === undefined ? undefined : { width: `${percent}%` }}
          />
        </span>
      )}
    </>
  );

  const ring = menuAt ? 'ring-2 ring-focus ring-offset-1 ring-offset-background' : '';
  const base = `group relative block w-72 max-w-full overflow-hidden whitespace-normal bg-bubble-in text-left text-bubble-in-foreground ${ring} ${className}`;

  const actionLabel = downloading
    ? `正在下载：${segment.name}${percent === undefined ? '' : `（${percent}%）`}`
    : saved
      ? `${revealLabel}：${segment.name}`
      : `下载文件：${segment.name}`;

  const card = !context ? (
    <div onContextMenu={onContextMenu} className={base}>
      {content}
    </div>
  ) : (
    <button
      type="button"
      aria-label={actionLabel}
      aria-busy={downloading}
      onClick={onPress}
      onContextMenu={onContextMenu}
      className={`${base} cursor-pointer outline-none transition-colors hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus`}
    >
      {content}
    </button>
  );

  return (
    <>
      {card}
      {hasMenu && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
          <Dropdown.Menu
            aria-label="文件操作"
            autoFocus="first"
            className="gap-0.5"
            disabledKeys={downloading ? ['download', 'redownload'] : undefined}
            onAction={(key) => {
              setMenuAt(undefined);
              if (key === 'download' || key === 'redownload') startDownload();
              if (key === 'reveal') revealSaved();
              if (key === 'recall') onRecall?.();
            }}
          >
            {context && saved && (
              <ContextMenuItem id="reveal" icon={<FolderOpen className="size-3.5" />} label={revealLabel} />
            )}
            {context && (
              <ContextMenuItem
                id={saved ? 'redownload' : 'download'}
                icon={<Download className="size-3.5" />}
                label={saved ? '重新下载' : '下载'}
              />
            )}
            {context && onRecall && <Separator />}
            {onRecall && (
              <ContextMenuItem id="recall" variant="danger" icon={<Undo2 className="size-3.5" />} label="撤回" />
            )}
          </Dropdown.Menu>
        </ContextMenu>
      )}
    </>
  );
}
