import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { peerKey } from '@acidify/cecilia-core/model/peer';
import { Button, Spinner, toast } from '@heroui/react';
import { Paperclip } from 'lucide-react';

import { getActiveChatSession } from '@/lib/extensions/chat-session';
import type { ComposerToolbarContext, RendererExtensionDefinition } from '@/lib/extensions/types';
import { errorMessage, shellClient } from '@/lib/rpc';
import { hasPeerUpload, startUploadBatch, uploadPickedFile, usePeerUpload } from '@/lib/upload';

function FileUploadButton({ peer, disabled, notifySent }: ComposerToolbarContext) {
  const uploading = usePeerUpload(peer, 'chat') !== undefined;

  const pickAndUpload = async () => {
    if (disabled || hasPeerUpload(peer, 'chat')) return;
    let picked: Awaited<ReturnType<typeof shellClient.uploads.pickFiles.mutate>>;
    try {
      picked = await shellClient.uploads.pickFiles.mutate({ title: '选择要发送的文件' });
    } catch (error) {
      toast.danger(errorMessage(error));
      return;
    }
    if (picked.length === 0) return;

    const skippedTokens: string[] = [];
    const valid = picked.filter((file) => {
      if (file.size <= 0) {
        skippedTokens.push(file.token);
        toast.danger(`${file.name} 是空文件`);
        return false;
      }
      return true;
    });
    if (skippedTokens.length > 0) {
      void shellClient.uploads.release.mutate({ tokens: skippedTokens }).catch(() => undefined);
    }
    if (valid.length === 0) return;

    const targetPeer = { scene: peer.scene, uin: peer.uin };
    const result = await startUploadBatch({
      peer: targetPeer,
      scope: 'chat',
      initialPhase: 'uploading',
      items: valid.map((file) => ({
        name: file.name,
        size: file.size,
        upload: (onProgress, signal) =>
          uploadPickedFile({ peer: targetPeer, token: file.token, fileName: file.name }, onProgress, signal),
        onSkip: () => {
          void shellClient.uploads.release.mutate({ tokens: [file.token] }).catch(() => undefined);
        },
      })),
      onFileSuccess: notifySent,
      onFileError: (fileName, error) => {
        toast.danger(`${fileName} 上传失败：${errorMessage(error)}`);
      },
    });
    if (!result.started || result.aborted) return;
    const activePeer = getActiveChatSession()?.peer;
    if (activePeer && peerKey(activePeer) === peerKey(targetPeer)) return;
    if (result.succeeded === 1) {
      toast(`已发送 ${result.lastSuccessName}`);
    } else if (result.succeeded > 1) {
      toast(`已发送 ${result.succeeded} 个文件`);
    }
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      isIconOnly
      isDisabled={disabled || uploading}
      isPending={uploading}
      aria-label="发送文件"
      onPress={() => void pickAndUpload()}
      className="size-8 rounded-full text-muted hover:text-foreground"
    >
      {uploading ? (
        <Spinner size="sm" color="current" className="size-3.5" />
      ) : (
        <Paperclip className="size-4" aria-hidden="true" />
      )}
    </Button>
  );
}

export const composerFileEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.composerFile,
  activate(ctx) {
    ctx.composer.registerToolbarButton({
      id: 'file',
      label: '发送文件',
      defaultSide: 'left',
      priority: 100,
      renderIcon: (sizeClass) => <Paperclip className={sizeClass} aria-hidden="true" />,
      render: (toolbarCtx) => <FileUploadButton {...toolbarCtx} />,
    });
  },
};
