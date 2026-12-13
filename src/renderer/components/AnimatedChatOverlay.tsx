import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { ChatActionsContext } from '@/components/ChatActions';
import { useActiveChatSession } from '@/lib/extensions/chat-session';

const modalExitDelayMs = 220;

/** Keeps a HeroUI modal mounted while its close transition plays, and forwards the active chat's `ChatActionsContext`. */
export function AnimatedChatOverlay({
  close,
  children,
}: {
  close: () => void;
  children: (props: { isOpen: boolean; onClose: () => void }) => ReactNode;
}) {
  const session = useActiveChatSession();
  const [isOpen, setIsOpen] = useState(true);

  const onClose = useCallback(() => {
    setIsOpen(false);
  }, []);

  useEffect(() => {
    if (isOpen) return;
    const timer = setTimeout(close, modalExitDelayMs);
    return () => clearTimeout(timer);
  }, [close, isOpen]);

  const content = children({ isOpen, onClose });
  return session ? <ChatActionsContext value={session.actions}>{content}</ChatActionsContext> : content;
}
