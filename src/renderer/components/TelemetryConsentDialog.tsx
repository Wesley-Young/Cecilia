import { AlertDialog, Button, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BarChart3 } from 'lucide-react';
import { useState } from 'react';

import { errorMessage, queryClient, shell } from '@/lib/rpc';

interface Props {
  /** Only prompt once the main shell has finished initial loading. */
  ready: boolean;
}

const collectedItems = [
  '应用版本号、发布渠道与系统平台环境',
  '运行模式（本机或远程）、外观配色与内置插件开关',
  '脱敏后的崩溃异常、冷启动耗时与更新执行结果',
];

/**
 * One-time telemetry consent prompt shown when upgrading to or installing a release with telemetry support.
 * Both "拒绝" and "同意" are rendered with identical visual prominence so neither choice is nudged.
 */
export default function TelemetryConsentDialog({ ready }: Props) {
  const [dismissedForSession, setDismissedForSession] = useState(false);
  const telemetry = useQuery(shell.telemetry.state.queryOptions());
  const setConsent = useMutation({
    ...shell.telemetry.setConsent.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.telemetry.state.queryKey(), next);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const isOpen = ready && !dismissedForSession && telemetry.data?.consent === 'unset' && !telemetry.data.disabledByEnv;

  const choose = (consent: 'granted' | 'denied') => {
    if (setConsent.isPending) return;
    setConsent.mutate({ consent });
  };

  return (
    <AlertDialog.Backdrop
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !setConsent.isPending) setDismissedForSession(true);
      }}
      isDismissable={!setConsent.isPending}
      isKeyboardDismissDisabled={setConsent.isPending}
      className="app-no-drag"
    >
      <AlertDialog.Container>
        <AlertDialog.Dialog className="w-[420px] max-w-[calc(100vw-2rem)]">
          <AlertDialog.Header>
            <AlertDialog.Icon status="accent">
              <BarChart3 className="size-5" aria-hidden="true" />
            </AlertDialog.Icon>
            <AlertDialog.Heading>是否允许发送匿名遥测？</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body className="flex flex-col gap-3 text-sm">
            <p className="text-muted">用于帮助改进 Cecilia 的稳定性与兼容性，仅收集以下匿名信息：</p>
            <ul className="flex list-disc flex-col gap-1.5 pl-4 text-foreground">
              {collectedItems.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="rounded-xl border border-separator bg-default/50 px-3 py-2 text-muted text-xs leading-relaxed">
              你随时可以在「设置 → 通用」中开关或查看上报内容。
            </p>
          </AlertDialog.Body>
          <AlertDialog.Footer className="flex w-full gap-2.5">
            <Button
              variant="secondary"
              className="flex-1"
              isDisabled={setConsent.isPending}
              onPress={() => choose('denied')}
            >
              拒绝
            </Button>
            <Button
              variant="secondary"
              className="flex-1"
              isDisabled={setConsent.isPending}
              onPress={() => choose('granted')}
            >
              同意
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}
