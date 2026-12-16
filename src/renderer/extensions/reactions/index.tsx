import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { type MessageReaction, reactionKey } from '@acidify/cecilia-core/model/reaction';
import { toast } from '@heroui/react';
import { type TransitionEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import ReactionBar, { QuickReactionStrip } from '@/components/ReactionBar';
import ReactionPicker from '@/components/ReactionPicker';
import { recordRecentReaction } from '@/lib/emoji-reactions';
import type { RendererExtensionContext, RendererExtensionDefinition } from '@/lib/extensions/types';
import { errorMessage } from '@/lib/rpc';

function canReactTo(message: ChatMessage, online: boolean): boolean {
  return online && message.peer.scene === 'group' && message.seq !== null && message.status === 'sent';
}

/** Fallback timeout matching `.collapsible-row` exit duration (150ms) in case `transitionend` does not fire. */
const collapseFallbackMs = 200;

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
  const rowRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const hasReactions = message.reactions.length > 0;
  const [shownReactions, setShownReactions] = useState<readonly MessageReaction[]>(() =>
    hasReactions ? message.reactions : [],
  );
  // Messages that already carry reactions on mount start open without replaying an entrance animation.
  const [open, setOpen] = useState(hasReactions);
  const [animateInitial, setAnimateInitial] = useState(!hasReactions);
  const [barGeneration, setBarGeneration] = useState(0);

  if (hasReactions && shownReactions !== message.reactions) {
    setShownReactions(message.reactions);
  }
  if (!hasReactions && open) {
    setOpen(false);
    setAnimateInitial(true);
  }

  useLayoutEffect(() => {
    if (!hasReactions || open) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setOpen(true);
      return;
    }
    // Commit the collapsed `0fr` box before opening on the next frame so the first reaction expands smoothly.
    rowRef.current?.getBoundingClientRect();
    const raf = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(raf);
  }, [hasReactions, open]);

  useEffect(() => {
    if (hasReactions) return;
    if (pickerOpen) setPickerOpen(false);
    if (shownReactions.length === 0) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShownReactions([]);
      setBarGeneration((value) => value + 1);
      return;
    }
    const timer = setTimeout(() => {
      setShownReactions([]);
      setBarGeneration((value) => value + 1);
    }, collapseFallbackMs);
    return () => clearTimeout(timer);
  }, [hasReactions, pickerOpen, shownReactions.length]);

  const addedReactionKeys = useMemo(
    () => new Set(message.reactions.filter((item) => item.isAdded).map((item) => reactionKey(item.code, item.type))),
    [message.reactions],
  );

  if (message.peer.scene !== 'group' || shownReactions.length === 0) return null;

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

  const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (event.target !== rowRef.current || event.propertyName !== 'grid-template-rows') return;
    if (!hasReactions) {
      setShownReactions([]);
      setBarGeneration((value) => value + 1);
    }
  };

  return (
    <div
      ref={rowRef}
      inert={!open}
      data-open={open}
      onTransitionEnd={handleTransitionEnd}
      className="collapsible-row max-w-full"
    >
      <div className="collapsible-row__inner">
        <div className="pt-1.5 pb-0.5">
          <ReactionBar
            key={barGeneration}
            peer={message.peer}
            seq={message.seq}
            reactions={shownReactions}
            outgoing={outgoing}
            canReact={canReact}
            addButtonRef={addButtonRef}
            resolveSenderName={resolveSenderName}
            onToggle={toggle}
            onOpenPicker={() => setPickerOpen(true)}
            animateInitial={animateInitial}
          />
        </div>
      </div>
      {canReact && open && pickerOpen && (
        <ReactionPicker
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setPickerOpen(false);
          }}
          triggerRef={addButtonRef}
          placement={outgoing ? 'top end' : 'top start'}
          addedKeys={addedReactionKeys}
          onSelect={pickReaction}
        />
      )}
    </div>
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
      when: ({ message }) => message !== undefined && message.peer.scene === 'group',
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
