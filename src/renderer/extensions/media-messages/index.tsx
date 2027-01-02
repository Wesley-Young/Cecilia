import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import type { ChatMessage } from '@acidify/cecilia-core/model/message';

import { isSuperFace, SuperFaceView } from '@/components/FaceView';
import { pictureItemId } from '@/components/ImageViewer';
import { isPicture, PictureView, VideoView } from '@/components/SegmentView';
import { standaloneVisualClasses } from '@/components/standalone-style';
import { VoiceMessage, type VoiceTranscribeTarget } from '@/components/VoiceMessage';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';

function voiceTranscribeTarget(
  message: ChatMessage | undefined,
  inForward?: boolean,
): VoiceTranscribeTarget | undefined {
  if (!message || inForward || message.peer.uin <= 0 || message.status !== 'sent' || !message.seq || message.seq <= 0) {
    return undefined;
  }
  let records = 0;
  for (const segment of message.segments) {
    if (segment.type === 'record') records += 1;
  }
  return records === 1 ? { peer: message.peer, seq: message.seq } : undefined;
}

export const mediaMessagesEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.mediaMessages,
  activate(ctx) {
    ctx.messages.registerStandaloneRenderer({
      id: 'picture-standalone',
      segmentType: '*',
      match: (segment) => isPicture(segment),
      render: ({ segment, messageKey, outgoing, grouped, status, recalling, inForward, actions }) => {
        if (!isPicture(segment)) return null;
        const { mediaClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        return (
          <PictureView
            segment={segment}
            id={pictureItemId(messageKey, 0)}
            className={mediaClassName}
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRecall={actions.onRecall}
            onRetry={actions.onRetry}
            onDelete={actions.onDelete}
          />
        );
      },
    });

    ctx.messages.registerStandaloneRenderer({
      id: 'video-standalone',
      segmentType: 'video',
      render: ({ segment, outgoing, grouped, status, recalling, inForward, actions }) => {
        if (segment.type !== 'video') return null;
        const { mediaClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        return (
          <VideoView
            segment={segment}
            className={mediaClassName}
            sending={status === 'sending'}
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRecall={actions.onRecall}
            onRetry={actions.onRetry}
            onDelete={actions.onDelete}
          />
        );
      },
    });

    ctx.messages.registerStandaloneRenderer({
      id: 'super-face-standalone',
      segmentType: 'face',
      match: (segment) => isSuperFace(segment),
      render: ({ segment, outgoing, grouped, status, recalling, inForward, actions }) => {
        if (!isSuperFace(segment)) return null;
        const { dimClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        return (
          <SuperFaceView
            segment={segment}
            standalone
            className={dimClassName}
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRecall={actions.onRecall}
            onRetry={actions.onRetry}
            onDelete={actions.onDelete}
          />
        );
      },
    });

    ctx.messages.registerStandaloneRenderer({
      id: 'record-standalone',
      segmentType: 'record',
      render: ({ message, segment, messageKey, outgoing, grouped, status, recalling, inForward, actions }) => {
        if (segment.type !== 'record') return null;
        const { cardClassName } = standaloneVisualClasses({ outgoing, grouped, status, recalling, inForward });
        const playbackId = inForward ? `voice:forward:${messageKey}:0` : `voice:${messageKey}:0`;
        const surface = outgoing
          ? 'bg-bubble-out text-bubble-out-foreground'
          : 'bg-bubble-in text-bubble-in-foreground';
        return (
          <VoiceMessage
            segment={segment}
            playbackId={playbackId}
            outgoing={outgoing}
            transcribeTarget={voiceTranscribeTarget(message, inForward)}
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRecall={actions.onRecall}
            onRetry={actions.onRetry}
            onDelete={actions.onDelete}
            className={`${cardClassName} ${surface}`}
          />
        );
      },
    });

    ctx.messages.registerSegmentRenderer({
      id: 'video-inline',
      segmentType: 'video',
      render: ({ segment, actions }) => {
        if (segment.type !== 'video') return null;
        return (
          <VideoView
            segment={segment}
            className="my-1 rounded-lg"
            onReply={actions.onReply}
            onForward={actions.onForward}
            onSelect={actions.onSelect}
            onRecall={actions.onRecall}
          />
        );
      },
    });

    ctx.messages.registerSegmentRenderer({
      id: 'record-inline',
      segmentType: 'record',
      render: ({ message, segment, playbackId, outgoing }) => {
        if (segment.type !== 'record') return null;
        return (
          <VoiceMessage
            segment={segment}
            playbackId={playbackId ?? segment.fileId}
            outgoing={outgoing}
            transcribeTarget={voiceTranscribeTarget(message)}
            embedded
          />
        );
      },
    });
  },
};
