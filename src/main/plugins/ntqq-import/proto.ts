import { type InferProtoModel, ProtoField, ProtoMessage } from '@saltify/typeproto';

/**
 * 1024-byte `QQ_NT DB` file header protobuf payload (starts at file offset `0x2C`, length at `0x28` LE32).
 */
export const NtDbExtHeader = ProtoMessage.of({
  psKey: ProtoField(2, 'bytes', 'optional'),
  version: ProtoField(3, 'string', 'optional'),
  hmacAlgorithm: ProtoField(4, 'string', 'optional'),
  createTime: ProtoField(5, 'uint64', 'optional'),
});

/** Key-value parameter pair embedded inside JsonGrayTip (`elementType = 8`, `subType = 17`, field `48217`). */
export const NtGrayTipKv = ProtoMessage.of({
  key: ProtoField(1005, 'string', 'optional'),
  value: ProtoField(1006, 'string', 'optional'),
});

const ntBaseElementFields = {
  elementId: ProtoField(45001, 'uint64'),
  elementType: ProtoField(45002, 'uint32'),
  elementSubType: ProtoField(45003, 'uint32', 'optional'),
  senderUid: ProtoField(40020, 'string', 'optional'),
  // Text / Mention (type 1)
  text: ProtoField(45101, 'string', 'optional'),
  atType: ProtoField(45102, 'uint32', 'optional'),
  atUin: ProtoField(45103, 'uint64', 'optional'),
  atNtUid: ProtoField(45105, 'string', 'optional'),
  // Shared media fields (Pic=2, File=3, Ptt=4, Video=5)
  fileName: ProtoField(45402, 'string', 'optional'),
  fileSize: ProtoField(45405, 'uint64', 'optional'),
  fileMd5: ProtoField(45406, 'bytes', 'optional'),
  fileSha1: ProtoField(45408, 'bytes', 'optional'),
  width: ProtoField(45411, 'uint32', 'optional'),
  height: ProtoField(45412, 'uint32', 'optional'),
  videoDurationMs: ProtoField(45415, 'uint32', 'optional'),
  thumbFileName: ProtoField(45422, 'string', 'optional'),
  fileUuid: ProtoField(45503, 'string', 'optional'),
  thumbFileUuid: ProtoField(45510, 'string', 'optional'),
  picLocalPath: ProtoField(45812, 'string', 'optional'),
  picSummary: ProtoField(45815, 'string', 'optional'),
  pttDurationSec: ProtoField(45906, 'uint32', 'optional'),
  pttWaveform: ProtoField(45925, 'bytes', 'optional'),
  // Face (type 6)
  faceIndex: ProtoField(47601, 'uint32', 'optional'),
  faceText: ProtoField(47602, 'string', 'optional'),
  // Reply (type 7) scalar fields
  replySeq: ProtoField(47402, 'uint64', 'optional'),
  replySenderUin: ProtoField(47403, 'uint64', 'optional'),
  replyTime: ProtoField(47404, 'uint64', 'optional'),
  replySourceText: ProtoField(47408, 'string', 'optional'),
  replySenderUid: ProtoField(47412, 'string', 'optional'),
  // GrayTip / Recall (type 8)
  revokeSubType: ProtoField(47702, 'uint32', 'optional'),
  revokeOperatorUid: ProtoField(47703, 'string', 'optional'),
  revokeOrigSenderUid: ProtoField(47704, 'string', 'optional'),
  revokeOperatorNick: ProtoField(47705, 'string', 'optional'),
  revokeOperatorMemRemark: ProtoField(47707, 'string', 'optional'),
  revokeWording: ProtoField(47713, 'string', 'optional'),
  grayTipBusiId: ProtoField(48212, 'uint64', 'optional'),
  grayTipKv: ProtoField(48217, NtGrayTipKv, 'repeated'),
  grayTipJson: ProtoField(48271, 'string', 'optional'),
  // Ark / LightApp (type 10)
  arkJson: ProtoField(47901, 'string', 'optional'),
  // MarketFace (type 11)
  emojiPackageId: ProtoField(80810, 'uint32', 'optional'),
  emojiKey: ProtoField(80824, 'string', 'optional'),
  emojiSummary: ProtoField(80900, 'string', 'optional'),
  emojiIdBytes: ProtoField(80903, 'bytes', 'optional'),
  // Markdown (type 14)
  markdownContent: ProtoField(48701, 'string', 'optional'),
  // MultiForward (type 16)
  forwardResId: ProtoField(48601, 'string', 'optional'),
  forwardXml: ProtoField(48602, 'string', 'optional'),
  forwardFileName: ProtoField(48603, 'string', 'optional'),
};

/** Nested element inside a Reply quote (`field 47423`), non-recursive because replies do not nest inside replies. */
export const NtReplyChildElement = ProtoMessage.of(ntBaseElementFields);
export type NtReplyChildElementModel = InferProtoModel<typeof NtReplyChildElement>;

/**
 * NT-Kernel local database `MsgElement` schema (stored repeated under field `40800` in `nt_msg.db`).
 * Verified against real macOS NTQQ (`54395`) decrypted databases.
 */
export const NtMsgElement = ProtoMessage.of({
  ...ntBaseElementFields,
  replyElements: ProtoField(47423, NtReplyChildElement, 'repeated'),
});

export type NtMsgElementModel = InferProtoModel<typeof NtMsgElement>;

/** Outer wrapper stored in `nt_msg.db` column `[40800]`. */
export const NtMsgElements = ProtoMessage.of({
  elements: ProtoField(40800, NtMsgElement, 'repeated'),
});

/** Single group emoji reaction summary stored repeated in `nt_msg.db` column `[40062]`. */
export const NtEmojiReaction = ProtoMessage.of({
  code: ProtoField(48301, 'string', 'optional'),
  type: ProtoField(48302, 'uint32', 'optional'),
  count: ProtoField(48303, 'uint32', 'optional'),
  isClicked: ProtoField(48304, 'bool', 'optional'),
});

/** Outer wrapper stored in `nt_msg.db` column `[40062]`. */
export const NtMsgReactions = ProtoMessage.of({
  reactions: ProtoField(40062, NtEmojiReaction, 'repeated'),
});
