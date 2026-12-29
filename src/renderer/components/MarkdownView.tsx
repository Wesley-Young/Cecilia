import { Dropdown, Separator, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import {
  type MarkdownImageMeta,
  normalizeMarkdownImageUrl,
  parseMarkdownImageAlt,
  parseMarkdownLinkTarget,
  stripLeadingLinkEmoji,
} from '@acidify/cecilia-core/model/markdown';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';
import { Check, CheckSquare, Copy, Expand, ImageOff, Link2, Square } from 'lucide-react';
import type { Token, Tokens } from 'marked';
import {
  type CSSProperties,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { type ChatActions, useChatActions } from '@/components/ChatActions';
import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { useImageViewer } from '@/components/ImageViewer';
import PersonButton from '@/components/PersonButton';
import { copyImage, imageSrcAttr, imageSubTypeAttr, imageSummaryAttr } from '@/lib/clipboard';
import { useMessageMenuMode } from '@/lib/extensions/message-context';
import { useMenuItems } from '@/lib/extensions/registry';
import type { TextTransform } from '@/lib/extensions/types';
import { type MathBlockToken, type MathInlineToken, markdownImageItemId, parseMarkdownTokens } from '@/lib/markdown';
import { errorMessage } from '@/lib/rpc';

/** Context of the message holding a Markdown segment, used by `inlinecmd` and `show_pslcard` links. */
export interface MarkdownSource {
  chat: Peer;
  message?: ChatMessage;
  /** Bot that sent the message; auto-mentioned in group chats when invoking `mqqapi://aio/inlinecmd`. */
  bot?: { uin: number; name: string };
}

/** Maximum display width for Markdown images inside a chat bubble. */
const maxImageDisplayWidth = 480;
/** Maximum display height before a tall image is cropped inline (still full-height in the viewer). */
const maxImageDisplayHeight = 360;
/** Minimum readable height for ultra-wide banner images, matching NTQQ's `48px` floor. */
const minBannerHeight = 48;
/** Minimum readable width for ultra-tall strip images, matching NTQQ's `48px` floor. */
const minStripWidth = 48;

const isCopyShortcut = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'c' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;

const htmlCommentPattern = /^<!--[\s\S]*?-->$/;
const invisibleTextPattern = /^[\s\u200b-\u200f\u2060\ufeff]*$/;

function decodeBasicEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&nbsp;', '\u00a0');
}

function isInvisibleInlineToken(token: Token): boolean {
  if (token.type === 'text') {
    const t = token as Tokens.Text;
    if (t.tokens && t.tokens.length > 0) return t.tokens.every(isInvisibleInlineToken);
    return invisibleTextPattern.test(decodeBasicEntities(t.text));
  }
  if (token.type === 'link') {
    const link = token as Tokens.Link;
    if (link.tokens && link.tokens.length > 0) return link.tokens.every(isInvisibleInlineToken);
    return invisibleTextPattern.test(decodeBasicEntities(link.text));
  }
  if (token.type === 'html') {
    const raw = (token as Tokens.HTML).text.trim();
    return !raw || htmlCommentPattern.test(raw);
  }
  return false;
}

/** Strips leading and trailing `<br>` and invisible tokens (such as empty `[ ](...)` links or `&nbsp;` lines). */
function trimInlineTokens(tokens: readonly Token[] | undefined): Token[] {
  if (!tokens || tokens.length === 0) return [];
  let start = 0;
  while (start < tokens.length) {
    const token = tokens[start];
    if (!token) break;
    if (token.type === 'br' || isInvisibleInlineToken(token)) {
      start++;
      continue;
    }
    break;
  }
  let end = tokens.length;
  while (end > start) {
    const token = tokens[end - 1];
    if (!token) break;
    if (token.type === 'br' || isInvisibleInlineToken(token)) {
      end--;
      continue;
    }
    break;
  }
  return tokens.slice(start, end);
}

/** Computes a non-jumping inline box for a Markdown image that declares `#Wpx #Hpx` dimensions. */
function computeSizedBox(width: number, height: number): { style: CSSProperties; cover: boolean } {
  const ratio = width / height;
  const clampedWidth = Math.min(width, maxImageDisplayWidth);
  const naturalHeight = clampedWidth / ratio;

  // Ultra-wide banner: keep at least `minBannerHeight` tall so it does not collapse to a hairline.
  if (naturalHeight < minBannerHeight && width > height * 4) {
    return {
      style: { width: clampedWidth, maxWidth: '100%', height: minBannerHeight },
      cover: true,
    };
  }
  // Ultra-tall image: cap inline height so it does not take over the viewport; viewer shows full length.
  if (naturalHeight > maxImageDisplayHeight) {
    const fittedWidth = Math.max(minStripWidth, Math.round(maxImageDisplayHeight * ratio));
    return {
      style: {
        width: Math.min(fittedWidth, clampedWidth),
        maxWidth: '100%',
        height: maxImageDisplayHeight,
      },
      cover: true,
    };
  }
  return {
    style: {
      width: clampedWidth,
      maxWidth: '100%',
      aspectRatio: `${width} / ${height}`,
    },
    cover: false,
  };
}

/** Assigns render-order gallery indices to every valid image token so React StrictMode stays pure. */
function indexImageTokens(tokens: readonly Token[]): Map<Tokens.Image, number> {
  const map = new Map<Tokens.Image, number>();
  let nextIndex = 0;

  const walk = (list: readonly Token[] | undefined) => {
    if (!list) return;
    for (const token of list) {
      if (token.type === 'image') {
        const image = token as Tokens.Image;
        if (normalizeMarkdownImageUrl(image.href)) {
          map.set(image, nextIndex++);
        }
        continue;
      }
      if (token.type === 'list') {
        for (const item of (token as Tokens.List).items) walk(item.tokens);
        continue;
      }
      if (token.type === 'table') {
        const table = token as Tokens.Table;
        for (const cell of table.header) walk(cell.tokens);
        for (const row of table.rows) {
          for (const cell of row) walk(cell.tokens);
        }
        continue;
      }
      if ('tokens' in token && Array.isArray(token.tokens)) {
        walk(token.tokens);
      }
    }
  };

  walk(tokens);
  return map;
}

/** Strips a decorative leading `🔗` from the first text token of a link label without discarding formatting. */
function stripLinkEmojiFromTokens(tokens: readonly Token[]): Token[] {
  const first = tokens[0];
  if (first?.type !== 'text') return [...tokens];
  const textToken = first as Tokens.Text;
  if (textToken.tokens && textToken.tokens.length > 0) return [...tokens];
  const stripped = stripLeadingLinkEmoji(textToken.text);
  if (stripped === textToken.text) return [...tokens];
  // Keep the emoji if it was the link's entire visible label (e.g. `[🔗](url)`).
  if (!stripped && tokens.length === 1) return [...tokens];
  const updated: Tokens.Text = { ...textToken, text: stripped };
  return [updated, ...tokens.slice(1)];
}

function dispatchMarkdownScheme(
  rawScheme: string,
  ctx: { openLink?: (url: string) => void; actions?: ChatActions; source?: MarkdownSource },
) {
  const target = parseMarkdownLinkTarget(rawScheme);
  switch (target.kind) {
    case 'http':
      ctx.openLink?.(target.url);
      return;
    case 'inlinecmd':
      if (!ctx.actions?.invokeBotCommand) {
        toast('当前窗口无法执行该指令');
        return;
      }
      ctx.actions.invokeBotCommand({
        command: target.command,
        enter: target.enter,
        reply: target.reply,
        bot: ctx.source?.bot,
        message: ctx.source?.message,
      });
      return;
    case 'profile':
    case 'unsupported':
      toast('暂不支持该链接');
      return;
  }
}

function MarkdownImage({
  href,
  rawAlt,
  galleryId,
  block,
  source,
}: {
  href: string;
  rawAlt: string;
  galleryId?: string;
  /** True when the image stands alone on its own paragraph, false when inline next to text. */
  block: boolean;
  source?: MarkdownSource;
}) {
  const openViewer = useImageViewer();
  const openLink = useExternalLink();
  const actions = useChatActions();
  const copy = useMutation({ mutationFn: copyImage });
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [brokenSrc, setBrokenSrc] = useState<string>();
  const [menuAt, setMenuAt] = useState<MenuPosition>();

  const url = normalizeMarkdownImageUrl(href);
  const meta: MarkdownImageMeta = useMemo(() => parseMarkdownImageAlt(rawAlt), [rawAlt]);
  const failed = !url || brokenSrc === url;
  const ready = url !== undefined && loadedSrc === url && !failed;
  const menuMode = useMessageMenuMode();
  const allowExtensionMenu = menuMode?.includeExtensionMenu !== false;
  const extMenuItems = useMenuItems(
    'menu.message',
    menuAt && url && allowExtensionMenu
      ? {
          ...(source?.message ? { message: source.message } : {}),
          ...(source?.chat ? { peer: source.chat } : {}),
          image: { type: 'url', url, summary: meta.alt },
          imageReady: ready,
        }
      : undefined,
  );
  const hasExplicitSize = meta.width !== undefined && meta.height !== undefined;
  const sized = hasExplicitSize ? computeSizedBox(meta.width as number, meta.height as number) : undefined;

  const wrapperStyle: CSSProperties = {
    ...(meta.topSpace !== undefined ? { marginTop: meta.topSpace } : {}),
    ...(meta.bottomSpace !== undefined ? { marginBottom: meta.bottomSpace } : {}),
  };
  const boxStyle: CSSProperties = {
    ...(sized ? sized.style : {}),
    ...(meta.cornerRadius !== undefined ? { borderRadius: meta.cornerRadius } : {}),
  };
  const radiusClass = meta.cornerRadius === undefined ? 'rounded-lg' : '';

  const copyPicture = () => {
    if (!url) return;
    copy.mutate(
      { src: url, summary: meta.alt, subType: 'normal' },
      { onError: (error) => toast.danger(errorMessage(error)) },
    );
  };

  const openInViewer = () => {
    if (!url || failed || !openViewer) return;
    openViewer({ id: galleryId ?? url, segment: { type: 'url', url, summary: meta.alt } });
  };

  const handleSchemeClick = () => {
    if (!meta.scheme) return false;
    dispatchMarkdownScheme(meta.scheme, { openLink, actions, source });
    return true;
  };

  const openMenu = (event: MouseEvent) => {
    if (!url) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.currentTarget instanceof HTMLButtonElement) event.currentTarget.focus();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!ready || !isCopyShortcut(event)) return;
    event.preventDefault();
    event.stopPropagation();
    copyPicture();
  };

  const displayClass = block ? 'my-1.5 block max-w-full' : 'mx-0.5 inline-block max-w-full align-middle';

  if (failed) {
    return (
      <span
        style={{ ...wrapperStyle, ...boxStyle }}
        className={`${displayClass} ${radiusClass} inline-flex min-h-12 min-w-28 items-center justify-center gap-1.5 bg-current/10 px-3 py-2 text-xs opacity-70`}
      >
        <ImageOff className="size-4 shrink-0" aria-hidden="true" />
        <span className="truncate">{meta.alt === '[图片]' ? '图片加载失败' : meta.alt}</span>
      </span>
    );
  }

  const imageAttrs = {
    [imageSrcAttr]: url,
    [imageSubTypeAttr]: 'normal',
    [imageSummaryAttr]: meta.alt,
  };

  return (
    <span style={wrapperStyle} className={displayClass}>
      <button
        type="button"
        {...imageAttrs}
        onClick={(event) => {
          event.stopPropagation();
          event.currentTarget.focus();
          if (meta.scheme) {
            handleSchemeClick();
            return;
          }
          // Keyboard activation (Enter / Space) opens the viewer directly.
          if (event.detail === 0) openInViewer();
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          if (meta.scheme) return;
          openInViewer();
        }}
        onKeyDown={onKeyDown}
        onContextMenu={openMenu}
        style={boxStyle}
        className={`relative block max-w-full overflow-hidden outline-none ${radiusClass} ${
          meta.scheme ? 'cursor-pointer' : 'cursor-default'
        } ${ready ? '' : 'min-h-16 min-w-24 bg-current/10'} focus:ring-2 focus:ring-focus ${
          menuAt ? 'ring-2 ring-focus' : ''
        }`}
      >
        <img
          src={url}
          alt={meta.alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onLoad={() => setLoadedSrc(url)}
          onError={() => setBrokenSrc(url)}
          className={
            sized
              ? `block size-full ${sized.cover ? 'object-cover' : 'object-contain'} ${ready ? '' : 'opacity-0'}`
              : `block h-auto max-h-96 w-auto max-w-full object-contain ${ready ? '' : 'opacity-0'}`
          }
        />
      </button>
      <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
        <Dropdown.Menu
          aria-label="图片操作"
          autoFocus="first"
          className="gap-0.5"
          onAction={(key) => {
            setMenuAt(undefined);
            if (key === 'view') openInViewer();
            if (key === 'copy-image') copyPicture();
            if (key === 'copy-url' && url) {
              navigator.clipboard.writeText(url).catch(() => toast.danger('复制失败'));
            }
            extMenuItems.find((item) => item.key === key)?.run();
          }}
        >
          {ready && openViewer && <ContextMenuItem id="view" icon={<Expand className="size-3.5" />} label="查看大图" />}
          {ready && <ContextMenuItem id="copy-image" icon={<Copy className="size-3.5" />} label="复制图片" />}
          <ContextMenuItem id="copy-url" icon={<Link2 className="size-3.5" />} label="复制图片链接" />
          {extMenuItems.length > 0 && <Separator />}
          {extMenuItems.map((item) => (
            <ContextMenuItem
              key={item.key}
              id={item.key}
              variant={item.variant === 'danger' ? 'danger' : 'default'}
              icon={item.icon ?? <span className="size-3.5" />}
              label={item.label}
            />
          ))}
        </Dropdown.Menu>
      </ContextMenu>
    </span>
  );
}

function MathFormula({ formula, raw, displayMode }: { formula: string; raw: string; displayMode: boolean }) {
  const containerRef = useRef<HTMLDivElement & HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    try {
      katex.render(formula, element, {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
        output: 'html',
        trust: false,
        maxSize: 10,
        maxExpand: 1000,
      });
    } catch {
      element.textContent = raw;
    }
  }, [displayMode, formula, raw]);

  if (displayMode) {
    return (
      <div
        ref={containerRef}
        data-latex={formula}
        className="my-2 max-w-full overflow-x-auto py-0.5 text-center [&_.katex-display]:my-0"
      />
    );
  }
  return <span ref={containerRef} data-latex={formula} className="align-baseline" />;
}

function CodeBlock({ code, lang, outgoing }: { code: string; lang?: string; outgoing?: boolean }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number>(undefined);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const onCopy = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true);
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => toast.danger('复制失败'));
  };

  const label = lang?.trim().split(/\s+/)[0] || '';
  const containerClass = outgoing
    ? 'my-2 max-w-full overflow-hidden rounded-xl border border-current/20 bg-current/10'
    : 'my-2 max-w-full overflow-hidden rounded-xl border border-separator bg-default/50';
  const headerClass = outgoing
    ? 'flex items-center justify-between gap-2 border-b border-current/15 px-3 py-1.5 text-[11px]'
    : 'flex items-center justify-between gap-2 border-b border-separator/80 px-3 py-1.5 text-[11px] text-muted';

  return (
    <div className={containerClass}>
      <div className={headerClass}>
        <span className="truncate font-mono">{label || 'code'}</span>
        <button
          type="button"
          onClick={onCopy}
          aria-label="复制代码"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-current/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          {copied ? (
            <>
              <Check className="size-3" aria-hidden="true" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="size-3" aria-hidden="true" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2 font-mono text-[12.5px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

interface RenderContext {
  outgoing?: boolean;
  transformText?: TextTransform;
  imageIdPrefix?: string;
  imageIndexMap: Map<Tokens.Image, number>;
  openLink?: (url: string) => void;
  actions?: ChatActions;
  source?: MarkdownSource;
}

const headingClass: Record<number, string> = {
  1: 'mt-3 mb-1.5 first:mt-0 text-[17px] font-semibold leading-snug',
  2: 'mt-2.5 mb-1.5 first:mt-0 text-[15.5px] font-semibold leading-snug',
  3: 'mt-2 mb-1 first:mt-0 text-[14.5px] font-semibold leading-snug',
  4: 'mt-2 mb-1 first:mt-0 text-[14px] font-semibold leading-snug',
  5: 'mt-1.5 mb-1 first:mt-0 text-[13.5px] font-semibold leading-snug',
  6: 'mt-1.5 mb-1 first:mt-0 text-[13px] font-semibold leading-snug opacity-80',
};

const tableAlignClass = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
} as const;

function renderInline(tokens: readonly Token[] | undefined, ctx: RenderContext): ReactNode {
  if (!tokens || tokens.length === 0) return null;
  const linkClass =
    'cursor-pointer rounded-xs text-accent underline decoration-current/45 underline-offset-2 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-focus';

  return tokens.map((token, index) => {
    switch (token.type) {
      case 'text': {
        const t = token as Tokens.Text;
        if (t.tokens && t.tokens.length > 0) {
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          return <Fragment key={index}>{renderInline(t.tokens, ctx)}</Fragment>;
        }
        const decoded = decodeBasicEntities(t.text);
        const text = ctx.transformText ? ctx.transformText(decoded) : decoded;
        // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
        return <Fragment key={index}>{text}</Fragment>;
      }
      case 'escape': {
        const escaped = token as Tokens.Escape;
        // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
        return <Fragment key={index}>{decodeBasicEntities(escaped.text)}</Fragment>;
      }
      case 'strong':
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <strong key={index} className="font-semibold">
            {renderInline((token as Tokens.Strong).tokens, ctx)}
          </strong>
        );
      case 'em':
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <em key={index} className="italic">
            {renderInline((token as Tokens.Em).tokens, ctx)}
          </em>
        );
      case 'del':
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <del key={index} className="line-through opacity-75">
            {renderInline((token as Tokens.Del).tokens, ctx)}
          </del>
        );
      case 'br':
        // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
        return <br key={index} />;
      case 'codespan':
        return (
          <code
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            key={index}
            className="rounded bg-current/10 px-1 py-0.5 font-mono text-[12.5px]"
          >
            {(token as Tokens.Codespan).text}
          </code>
        );
      case 'mathInline': {
        const math = token as unknown as MathInlineToken;
        return (
          <MathFormula
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            key={index}
            formula={math.formula}
            raw={math.raw}
            displayMode={math.displayMode}
          />
        );
      }
      case 'image': {
        const image = token as Tokens.Image;
        const imgIndex = ctx.imageIndexMap.get(image);
        const galleryId =
          ctx.imageIdPrefix && imgIndex !== undefined ? markdownImageItemId(ctx.imageIdPrefix, imgIndex) : undefined;
        return (
          <MarkdownImage
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            key={index}
            href={image.href}
            rawAlt={image.text}
            galleryId={galleryId}
            block={false}
            source={ctx.source}
          />
        );
      }
      case 'link': {
        const link = token as Tokens.Link;
        if (isInvisibleInlineToken(link)) return null;
        const target = parseMarkdownLinkTarget(link.href);
        const labelTokens = link.tokens?.length ? stripLinkEmojiFromTokens(link.tokens) : undefined;
        const plainLabel = decodeBasicEntities(link.text);
        const fallbackLabel = stripLeadingLinkEmoji(plainLabel) || plainLabel;
        const children = labelTokens?.length ? renderInline(labelTokens, ctx) : fallbackLabel;
        if (!children) return null;

        if (target.kind === 'http') {
          return (
            <a
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              key={index}
              href={target.url}
              title={link.title ?? undefined}
              draggable={false}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const selection = window.getSelection();
                if (selection && !selection.isCollapsed) return;
                ctx.openLink?.(target.url);
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                event.stopPropagation();
                ctx.openLink?.(target.url);
              }}
              className={linkClass}
            >
              {children}
            </a>
          );
        }

        if (target.kind === 'inlinecmd') {
          const hint = target.enter ? `发送指令：${target.command}` : `填入指令：${target.command}`;
          return (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              key={index}
              type="button"
              title={link.title ?? hint}
              onClick={(event) => {
                event.stopPropagation();
                const selection = window.getSelection();
                if (selection && !selection.isCollapsed) return;
                if (!ctx.actions?.invokeBotCommand) {
                  toast('当前窗口无法执行该指令');
                  return;
                }
                ctx.actions.invokeBotCommand({
                  command: target.command,
                  enter: target.enter,
                  reply: target.reply,
                  bot: ctx.source?.bot,
                  message: ctx.source?.message,
                });
              }}
              className={`${linkClass} inline text-left`}
            >
              {children}
            </button>
          );
        }

        if (target.kind === 'profile') {
          const displayName = fallbackLabel.replace(/^@/, '').trim() || String(target.uin);
          if (ctx.source?.chat) {
            return (
              <PersonButton
                // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
                key={index}
                chat={ctx.source.chat}
                uin={target.uin}
                name={displayName}
                placement="bottom"
                className={`${linkClass} inline text-left font-medium no-underline hover:underline`}
              >
                {children}
              </PersonButton>
            );
          }
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            <span key={index} className="font-medium">
              {children}
            </span>
          );
        }

        return (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            key={index}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              toast('暂不支持该链接');
            }}
            className={`${linkClass} inline text-left opacity-80`}
          >
            {children}
          </button>
        );
      }
      case 'html': {
        const raw = (token as Tokens.HTML).text.trim();
        if (!raw || htmlCommentPattern.test(raw)) return null;
        // Never inject raw HTML into the DOM; display it harmlessly as plain text.
        // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
        return <Fragment key={index}>{raw}</Fragment>;
      }
      default:
        return 'raw' in token && typeof token.raw === 'string' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <Fragment key={index}>{token.raw}</Fragment>
        ) : null;
    }
  });
}

function renderBlocks(tokens: readonly Token[] | undefined, ctx: RenderContext): ReactNode {
  if (!tokens || tokens.length === 0) return null;

  return tokens.map((token, index) => {
    switch (token.type) {
      case 'space':
        return null;
      case 'heading': {
        const heading = token as Tokens.Heading;
        const inner = trimInlineTokens(heading.tokens);
        if (inner.length === 0) return null;
        const cls = headingClass[heading.depth] ?? headingClass[4];
        const content = renderInline(inner, ctx);
        switch (heading.depth) {
          case 1:
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              <h1 key={index} className={cls}>
                {content}
              </h1>
            );
          case 2:
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              <h2 key={index} className={cls}>
                {content}
              </h2>
            );
          case 3:
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              <h3 key={index} className={cls}>
                {content}
              </h3>
            );
          case 4:
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              <h4 key={index} className={cls}>
                {content}
              </h4>
            );
          case 5:
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              <h5 key={index} className={cls}>
                {content}
              </h5>
            );
          default:
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              <h6 key={index} className={cls}>
                {content}
              </h6>
            );
        }
      }
      case 'paragraph': {
        const paragraph = token as Tokens.Paragraph;
        const inner = trimInlineTokens(paragraph.tokens);
        if (inner.length === 0) return null;
        // A paragraph containing only a single image renders as a standalone block without `<p>` baseline gaps.
        if (inner.length === 1 && inner[0]?.type === 'image') {
          const image = inner[0] as Tokens.Image;
          const imgIndex = ctx.imageIndexMap.get(image);
          const galleryId =
            ctx.imageIdPrefix && imgIndex !== undefined ? markdownImageItemId(ctx.imageIdPrefix, imgIndex) : undefined;
          return (
            <MarkdownImage
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              key={index}
              href={image.href}
              rawAlt={image.text}
              galleryId={galleryId}
              block
              source={ctx.source}
            />
          );
        }
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <p key={index} className="my-1.5 first:mt-0 last:mb-0 leading-relaxed">
            {renderInline(inner, ctx)}
          </p>
        );
      }
      case 'text': {
        const t = token as Tokens.Text;
        if (t.tokens && t.tokens.length > 0) {
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          return <Fragment key={index}>{renderInline(t.tokens, ctx)}</Fragment>;
        }
        const decoded = decodeBasicEntities(t.text);
        const text = ctx.transformText ? ctx.transformText(decoded) : decoded;
        // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
        return <Fragment key={index}>{text}</Fragment>;
      }
      case 'blockquote':
        return (
          <blockquote
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            key={index}
            className="my-1.5 border-current/35 border-l-2 pl-2.5 opacity-85"
          >
            {renderBlocks((token as Tokens.Blockquote).tokens, ctx)}
          </blockquote>
        );
      case 'list': {
        const list = token as Tokens.List;
        const hasTask = list.items.some((item) => item.task);
        const items = list.items.map((item, itemIndex) => {
          const content = renderBlocks(item.tokens, ctx);
          if (item.task) {
            return (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
                key={itemIndex}
                className="my-0.5 flex list-none items-start gap-1.5"
              >
                {item.checked ? (
                  <CheckSquare className="mt-1 size-3.5 shrink-0 text-accent" aria-hidden="true" />
                ) : (
                  <Square className="mt-1 size-3.5 shrink-0 opacity-60" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1">{content}</div>
              </li>
            );
          }
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            <li key={itemIndex} className="my-0.5">
              {content}
            </li>
          );
        });
        if (list.ordered) {
          return (
            <ol
              // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
              key={index}
              start={typeof list.start === 'number' && list.start !== 1 ? list.start : undefined}
              className={`my-1.5 first:mt-0 last:mb-0 space-y-0.5 ${hasTask ? 'pl-1' : 'list-decimal pl-5'}`}
            >
              {items}
            </ol>
          );
        }
        return (
          <ul
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            key={index}
            className={`my-1.5 first:mt-0 last:mb-0 space-y-0.5 ${hasTask ? 'pl-1' : 'list-disc pl-5'}`}
          >
            {items}
          </ul>
        );
      }
      case 'code': {
        const code = token as Tokens.Code;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <CodeBlock key={index} code={code.text} lang={code.lang} outgoing={ctx.outgoing} />
        );
      }
      case 'mathBlock': {
        const math = token as unknown as MathBlockToken;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <MathFormula key={index} formula={math.formula} raw={math.raw} displayMode />
        );
      }
      case 'table': {
        const table = token as Tokens.Table;
        const borderClass = ctx.outgoing ? 'border-current/20' : 'border-separator';
        const headerBg = ctx.outgoing ? 'bg-current/10' : 'bg-default/50';
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
            key={index}
            className={`my-2 max-w-full overflow-x-auto rounded-lg border ${borderClass}`}
          >
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className={`border-b ${borderClass} ${headerBg}`}>
                  {table.header.map((cell, cellIndex) => {
                    const align = table.align[cellIndex];
                    return (
                      <th
                        // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
                        key={cellIndex}
                        className={`px-2.5 py-1.5 font-semibold ${align ? tableAlignClass[align] : 'text-left'}`}
                      >
                        {renderInline(cell.tokens, ctx)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, rowIndex) => (
                  <tr
                    // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
                    key={rowIndex}
                    className={`border-b last:border-b-0 ${borderClass}`}
                  >
                    {row.map((cell, cellIndex) => {
                      const align = table.align[cellIndex];
                      return (
                        <td
                          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
                          key={cellIndex}
                          className={`px-2.5 py-1.5 ${align ? tableAlignClass[align] : 'text-left'}`}
                        >
                          {renderInline(cell.tokens, ctx)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case 'hr':
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <hr key={index} className="my-2.5 border-0 border-current/20 border-t" />
        );
      case 'html': {
        const raw = (token as Tokens.HTML).text.trim();
        if (!raw || htmlCommentPattern.test(raw)) return null;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: parsed AST order is immutable
          <p key={index} className="my-1.5 whitespace-pre-wrap break-all font-mono text-xs opacity-75">
            {raw}
          </p>
        );
      }
      default:
        return null;
    }
  });
}

/**
 * Renders a QQ bot Markdown message segment using GFM tokens and QQ extended image syntax (`#Wpx #Hpx`,
 * `cornerRadius`, `topSpace`, `bottomSpace`, `scheme`). Raw HTML is never executed or injected.
 */
export function MarkdownView({
  content,
  outgoing,
  transformText,
  imageIdPrefix,
  source,
}: {
  content: string;
  outgoing?: boolean;
  transformText?: TextTransform;
  /** Stable segment prefix (`${messageKey}:${segmentIndex}`) used to link inline images into the chat gallery. */
  imageIdPrefix?: string;
  /** Source chat and message context for `mqqapi://aio/inlinecmd` and `mqqapi://card/show_pslcard`. */
  source?: MarkdownSource;
}) {
  const openLink = useExternalLink();
  const actions = useChatActions();
  const { tokens, imageIndexMap } = useMemo(() => {
    const parsed = parseMarkdownTokens(content);
    return { tokens: parsed, imageIndexMap: indexImageTokens(parsed) };
  }, [content]);

  return (
    <div className="min-w-0 whitespace-normal wrap-anywhere">
      {renderBlocks(tokens, { outgoing, transformText, imageIdPrefix, imageIndexMap, openLink, actions, source })}
    </div>
  );
}
