import type { ImageFormat, ImageSubType } from '@acidify/cecilia-core/model/segment';

/** A picture put into the composer, kept as the file it came from until it is sent. */
export interface PastedImage {
  file: Blob;
  format: ImageFormat;
  width: number;
  height: number;
  subType?: ImageSubType;
}

/** Byte progress reported while a remote image is downloading for the composer. */
export interface ImageLoadProgress {
  received: number;
  total: number;
}

/** What is known of a remote image while it downloads into the composer. */
export interface PendingImage {
  /** Already-loaded address to preview dimmed while downloading, when known. */
  previewUrl?: string;
  fileId?: string;
  subType?: ImageSubType;
  summary?: string;
}

export type ComposerImage =
  | { status: 'loading'; pending: PendingImage; progress?: ImageLoadProgress }
  /** `url` is an object URL of the file, revoked by the store. */
  | { status: 'ready'; image: PastedImage; url: string };

/**
 * The pictures of one composer, by the id its editor nodes carry. The files, their object URLs and the downloads still
 * running are kept here rather than in the editor's state, which undo rewinds: a picture stays what it has become.
 */
export class ComposerImages {
  private readonly images = new Map<string, ComposerImage>();
  private readonly loads = new Map<string, AbortController>();
  private readonly listeners = new Set<() => void>();
  private nextId = 0;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly get = (id: string): ComposerImage | undefined => this.images.get(id);

  /** Whether no pictures (ready or loading) are currently tracked. */
  readonly isEmpty = (): boolean => this.images.size === 0;

  /** Whether a picture is still downloading. */
  readonly hasLoading = (): boolean => this.loads.size > 0;

  /** Keeps a picture that is ready to send, and returns its id. */
  add(image: PastedImage): string {
    const id = String(++this.nextId);
    this.images.set(id, { status: 'ready', image, url: URL.createObjectURL(image.file) });
    return id;
  }

  /** Keeps the place of a picture about to be downloaded, and returns its id. */
  addPending(pending: PendingImage): string {
    const id = String(++this.nextId);
    this.images.set(id, { status: 'loading', pending });
    this.loads.set(id, new AbortController());
    this.emit();
    return id;
  }

  /** Aborts with a picture's download; undefined once it has ended. */
  signal(id: string): AbortSignal | undefined {
    return this.loads.get(id)?.signal;
  }

  progress(id: string, progress: ImageLoadProgress) {
    const image = this.images.get(id);
    if (image?.status !== 'loading') return;
    this.images.set(id, { ...image, progress });
    this.emit();
  }

  /** Ends a download with the picture it brought. */
  resolve(id: string, image: PastedImage) {
    if (!this.loads.delete(id)) return;
    this.images.set(id, { status: 'ready', image, url: URL.createObjectURL(image.file) });
    this.emit();
  }

  /** Drops a picture that is still downloading, and aborts the download. */
  discard(id: string) {
    const load = this.loads.get(id);
    if (!load) return;
    this.loads.delete(id);
    this.images.delete(id);
    load.abort();
    this.emit();
  }

  /** Drops every picture: aborts the downloads and revokes the object URLs. */
  clear() {
    for (const load of this.loads.values()) load.abort();
    this.loads.clear();
    for (const image of this.images.values()) {
      if (image.status === 'ready') URL.revokeObjectURL(image.url);
    }
    this.images.clear();
    this.emit();
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}
