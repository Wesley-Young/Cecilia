import type { MemberRole } from '@acidify/cecilia-core/model/contact';
import { parseMarkdownLinkTarget } from '@acidify/cecilia-core/model/markdown';
import type {
  ChatMessage,
  InlineKeyboard,
  InlineKeyboardButton,
  InlineKeyboardPermission,
} from '@acidify/cecilia-core/model/message';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import { AlertDialog, Button, Spinner, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { ExternalLink, ImagePlus } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';

import { useChatActions } from '@/components/ChatActions';
import { useExternalLink } from '@/components/ExternalLinkDialog';
import { core, errorMessage } from '@/lib/rpc';

const maxTrackedButtons = 2000;
const numericPattern = /^\d+$/;

const clickCounts = new Map<string, number>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;

function subscribeClickState(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getClickStateVersion() {
  return snapshotVersion;
}

function getButtonClickCount(stateKey: string) {
  return clickCounts.get(stateKey) ?? 0;
}

function recordButtonClick(stateKey: string) {
  const next = (clickCounts.get(stateKey) ?? 0) + 1;
  clickCounts.delete(stateKey);
  clickCounts.set(stateKey, next);
  while (clickCounts.size > maxTrackedButtons) {
    const oldest = clickCounts.keys().next().value;
    if (oldest === undefined) break;
    clickCounts.delete(oldest);
  }
  snapshotVersion += 1;
  for (const listener of listeners) listener();
}

function buttonStateKey(message: ChatMessage, button: InlineKeyboardButton, rowIndex: number, buttonIndex: number) {
  const messageScope = message.seq !== null ? `seq:${message.seq}` : `id:${message.id}`;
  const buttonScope = button.id || `${rowIndex}:${buttonIndex}`;
  return `${peerKey(message.peer)}:${messageScope}:${buttonScope}`;
}

function checkPermission(
  permission: InlineKeyboardPermission,
  peer: Peer,
  selfUin: number | undefined,
  selfRole: MemberRole | undefined,
  actionType: number,
): string | undefined {
  switch (permission.type) {
    case 0: {
      const allowed = permission.specifyUserIds.map((id) => id.trim()).filter(Boolean);
      if (allowed.length === 0 || selfUin === undefined) return undefined;
      // Only enforce locally when every entry is a plain QQ UIN; OpenID/TinyId lists are validated server-side.
      if (allowed.every((id) => numericPattern.test(id)) && !allowed.includes(String(selfUin))) {
        return '你没有此按钮的操作权限';
      }
      return undefined;
    }
    case 1:
      if (peer.scene === 'group' && selfRole === 'member') {
        return '仅群主和管理员可操作';
      }
      return undefined;
    case 2:
      return undefined;
    case 3:
      if (actionType !== 1 && permission.specifyRoleIds.length > 0) {
        return '暂不支持此身份组权限';
      }
      return undefined;
    default:
      return undefined;
  }
}

function buttonStyleClasses(style: number, disabled: boolean) {
  const disabledPart = disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer press-scale';
  switch (style) {
    case 1:
      return `border-accent/35 bg-accent-soft/60 text-accent-soft-foreground ${
        disabled ? '' : 'hover:bg-accent-soft'
      } ${disabledPart}`;
    case 3:
      return `border-danger/35 bg-surface text-danger ${disabled ? '' : 'hover:bg-danger/10'} ${disabledPart}`;
    case 4:
      return `border-transparent bg-accent text-accent-foreground focus-visible:ring-offset-1 focus-visible:ring-offset-background ${
        disabled ? '' : 'hover:bg-accent/90'
      } ${disabledPart}`;
    default:
      return `border-separator bg-surface text-foreground ${disabled ? '' : 'hover:bg-default-hover'} ${disabledPart}`;
  }
}

interface PendingModal {
  button: InlineKeyboardButton;
  stateKey: string;
}

/**
 * Interactive button grid rendered directly below a QQ bot message bubble.
 * Supports link jumps (`type = 0`), server callbacks (`type = 1`), and bot commands / image picker (`type = 2`),
 * along with permission checks, visited labels, click limits, and confirmation modals.
 */
export function InlineKeyboardView({
  keyboard,
  message,
  bot,
  interactive,
  online = true,
  selfUin,
  selfRole,
  className = '',
}: {
  keyboard: InlineKeyboard;
  message: ChatMessage;
  /** Bot sender metadata for automatically mentioning the bot on group command buttons. */
  bot?: { uin: number; name: string };
  /** False in static previews, multi-select mode, or while the message is being recalled. */
  interactive: boolean;
  online?: boolean;
  selfUin?: number;
  selfRole?: MemberRole;
  className?: string;
}) {
  useSyncExternalStore(subscribeClickState, getClickStateVersion);
  const openLink = useExternalLink();
  const actions = useChatActions();
  const clickMutation = useMutation(core.messages.clickInlineKeyboardButton.mutationOptions());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, setConfirming] = useState<PendingModal>();

  if (keyboard.rows.length === 0) return null;

  const setKeyPending = (key: string, pending: boolean) => {
    setPendingKeys((current) => {
      if (pending === current.has(key)) return current;
      const next = new Set(current);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const executeButton = (button: InlineKeyboardButton, stateKey: string) => {
    const { action } = button;

    if (action.type === 0) {
      const target = parseMarkdownLinkTarget(action.data);
      switch (target.kind) {
        case 'http':
          if (!openLink) {
            toast('当前窗口无法打开链接');
            return;
          }
          openLink(target.url);
          recordButtonClick(stateKey);
          return;
        case 'inlinecmd': {
          if (!actions?.invokeBotCommand) {
            toast('当前窗口无法执行该指令');
            return;
          }
          const ok = actions.invokeBotCommand({
            command: target.command,
            enter: target.enter,
            reply: target.reply,
            bot,
            message,
          });
          if (ok) recordButtonClick(stateKey);
          return;
        }
        case 'profile':
        case 'unsupported':
          toast(action.unsupportTips.trim() || '暂不支持该链接');
          return;
      }
    }

    if (action.type === 1) {
      if (!online) {
        toast.danger('离线中');
        return;
      }
      if (message.peer.scene === 'dataline' || message.seq === null) {
        toast(action.unsupportTips.trim() || '当前消息暂不支持按钮回调');
        return;
      }
      if (!button.id) {
        toast.danger('无效的按钮标识');
        return;
      }
      if (pendingKeys.has(stateKey)) return;
      setKeyPending(stateKey, true);
      clickMutation.mutate(
        {
          peer: { scene: message.peer.scene, uin: message.peer.uin },
          seq: message.seq,
          botAppId: keyboard.botAppId,
          buttonId: button.id,
          ...(action.data ? { callbackData: action.data } : {}),
        },
        {
          onSuccess: (result) => {
            const prompt = result.promptText.trim();
            if (result.status === 0) {
              recordButtonClick(stateKey);
              if (prompt) toast(prompt);
            } else {
              toast.danger(prompt || '按钮操作失败');
            }
          },
          onError: (error) => {
            toast.danger(errorMessage(error));
          },
          onSettled: () => {
            setKeyPending(stateKey, false);
          },
        },
      );
      return;
    }

    if (action.type === 2) {
      if (!actions?.invokeBotCommand) {
        toast('当前窗口无法执行该指令');
        return;
      }
      const ok = actions.invokeBotCommand({
        command: action.data,
        // Per QQ Bot spec, `anchor === 1` opens the image picker and ignores `enter`.
        enter: action.anchor === 1 ? false : action.enter,
        reply: action.isReply,
        anchor: action.anchor,
        bot,
        message,
      });
      if (ok) recordButtonClick(stateKey);
      return;
    }

    toast(action.unsupportTips.trim() || '暂不支持该按钮操作');
  };

  const handlePress = (button: InlineKeyboardButton, stateKey: string) => {
    if (!interactive || pendingKeys.has(stateKey)) return;
    const modal = button.action.modal;
    if (modal && (modal.content.trim() || modal.confirmText.trim() || modal.cancelText.trim())) {
      setConfirming({ button, stateKey });
      return;
    }
    executeButton(button, stateKey);
  };

  const confirmModal = () => {
    if (!confirming) return;
    const { button, stateKey } = confirming;
    setConfirming(undefined);
    executeButton(button, stateKey);
  };

  return (
    <>
      <div
        role="group"
        aria-label="消息操作按钮"
        onDoubleClick={(event) => event.stopPropagation()}
        className={`select-none flex flex-col gap-1.5 ${className}`}
      >
        {keyboard.rows.map((row, rowIndex) => (
          <div
            key={row.buttons.map((button, index) => button.id || `${rowIndex}:${index}`).join('|')}
            style={{ gridTemplateColumns: `repeat(${row.buttons.length}, minmax(0, 1fr))` }}
            className="grid gap-1.5"
          >
            {row.buttons.map((button, buttonIndex) => {
              const stateKey = buttonStateKey(message, button, rowIndex, buttonIndex);
              const clicks = getButtonClickCount(stateKey);
              const visited = clicks > 0;
              const pending = pendingKeys.has(stateKey);
              const limitReached = button.action.clickLimit > 0 && clicks >= button.action.clickLimit;
              const permissionError = interactive
                ? checkPermission(button.action.permission, message.peer, selfUin, selfRole, button.action.type)
                : undefined;
              const offlineBlocked =
                interactive &&
                !online &&
                (button.action.type === 1 ||
                  (button.action.type === 2 && button.action.enter && button.action.anchor !== 1));
              const disabledReason =
                permissionError ??
                (limitReached ? '已达到点击次数上限' : undefined) ??
                (offlineBlocked ? '离线中' : undefined);
              const disabled = !interactive || pending || disabledReason !== undefined;
              const displayLabel = (visited && button.visitedLabel.trim()) || button.label.trim() || '按钮';
              const tooltip = disabledReason ? `${displayLabel}（${disabledReason}）` : displayLabel;

              return (
                <button
                  key={button.id || `${rowIndex}:${buttonIndex}`}
                  type="button"
                  disabled={disabled}
                  title={tooltip}
                  aria-label={displayLabel}
                  aria-busy={pending || undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    handlePress(button, stateKey);
                  }}
                  className={`inline-flex h-8.5 min-w-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-[13px] font-medium shadow-xs outline-none transition-[background-color,border-color,color,opacity,transform] focus-visible:ring-2 focus-visible:ring-focus ${buttonStyleClasses(
                    button.style,
                    disabled,
                  )}`}
                >
                  <span className="truncate">{displayLabel}</span>
                  {pending ? (
                    <Spinner size="sm" className="shrink-0" />
                  ) : button.action.type === 0 ? (
                    <ExternalLink className="size-3 shrink-0 opacity-65" aria-hidden="true" />
                  ) : button.action.type === 2 && button.action.anchor === 1 ? (
                    <ImagePlus className="size-3 shrink-0 opacity-65" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <AlertDialog.Backdrop
        isOpen={confirming !== undefined}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined);
        }}
        className="app-no-drag"
      >
        <AlertDialog.Container>
          <AlertDialog.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
            <AlertDialog.Header>
              <AlertDialog.Heading>{confirming?.button.label.trim() || '确认操作'}</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed">
                {confirming?.button.action.modal?.content.trim() || '确定要执行此操作吗？'}
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button variant="secondary" onPress={() => setConfirming(undefined)}>
                {confirming?.button.action.modal?.cancelText.trim() || '取消'}
              </Button>
              <Button variant={confirming?.button.style === 3 ? 'danger' : 'primary'} onPress={confirmModal}>
                {confirming?.button.action.modal?.confirmText.trim() || '确认'}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  );
}
