import { AlertDialog, Button, Checkbox, Label, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';

import type { Peer } from '#core/model/peer.ts';
import { QmShareDialog } from '@/components/QmShareDialog';
import { getConfirmExternalLinks, setConfirmExternalLinks } from '@/lib/preferences';
import { isQmShareUrl, type ParsedQmLink, parseQmUrl } from '@/lib/qm';
import { errorMessage, shell } from '@/lib/rpc';

type PeerOpener = (peer: Peer) => void;

const ExternalLinkContext = createContext<((url: string) => void) | undefined>(undefined);
const RegisterPeerOpenerContext = createContext<((opener: PeerOpener | undefined) => void) | undefined>(undefined);

/** Opens a detected link from a message bubble, routing QQ share links to the in-app QR dialog. */
export const useExternalLink = () => useContext(ExternalLinkContext);

/** Registers the active chat navigator so global link dialogs (such as `QmShareDialog`) can jump to joined chats. */
export function useRegisterPeerOpener(opener: PeerOpener | undefined) {
  const register = useContext(RegisterPeerOpenerContext);
  useEffect(() => {
    if (!register || !opener) return;
    register(opener);
    return () => register(undefined);
  }, [register, opener]);
}

/** Hosts the external-link confirmation dialog and in-app QQ share QR dialog above chat panes and modal viewers. */
export function ExternalLinkProvider({ children }: { children: ReactNode }) {
  const [pendingUrl, setPendingUrl] = useState<string>();
  const [pendingQmLink, setPendingQmLink] = useState<ParsedQmLink>();
  const [peerOpener, setPeerOpener] = useState<PeerOpener>();
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const openExternal = useMutation(shell.system.openExternal.mutationOptions());
  const { mutate, reset } = openExternal;

  const registerPeerOpener = useCallback((opener: PeerOpener | undefined) => {
    setPeerOpener(() => opener);
  }, []);

  const dismiss = useCallback(() => {
    reset();
    setPendingUrl(undefined);
    setDontAskAgain(false);
  }, [reset]);

  const requestClose = () => {
    if (openExternal.isPending) return;
    dismiss();
  };

  const openLink = useCallback(
    (url: string) => {
      const qmLink = parseQmUrl(url);
      if (qmLink) {
        setPendingQmLink(qmLink);
        return;
      }
      if (isQmShareUrl(url)) {
        toast('不支持在浏览器中打开 QQ 分享链接，请使用手机 QQ 扫码');
        return;
      }
      if (!getConfirmExternalLinks()) {
        mutate({ url }, { onError: (error) => toast.danger(errorMessage(error)) });
        return;
      }
      reset();
      setDontAskAgain(false);
      setPendingUrl(url);
    },
    [mutate, reset],
  );

  const confirm = () => {
    if (!pendingUrl || openExternal.isPending) return;
    const remember = dontAskAgain;
    mutate(
      { url: pendingUrl },
      {
        onSuccess: () => {
          if (remember) setConfirmExternalLinks(false);
          dismiss();
        },
      },
    );
  };

  return (
    <RegisterPeerOpenerContext value={registerPeerOpener}>
      <ExternalLinkContext value={openLink}>
        {children}
        <QmShareDialog link={pendingQmLink} onClose={() => setPendingQmLink(undefined)} onOpenPeer={peerOpener} />
        <AlertDialog.Backdrop
          isOpen={pendingUrl !== undefined}
          onOpenChange={(open) => !open && requestClose()}
          isDismissable={!openExternal.isPending}
          isKeyboardDismissDisabled={openExternal.isPending}
          className="app-no-drag"
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
              <AlertDialog.Header>
                <AlertDialog.Icon status="warning">
                  <TriangleAlert className="size-5" aria-hidden="true" />
                </AlertDialog.Icon>
                <AlertDialog.Heading>即将打开外部链接</AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body>
                <p>外部链接可能存在钓鱼或恶意内容，请确认来源可信后再打开。</p>
                {pendingUrl && (
                  <p className="selectable mt-3 max-h-28 overflow-y-auto break-all rounded-xl border border-separator bg-default/50 px-3 py-2 font-mono text-foreground text-xs leading-relaxed">
                    {pendingUrl}
                  </p>
                )}
                <Checkbox
                  isSelected={dontAskAgain}
                  onChange={setDontAskAgain}
                  isDisabled={openExternal.isPending}
                  className="mt-3"
                >
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label className="text-foreground text-sm">我已知晓，不再提示</Label>
                  </Checkbox.Content>
                </Checkbox>
                {openExternal.error && <p className="mt-2 text-danger text-xs">{errorMessage(openExternal.error)}</p>}
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button variant="secondary" autoFocus onPress={requestClose} isDisabled={openExternal.isPending}>
                  取消
                </Button>
                <Button variant="primary" onPress={confirm} isPending={openExternal.isPending}>
                  继续打开
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </ExternalLinkContext>
    </RegisterPeerOpenerContext>
  );
}
