import type { Peer } from '@acidify/cecilia-core/model/peer';
import { AlertDialog, Button, Checkbox, Label, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';

import { OverlayHost } from '@/components/OverlayHost';
import { registerExternalLinkOpener, resolveLink } from '@/lib/extensions/registry';
import { getConfirmExternalLinks, setConfirmExternalLinks } from '@/lib/preferences';
import { errorMessage, shell } from '@/lib/rpc';

type PeerOpener = (peer: Peer) => void;

const ExternalLinkContext = createContext<((url: string) => void) | undefined>(undefined);
const PeerOpenerContext = createContext<PeerOpener | undefined>(undefined);
const RegisterPeerOpenerContext = createContext<((opener: PeerOpener | undefined) => void) | undefined>(undefined);

/** Opens a detected link from a message bubble, routing QQ share links to the in-app QR dialog. */
export const useExternalLink = () => useContext(ExternalLinkContext);

/** Returns the active chat navigator registered by the main view, if mounted. */
export const usePeerOpener = () => useContext(PeerOpenerContext);

/** Registers the active chat navigator so global link dialogs (such as `QmShareDialog`) can jump to joined chats. */
export function useRegisterPeerOpener(opener: PeerOpener | undefined) {
  const register = useContext(RegisterPeerOpenerContext);
  useEffect(() => {
    if (!register || !opener) return;
    register(opener);
    return () => register(undefined);
  }, [register, opener]);
}

/** Hosts the external-link confirmation dialog and extension overlays above chat panes and modal viewers. */
export function ExternalLinkProvider({ children }: { children: ReactNode }) {
  const [pendingUrl, setPendingUrl] = useState<string>();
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
      const resolved = resolveLink(url);
      if (resolved?.kind === 'handle') {
        resolved.open(url, { openPeer: peerOpener });
        return;
      }
      if (resolved?.kind === 'block') {
        toast(resolved.reason);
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
    [mutate, peerOpener, reset],
  );

  useEffect(() => registerExternalLinkOpener(openLink), [openLink]);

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
      <PeerOpenerContext value={peerOpener}>
        <ExternalLinkContext value={openLink}>
          {children}
          <OverlayHost />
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
                  <p>请确认链接来源可信。</p>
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
                      <Label className="text-foreground text-sm">不再提示</Label>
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
      </PeerOpenerContext>
    </RegisterPeerOpenerContext>
  );
}
