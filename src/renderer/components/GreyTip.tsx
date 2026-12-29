import type { Peer } from '@acidify/cecilia-core/model/peer';
import { createContext, type ReactNode, useContext } from 'react';

import Flash from '@/components/Flash';
import PersonButton from '@/components/PersonButton';

interface Props {
  children: ReactNode;
  /** Just jumped to, such as from a reply: it flashes once. */
  highlighted?: boolean;
  className?: string;
}

/** When true, participant names inside grey-tip notices render as static labels instead of interactive profile triggers. */
export const GreyTipStaticContext = createContext(false);

const greyTipPersonClass =
  'min-w-0 max-w-40 truncate rounded-sm font-medium text-foreground/75 no-underline transition-colors hover:text-foreground';

/** Renders a participant inside a grey-tip notice: clickable when `uin` is known, plain text for '你' / '自己' / '有人' or static previews. */
export function GreyTipPerson({ chat, uin, name }: { chat: Peer; uin: number | null; name: string }) {
  const isStatic = useContext(GreyTipStaticContext);
  if (uin === null) return <span className="shrink-0">{name}</span>;
  if (isStatic) {
    return (
      <span title={name} className="min-w-0 max-w-40 truncate font-medium text-foreground/75">
        {name}
      </span>
    );
  }
  return (
    <PersonButton chat={chat} uin={uin} name={name} title={name} placement="bottom" className={greyTipPersonClass}>
      {name}
    </PersonButton>
  );
}

/** A centred grey line in the conversation that is not a message itself, such as a recall notice. */
export default function GreyTip({ children, highlighted = false, className = '' }: Props) {
  return (
    <div className={`relative isolate px-5 py-3.5 text-center text-muted text-xs ${className}`}>
      {/* 2px past the text on each side. */}
      {highlighted && <Flash className="inset-y-2" />}
      {children}
    </div>
  );
}
