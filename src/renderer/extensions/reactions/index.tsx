import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { reactionKey } from '@acidify/cecilia-core/model/reaction';
import { toast } from '@heroui/react';
import { useMemo, useRef, useState } from 'react';

import ReactionBar, { QuickReactionStrip } from '@/components/ReactionBar';
import ReactionPicker from '@/components/ReactionPicker';
import { recordRecentReaction } from '@/lib/emoji-reactions';
import type { RendererExtensionContext, RendererExtensionDefinition } from '@/lib/extensions/types';
import { errorMessage } from '@/lib/rpc';

function canReactTo(message: ChatMessage, online: boolean): boolean {
  return online && message.peer.scene === 'group' && message.seq !== null && message.status === 'sent';
}

function MessageReactionsSlot({
  ext,
  message,
  outgoing,
  selecting,
  recalling,
  resolveSenderName,
}: {
  ext: RendererExtensionContext;
  message: ChatMessage;
  outgoing: boolean;
  selecting: boolean;
  recalling: boolean;
  resolveSenderName?: (uin: number) => string | undefined;
}) {
  const { online } = ext.account.useAccount();
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addedReactionKeys = useMemo(
    () => new Set(message.reactions.filter((item) => item.isAdded).map((item) => reactionKey(item.code, item.type))),
    [message.reactions],
  );

  if (message.peer.scene !== 'group' || message.reactions.length === 0) return null;

  const canReact = !selecting && !recalling && canReactTo(message, online);

  const toggle = (code: string, type: number, isAdd: boolean) => {
    if (!canReact || message.seq === null) return;
    if (isAdd) recordRecentReaction(code, type);
    void ext.chat.toggleReaction(message.peer, message.seq, code, type, isAdd).catch((error: unknown) => {
      toast.danger(errorMessage(error));
    });
  };

  const pickReaction = (code: string, type: number) => {
    const isAdded = addedReactionKeys.has(reactionKey(code, type));
    toggle(code, type, !isAdded);
  };

  return (
    <>
      <ReactionBar
        peer={message.peer}
        seq={message.seq}
        reactions={message.reactions}
        outgoing={outgoing}
        canReact={canReact}
        addButtonRef={addButtonRef}
        resolveSenderName={resolveSenderName}
        onToggle={toggle}
        onOpenPicker={() => setPickerOpen(true)}
      />
      {canReact && pickerOpen && (
        <ReactionPicker
          open
          onOpenChange={(open) => {
            if (!open) setPickerOpen(false);
          }}
          triggerRef={addButtonRef}
          placement={outgoing ? 'top end' : 'top start'}
          addedKeys={addedReactionKeys}
          onSelect={pickReaction}
        />
      )}
    </>
  );
}

function QuickReactionHeaderSlot({
  ext,
  message,
  at,
  onClose,
}: {
  ext: RendererExtensionContext;
  message: ChatMessage;
  at: { x: number; y: number };
  onClose: () => void;
}) {
  const addedReactionKeys = useMemo(
    () => new Set(message.reactions.filter((item) => item.isAdded).map((item) => reactionKey(item.code, item.type))),
    [message.reactions],
  );

  const pickReaction = (code: string, type: number) => {
    if (message.seq === null) return;
    const isAdded = addedReactionKeys.has(reactionKey(code, type));
    if (!isAdded) recordRecentReaction(code, type);
    void ext.chat.toggleReaction(message.peer, message.seq, code, type, !isAdded).catch((error: unknown) => {
      toast.danger(errorMessage(error));
    });
  };

  const openMorePicker = (point: { x: number; y: number }) => {
    ext.overlays.open('reaction-picker', ({ close }) => (
      <ReactionPicker
        open
        at={point}
        addedKeys={addedReactionKeys}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        onSelect={pickReaction}
      />
    ));
  };

  return (
    <QuickReactionStrip
      menu={{
        addedKeys: addedReactionKeys,
        onReact: pickReaction,
        onOpenMore: openMorePicker,
      }}
      at={at}
      onClose={onClose}
    />
  );
}

export const reactionsEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.reactions,
  activate(ctx) {
    ctx.slots.register('message.below', {
      id: 'reactions',
      priority: -10,
      when: ({ message }) => message !== undefined && message.peer.scene === 'group' && message.reactions.length > 0,
      render: ({ message, outgoing, selecting, recalling, resolveSenderName }) =>
        message ? (
          <MessageReactionsSlot
            ext={ctx}
            message={message}
            outgoing={outgoing ?? false}
            selecting={selecting ?? false}
            recalling={recalling ?? false}
            resolveSenderName={resolveSenderName}
          />
        ) : null,
    });

    ctx.slots.register('context-menu.message-header', {
      id: 'quick-reactions',
      when: ({ message }) => canReactTo(message, ctx.account.isOnline()),
      render: ({ message, at, onClose }) => (
        <QuickReactionHeaderSlot ext={ctx} message={message} at={at} onClose={onClose} />
      ),
    });
  },
};
