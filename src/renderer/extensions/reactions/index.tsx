import { useMemo, useRef, useState } from 'react';

import { essentialExtensionIds } from '#core/model/extension.ts';
import type { ChatMessage } from '#core/model/message.ts';
import { reactionKey } from '#core/model/reaction.ts';
import ReactionBar, { QuickReactionStrip } from '@/components/ReactionBar';
import ReactionPicker from '@/components/ReactionPicker';
import { recordRecentReaction } from '@/lib/emoji-reactions';
import type { RendererExtensionContext, RendererExtensionDefinition } from '@/lib/extensions/types';

function MessageReactionsSlot({
  message,
  outgoing,
  selecting,
  resolveSenderName,
  onToggleReaction,
}: {
  message: ChatMessage;
  outgoing: boolean;
  selecting: boolean;
  resolveSenderName?: (uin: number) => string | undefined;
  onToggleReaction?: (code: string, type: number, isAdd: boolean) => void;
}) {
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const addedReactionKeys = useMemo(
    () => new Set(message.reactions.filter((item) => item.isAdded).map((item) => reactionKey(item.code, item.type))),
    [message.reactions],
  );

  if (message.peer.scene !== 'group' || message.reactions.length === 0) return null;

  const pickReaction = (code: string, type: number) => {
    if (!onToggleReaction) return;
    const isAdded = addedReactionKeys.has(reactionKey(code, type));
    if (!isAdded) recordRecentReaction(code, type);
    onToggleReaction(code, type, !isAdded);
  };

  return (
    <>
      <ReactionBar
        peer={message.peer}
        seq={message.seq}
        reactions={message.reactions}
        outgoing={outgoing}
        canReact={!selecting && onToggleReaction !== undefined}
        addButtonRef={addButtonRef}
        resolveSenderName={resolveSenderName}
        onToggle={(code, type, isAdd) => {
          if (isAdd) recordRecentReaction(code, type);
          onToggleReaction?.(code, type, isAdd);
        }}
        onOpenPicker={() => setPickerOpen(true)}
      />
      {!selecting && pickerOpen && onToggleReaction && (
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
  onToggleReaction,
}: {
  ext: RendererExtensionContext;
  message: ChatMessage;
  at: { x: number; y: number };
  onClose: () => void;
  onToggleReaction: (code: string, type: number, isAdd: boolean) => void;
}) {
  const addedReactionKeys = useMemo(
    () => new Set(message.reactions.filter((item) => item.isAdded).map((item) => reactionKey(item.code, item.type))),
    [message.reactions],
  );

  const pickReaction = (code: string, type: number) => {
    const isAdded = addedReactionKeys.has(reactionKey(code, type));
    if (!isAdded) recordRecentReaction(code, type);
    onToggleReaction(code, type, !isAdded);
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
      render: ({ message, outgoing, selecting, resolveSenderName, onToggleReaction }) =>
        message ? (
          <MessageReactionsSlot
            message={message}
            outgoing={outgoing ?? false}
            selecting={selecting ?? false}
            resolveSenderName={resolveSenderName}
            onToggleReaction={onToggleReaction}
          />
        ) : null,
    });

    ctx.slots.register('context-menu.message-header', {
      id: 'quick-reactions',
      when: ({ message, onToggleReaction }) => message.peer.scene === 'group' && onToggleReaction !== undefined,
      render: ({ message, at, onClose, onToggleReaction }) =>
        onToggleReaction ? (
          <QuickReactionHeaderSlot
            ext={ctx}
            message={message}
            at={at}
            onClose={onClose}
            onToggleReaction={onToggleReaction}
          />
        ) : null,
    });
  },
};
