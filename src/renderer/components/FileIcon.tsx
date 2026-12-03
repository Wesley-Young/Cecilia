import {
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
  Folder,
  type LucideIcon,
  Presentation,
} from 'lucide-react';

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

const tileSizes = {
  md: { box: 'size-10 rounded-xl', icon: 'size-5' },
  lg: { box: 'size-11 rounded-xl', icon: 'size-6' },
} as const;

type TileSize = keyof typeof tileSizes;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

/** Category-colored icon tile for a file name, shared between chat file cards and the group files browser. */
export function FileIcon({ name, size = 'lg' }: { name: string; size?: TileSize }) {
  const category: FileCategory = extensionCategory[extensionOf(name)] ?? 'other';
  const Icon = categoryIcons[category];
  const dims = tileSizes[size];
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center ${dims.box} ${categoryTones[category]}`}
    >
      <Icon className={dims.icon} strokeWidth={1.75} />
    </span>
  );
}

/** Accent-tinted icon tile for a folder in the group files browser. */
export function FolderIcon({ size = 'md' }: { size?: TileSize }) {
  const dims = tileSizes[size];
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center bg-accent-soft text-accent-soft-foreground ${dims.box}`}
    >
      <Folder className={dims.icon} strokeWidth={1.75} />
    </span>
  );
}
