import { fallbackMailReadUrl, type MailItem, normalizeMailReadUrl } from '@acidify/cecilia-core/model/mail';
import { AlertDialog, Avatar, Button, Dropdown, Spinner, Tooltip, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { ArrowUpRight, CheckCheck, Copy, Mail, MailOpen, RefreshCw, Trash2 } from 'lucide-react';
import { type MouseEvent, useEffect, useState } from 'react';

import { ContextMenu, ContextMenuItem, type MenuPosition } from '@/components/ContextMenu';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import Flash from '@/components/Flash';
import { useIncreaseCount } from '@/components/useIncreaseCount';
import { listTime, messageTime } from '@/lib/format';
import { hasCustomWindowControls } from '@/lib/preferences';
import { type CoreOutputs, core, errorMessage } from '@/lib/rpc';

export type MailSummary = CoreOutputs['mail']['summary'];

const mailInboxUrl = 'https://mail.qq.com/';

function resolveMailUrl(mail: Pick<MailItem, 'mailId' | 'readUrl'>) {
  return normalizeMailReadUrl(mail.readUrl) || fallbackMailReadUrl(mail.mailId);
}

export function MailRow({
  summary,
  active,
  highlighted = false,
  highlightSeq = 0,
  online,
  onOpen,
  onOpenInbox,
  onSync,
  onMarkRead,
}: {
  summary: MailSummary;
  active: boolean;
  highlighted?: boolean;
  highlightSeq?: number;
  online: boolean;
  onOpen: () => void;
  onOpenInbox: () => void;
  onSync: () => void;
  onMarkRead: () => void;
}) {
  const { subject, time, unread } = summary;
  const unreadIncreases = useIncreaseCount(unread);
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const muted = active ? 'opacity-80' : 'text-muted';

  const onContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  return (
    <div role="listitem" data-peer="mail" className="px-3 pb-0.5">
      <div className="relative isolate">
        {highlighted && !active && <Flash key={highlightSeq} className="inset-y-0 rounded-xl" />}
        <button
          type="button"
          onClick={onOpen}
          onContextMenu={onContextMenu}
          aria-pressed={active}
          className={`relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${active ? 'bg-accent text-accent-foreground' : 'hover:bg-default-hover'}`}
        >
          {highlighted && active && (
            <span
              key={highlightSeq}
              aria-hidden
              className="pointer-events-none absolute inset-0 animate-flash rounded-xl bg-accent-foreground/25"
            />
          )}
          <Avatar size="md" color="accent" variant="soft" className="shrink-0">
            <Avatar.Fallback className={active ? 'bg-accent-foreground/15 text-accent-foreground' : undefined}>
              <Mail className="size-5" aria-hidden="true" />
            </Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="truncate font-item text-sm">QQ 邮箱</span>
              <span className={`ml-auto shrink-0 text-xs tabular-nums ${muted}`}>{listTime(time)}</span>
            </div>
            <div className="flex h-5 items-center gap-2">
              <span className={`truncate text-xs ${muted}`}>{time ? subject.trim() || '（无主题）' : '暂无邮件'}</span>
              {unread > 0 && (
                <span
                  key={unreadIncreases}
                  className={`ml-auto min-w-5 ${unreadIncreases > 0 ? 'motion-safe:animate-pop' : ''} shrink-0 rounded-full px-1.5 text-center font-medium text-[11px] leading-5 tabular-nums ${active ? 'bg-accent-foreground text-accent' : 'bg-accent text-accent-foreground'}`}
                >
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </div>
          </div>
        </button>
        {menuAt && (
          <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
            <Dropdown.Menu
              aria-label="QQ 邮箱操作"
              autoFocus="first"
              disabledKeys={online ? undefined : ['sync']}
              className="gap-0.5"
              onAction={(key) => {
                setMenuAt(undefined);
                if (key === 'sync') onSync();
                else if (key === 'mark-read') onMarkRead();
                else if (key === 'open-inbox') onOpenInbox();
              }}
            >
              <ContextMenuItem id="sync" icon={<RefreshCw className="size-3.5" />} label="刷新邮件" />
              {unread > 0 && (
                <ContextMenuItem id="mark-read" icon={<CheckCheck className="size-3.5" />} label="标为已读" />
              )}
              <ContextMenuItem id="open-inbox" icon={<ArrowUpRight className="size-3.5" />} label="打开邮箱" />
            </Dropdown.Menu>
          </ContextMenu>
        )}
      </div>
    </div>
  );
}

export function MailPane({ focused, unread, online }: { focused: boolean; unread: number; online: boolean }) {
  const openLink = useExternalLink();
  const [menuState, setMenuState] = useState<{ at: MenuPosition; mail: MailItem }>();
  const [deleteTarget, setDeleteTarget] = useState<MailItem>();

  const openInbox = () => openLink?.(mailInboxUrl);
  const openMail = (mail: MailItem) => openLink?.(resolveMailUrl(mail));

  const history = useInfiniteQuery(
    core.mail.history.infiniteQueryOptions({}, { getNextPageParam: (page) => page.nextCursor }),
  );
  const { mutate: markRead } = useMutation(
    core.mail.markRead.mutationOptions({ onError: (error) => toast.danger(errorMessage(error)) }),
  );
  const syncMutation = useMutation(
    core.mail.sync.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const deleteMutation = useMutation(
    core.mail.delete.mutationOptions({
      onSuccess: () => setDeleteTarget(undefined),
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const items = history.data?.pages.flatMap((page) => page.items);
  const latest = items?.[0];
  const retry = history.isFetchNextPageError ? history.fetchNextPage : history.refetch;

  useEffect(() => {
    if (!focused || !unread || !latest) return;
    markRead({ through: { time: latest.time, id: latest.id } });
  }, [focused, unread, latest, markRead]);

  const copySubject = (subject: string) => {
    void navigator.clipboard.writeText(subject).then(
      () => toast('已复制邮件主题'),
      () => toast.danger('复制失败'),
    );
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <header
        className={`app-drag flex h-14 shrink-0 items-center justify-between gap-2 border-separator border-b pl-5 ${hasCustomWindowControls ? 'pr-[152px]' : 'pr-5'}`}
      >
        <h2 className="truncate font-semibold">QQ 邮箱</h2>
        <div className="app-no-drag flex shrink-0 items-center gap-1.5">
          <Tooltip delay={400}>
            <Tooltip.Trigger>
              <Button
                className="app-no-drag"
                size="sm"
                variant="ghost"
                isIconOnly
                aria-label="刷新邮件"
                isDisabled={!online || syncMutation.isPending}
                onPress={() => syncMutation.mutate()}
              >
                <RefreshCw className={`size-4 ${syncMutation.isPending ? 'animate-spin' : ''}`} />
              </Button>
            </Tooltip.Trigger>
            <Tooltip.Content>刷新邮件</Tooltip.Content>
          </Tooltip>
          <Button className="app-no-drag shrink-0" size="sm" variant="ghost" onPress={openInbox}>
            打开邮箱
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col-reverse items-center gap-4 overflow-y-auto p-5">
        {items?.map((mail) => (
          <button
            type="button"
            key={mail.id}
            onClick={() => openMail(mail)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenuState({ at: { x: event.clientX, y: event.clientY }, mail });
            }}
            className="w-full max-w-xl shrink-0 cursor-pointer rounded-2xl bg-bubble-in p-4 text-left shadow-xs outline-none hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus"
          >
            <span className="flex items-center gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-soft-foreground">
                <MailOpen className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-sm">{mail.name || mail.sender || '未知发件人'}</span>
                {mail.name && mail.sender && (
                  <span className="block truncate font-mono text-muted text-xs" title={mail.sender}>
                    {mail.sender}
                  </span>
                )}
              </span>
              <time
                dateTime={new Date(mail.time * 1000).toISOString()}
                className="shrink-0 text-muted text-xs tabular-nums"
                title={new Date(mail.time * 1000).toLocaleString()}
              >
                {messageTime(mail.time)}
              </time>
            </span>
            <span className="mt-4 block wrap-anywhere font-semibold">{mail.subject.trim() || '（无主题）'}</span>
            {mail.preview && (
              <span className="mt-1.5 block whitespace-pre-wrap wrap-anywhere text-muted text-sm leading-relaxed">
                {mail.preview}
              </span>
            )}
          </button>
        ))}
        {history.isPending ? (
          <Spinner className="my-auto" />
        ) : history.isError ? (
          <div className="my-auto flex flex-col items-center gap-2">
            <p className="text-danger text-sm">{errorMessage(history.error)}</p>
            <Button size="sm" variant="secondary" onPress={() => void retry()}>
              重试
            </Button>
          </div>
        ) : !latest ? (
          <p className="my-auto text-muted text-sm">暂无邮件</p>
        ) : history.hasNextPage ? (
          <Button
            size="sm"
            className="shrink-0"
            variant="ghost"
            isDisabled={history.isFetchingNextPage}
            onPress={() => void history.fetchNextPage()}
          >
            查看更早的邮件
          </Button>
        ) : null}
      </div>
      {menuState && (
        <ContextMenu at={menuState.at} onClose={() => setMenuState(undefined)}>
          <Dropdown.Menu
            aria-label="邮件操作"
            autoFocus="first"
            disabledKeys={online ? undefined : ['delete']}
            className="gap-0.5"
            onAction={(key) => {
              const target = menuState.mail;
              setMenuState(undefined);
              if (key === 'open') openMail(target);
              else if (key === 'copy-subject') copySubject(target.subject.trim());
              else if (key === 'delete') setDeleteTarget(target);
            }}
          >
            <ContextMenuItem id="open" icon={<ArrowUpRight className="size-3.5" />} label="打开邮件" />
            {menuState.mail.subject.trim() !== '' && (
              <ContextMenuItem id="copy-subject" icon={<Copy className="size-3.5" />} label="复制主题" />
            )}
            <ContextMenuItem id="delete" variant="danger" icon={<Trash2 className="size-3.5" />} label="删除邮件" />
          </Dropdown.Menu>
        </ContextMenu>
      )}
      <AlertDialog.Backdrop
        isOpen={deleteTarget !== undefined}
        onOpenChange={(open) => {
          if (!open && !deleteMutation.isPending) setDeleteTarget(undefined);
        }}
        isDismissable={!deleteMutation.isPending}
        isKeyboardDismissDisabled={deleteMutation.isPending}
        className="app-no-drag"
      >
        <AlertDialog.Container>
          <AlertDialog.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger">
                <Trash2 className="size-5" aria-hidden="true" />
              </AlertDialog.Icon>
              <AlertDialog.Heading>确认删除这封邮件？</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>邮件将移至 QQ 邮箱回收站并从列表移除。</p>
              {deleteTarget && (
                <p className="mt-2 truncate font-medium text-foreground text-sm">
                  {deleteTarget.subject.trim() || '（无主题）'}
                </p>
              )}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button
                variant="secondary"
                isDisabled={deleteMutation.isPending}
                onPress={() => setDeleteTarget(undefined)}
              >
                取消
              </Button>
              <Button
                variant="danger"
                isDisabled={deleteMutation.isPending}
                onPress={() => {
                  if (deleteTarget) deleteMutation.mutate({ mailId: deleteTarget.mailId });
                }}
              >
                删除
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </section>
  );
}
