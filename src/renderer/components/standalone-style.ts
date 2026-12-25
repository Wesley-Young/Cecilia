import type { MessageStatus } from '@acidify/cecilia-core/model/message';

const corners = {
  in: {
    end: 'rounded-tl-(--bubble-tail-radius)',
    joined: 'rounded-tl-(--bubble-tail-radius) rounded-bl-(--bubble-tail-radius)',
  },
  out: {
    end: 'rounded-tr-(--bubble-tail-radius)',
    joined: 'rounded-tr-(--bubble-tail-radius) rounded-br-(--bubble-tail-radius)',
  },
} as const;

export interface StandaloneVisualClasses {
  cornerClassName: string;
  dimClassName: string;
  mediaClassName: string;
  cardClassName: string;
}

/** Computes Cecilia's standard bubble corner, dimming, media, and card classes from semantic message state. */
export function standaloneVisualClasses(input: {
  outgoing: boolean;
  grouped: boolean;
  status?: MessageStatus;
  recalling?: boolean;
  inForward?: boolean;
}): StandaloneVisualClasses {
  if (input.inForward) {
    const cornerClassName = corners.in[input.grouped ? 'joined' : 'end'];
    return {
      cornerClassName,
      dimClassName: '',
      mediaClassName: `rounded-(--bubble-radius) ${cornerClassName}`,
      cardClassName: `rounded-(--bubble-radius) shadow-xs ${cornerClassName}`,
    };
  }
  const cornerClassName = corners[input.outgoing ? 'out' : 'in'][input.grouped ? 'joined' : 'end'];
  const dimClassName = input.recalling
    ? 'opacity-50 transition-opacity'
    : input.status === 'sending'
      ? 'opacity-70 transition-opacity'
      : 'transition-opacity';
  return {
    cornerClassName,
    dimClassName,
    mediaClassName: `rounded-(--bubble-radius) ${cornerClassName} ${dimClassName}`,
    cardClassName: `rounded-(--bubble-radius) shadow-xs ${cornerClassName} ${dimClassName}`,
  };
}
