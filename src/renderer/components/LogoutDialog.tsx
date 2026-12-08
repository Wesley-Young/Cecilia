import { AlertDialog, Button, Checkbox, Label } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';

import { core, errorMessage } from '@/lib/rpc';

export default function LogoutDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const logout = useMutation(core.login.logout.mutationOptions());
  const [clearCredentials, setClearCredentials] = useState(false);

  const close = () => {
    if (logout.isPending) return;
    logout.reset();
    setClearCredentials(false);
    onClose();
  };

  return (
    <AlertDialog.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => !open && close()}
      isDismissable={!logout.isPending}
      isKeyboardDismissDisabled={logout.isPending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-80">
          <AlertDialog.Header>
            <AlertDialog.Heading>退出登录？</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p>{clearCredentials ? '清除后，下次登录需要重新扫码。' : '将断开当前连接，下次可直接登录。'}</p>
            <Checkbox
              isSelected={clearCredentials}
              onChange={setClearCredentials}
              isDisabled={logout.isPending}
              className="mt-3"
            >
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label className="text-foreground text-sm">同时清除登录凭据</Label>
              </Checkbox.Content>
            </Checkbox>
            {logout.error && <p className="mt-2 text-danger">{errorMessage(logout.error)}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={close} isDisabled={logout.isPending}>
              取消
            </Button>
            <Button
              variant="danger"
              onPress={() =>
                logout.mutate(
                  { clearCredentials },
                  {
                    onSuccess: () => {
                      setClearCredentials(false);
                      onClose();
                    },
                  },
                )
              }
              isPending={logout.isPending}
            >
              退出登录
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}
