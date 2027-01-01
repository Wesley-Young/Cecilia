import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { peerKey } from '@acidify/cecilia-core/model/peer';
import { Button } from '@heroui/react';
import { Mic } from 'lucide-react';
import { useEffect } from 'react';

import { VoiceRecorderBar } from '@/components/VoiceRecorderBar';
import type { ComposerToolbarContext, RendererExtensionDefinition } from '@/lib/extensions/types';
import {
  cancelVoiceRecording,
  registerVoiceSendHandler,
  startVoiceRecording,
  stopVoiceRecording,
  useVoiceRecorder,
} from '@/lib/voice-recorder';

function VoiceRecordButton({ peer, disabled, sendContent, focus }: ComposerToolbarContext) {
  const { scene, uin } = peer;
  const recorder = useVoiceRecorder();
  const isDataline = scene === 'dataline';
  const isForPeer = recorder.peer !== null && peerKey(recorder.peer) === peerKey(peer);
  const active = isForPeer && recorder.phase !== 'idle';
  const busy = isForPeer && (recorder.phase === 'requesting' || recorder.phase === 'encoding');

  useEffect(
    () =>
      registerVoiceSendHandler(
        { scene, uin },
        {
          send: (segments) => sendContent(segments, { source: 'voice', consumeReply: false }),
          focus,
        },
      ),
    [focus, scene, sendContent, uin],
  );

  const onPress = () => {
    if (disabled || isDataline || busy) return;
    if (isForPeer && recorder.phase === 'recording') {
      void stopVoiceRecording();
      return;
    }
    if (isForPeer && (recorder.phase === 'ready' || recorder.phase === 'error')) {
      cancelVoiceRecording(peer);
      return;
    }
    void startVoiceRecording(peer);
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      isIconOnly
      isDisabled={disabled || isDataline || busy}
      aria-label={isForPeer && recorder.phase === 'recording' ? '停止录音' : '录制语音'}
      aria-pressed={active}
      onPress={onPress}
      className={`size-8 rounded-full ${
        active ? 'bg-accent-soft text-accent-soft-foreground hover:bg-accent-soft' : 'text-muted hover:text-foreground'
      }`}
    >
      <Mic className="size-4" aria-hidden="true" />
    </Button>
  );
}

export const composerVoiceEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.composerVoice,
  activate(ctx) {
    ctx.composer.registerToolbarButton({
      id: 'voice',
      label: '录制语音',
      defaultSide: 'left',
      priority: 90,
      renderIcon: (sizeClass) => <Mic className={sizeClass} aria-hidden="true" />,
      render: (toolbarCtx) => <VoiceRecordButton {...toolbarCtx} />,
    });

    ctx.slots.register('composer.above', {
      id: 'voice-recorder-bar',
      priority: 50,
      render: ({ peer, online }) => <VoiceRecorderBar peer={peer} online={online} />,
    });
  },
};
