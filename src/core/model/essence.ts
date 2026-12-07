/** One content segment inside a group essence message as returned by QQ's digest API. */
export type EssenceSegment =
  | { type: 'text'; text: string }
  | { type: 'face'; faceId: number; summary: string }
  | { type: 'image'; url: string }
  | { type: 'video'; thumbnailUrl: string };

/** One message pinned to a group's essence (精华) collection. */
export interface GroupEssenceMessage {
  groupUin: number;
  seq: number;
  /** Unix time in seconds when the original message was sent; 0 when unknown. */
  messageTime: number;
  senderUin: number;
  senderName: string;
  operatorUin: number;
  operatorName: string;
  /** Unix time in seconds when the message was marked as essence; 0 when unknown. */
  operationTime: number;
  segments: EssenceSegment[];
}

/** One page of a group's essence messages. */
export interface GroupEssencePage {
  messages: GroupEssenceMessage[];
  isEnd: boolean;
}
