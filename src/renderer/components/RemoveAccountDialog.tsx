import { AlertDialog, Button, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';

import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

type AccountProfile = ShellOutputs['accounts']['state']['profiles'][number];

interface Props {
  profile: AccountProfile | null;
  onClose: () => void;
}

/** Confirmation dialog for permanently deleting an account profile and all of its local data. */
export default function RemoveAccountDialog({ profile, onClose }: Props) {
  const remove = useMutation({
    ...shell.accounts.remove.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.accounts.state.queryKey(), next);
      toast('已删除账号');
      onClose();
    },
  });

  const close = () => {
    if (remove.isPending) return;
    remove.reset();
    onClose();
  };

  const label = profile ? (profile.nickname ? `${profile.nickname} (${profile.uin})` : String(profile.uin)) : '';

  return (
    <AlertDialog.Backdrop
      isOpen={profile !== null}
      onOpenChange={(open) => !open && close()}
      isDismissable={!remove.isPending}
      isKeyboardDismissDisabled={remove.isPending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-80">
          <AlertDialog.Header>
            <AlertDialog.Heading>删除账号？</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p>将删除「{label}」在本机的聊天记录、登录状态和缓存数据，此操作无法撤销。</p>
            {remove.error && <p className="mt-2 text-danger">{errorMessage(remove.error)}</p>}
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button variant="secondary" autoFocus onPress={close} isDisabled={remove.isPending}>
              取消
            </Button>
            <Button
              variant="danger"
              onPress={() => profile && remove.mutate({ id: profile.id })}
              isPending={remove.isPending}
            >
              删除账号
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}
