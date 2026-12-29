import { Avatar, Button, Spinner, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { ChevronRight, Mail, MailOpen, Paperclip } from 'lucide-react';
import { useEffect } from 'react';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import { listTime, messageTime } from '@/lib/format';
import { hasCustomWindowControls } from '@/lib/preferences';
import { type CoreOutputs, core, errorMessage } from '@/lib/rpc';

export type MailSummary = CoreOutputs['messages']['mailSummary'];

export function MailRow({ summary, active, onOpen }: { summary: MailSummary; active: boolean; onOpen: () => void }) {
  const { subject, time, unread } = summary;
  const muted = active ? 'opacity-80' : 'text-muted';
  return (
    <div role="listitem" data-peer="mail" className="px-3 pb-0.5">
      <button
        type="button"
        onClick={onOpen}
        aria-pressed={active}
        className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${active ? 'bg-accent text-accent-foreground' : 'hover:bg-default-hover'}`}
      >
        <Avatar size="md" color="accent" variant="soft" className="shrink-0">
          <Avatar.Fallback className={active ? 'bg-accent-foreground/15 text-accent-foreground' : undefined}>
            <Mail className="size-5" />
          </Avatar.Fallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium text-sm">QQ 邮箱</span>
            <span className={`ml-auto shrink-0 text-xs tabular-nums ${muted}`}>{listTime(time)}</span>
          </div>
          <div className="flex h-5 items-center gap-2">
            <span className={`truncate text-xs ${muted}`}>{time ? subject.trim() || '（无主题）' : '暂无邮件'}</span>
            {unread > 0 && (
              <span
                className={`ml-auto min-w-5 shrink-0 rounded-full px-1.5 text-center font-medium text-[11px] leading-5 tabular-nums ${active ? 'bg-accent-foreground text-accent' : 'bg-danger text-danger-foreground'}`}
              >
                {unread}
              </span>
            )}
          </div>
        </div>
      </button>
    </div>
  );
}

export function MailPane({ focused, unread }: { focused: boolean; unread: number }) {
  const openLink = useExternalLink();
  const openInbox = () => openLink?.('https://mail.qq.com/');
  const openMail = (id: string) =>
    openLink?.(
      `https://wx.mail.qq.com/login/login?auth_type=3&qq_target=clientreadmail&return_target=9&mailid=${encodeURIComponent(id)}&_wv=7`,
    );
  const history = useInfiniteQuery(
    core.messages.mailHistory.infiniteQueryOptions({}, { getNextPageParam: (page) => page.nextCursor }),
  );
  const { mutate: markRead } = useMutation(
    core.messages.markMailRead.mutationOptions({ onError: (error) => toast.danger(errorMessage(error)) }),
  );
  const items = history.data?.pages.flatMap((page) => page.items);
  const latest = items?.[0]?.id;
  const retry = history.isFetchNextPageError ? history.fetchNextPage : history.refetch;
  useEffect(() => {
    if (focused && unread && latest) markRead(latest);
  }, [focused, unread, latest, markRead]);

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <header
        className={`app-drag flex h-14 shrink-0 items-center justify-between gap-2 border-separator border-b pl-5 ${hasCustomWindowControls ? 'pr-[152px]' : 'pr-5'}`}
      >
        <h2 className="truncate font-semibold">QQ 邮箱</h2>
        <Button className="app-no-drag shrink-0" size="sm" variant="ghost" onPress={openInbox}>
          打开邮箱
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col-reverse items-center gap-4 overflow-y-auto p-5">
        {items?.map((mail) => (
          <article
            key={mail.id}
            className="w-full max-w-xl shrink-0 select-text rounded-2xl bg-bubble-in p-4 shadow-xs"
          >
            <div className="flex items-center gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-soft-foreground">
                <MailOpen className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-sm">{mail.name || mail.sender || '未知发件人'}</div>
                {mail.name && mail.sender && (
                  <div className="truncate font-mono text-muted text-xs" title={mail.sender}>
                    {mail.sender}
                  </div>
                )}
              </div>
              <time
                className="shrink-0 text-muted text-xs tabular-nums"
                title={new Date(mail.time * 1000).toLocaleString()}
              >
                {messageTime(mail.time)}
              </time>
            </div>
            <h3 className="mt-4 wrap-anywhere font-semibold">{mail.subject.trim() || '（无主题）'}</h3>
            {mail.preview && (
              <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-muted text-sm leading-relaxed">
                {mail.preview}
              </p>
            )}
            <div className="mt-3 flex items-center gap-1 border-separator border-t pt-2">
              {mail.attachments !== null && (
                <span className="flex items-center gap-1 text-muted text-xs tabular-nums">
                  <Paperclip className="size-3.5" />
                  {mail.attachments} 个附件
                </span>
              )}
              <Button className="ml-auto" size="sm" variant="ghost" onPress={() => openMail(mail.mailId)}>
                查看全文
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </article>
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
    </section>
  );
}
