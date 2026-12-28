import { Label, Modal, Switch, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { errorMessage, queryClient, shell } from '@/lib/rpc';

function formatSentTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Single-row settings card for toggling anonymous telemetry and inspecting the exact sanitized payload. */
export default function TelemetryCard() {
  const [previewOpen, setPreviewOpen] = useState(false);
  const telemetry = useQuery(shell.telemetry.state.queryOptions());

  const setConsent = useMutation({
    ...shell.telemetry.setConsent.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.telemetry.state.queryKey(), next);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const state = telemetry.data;
  const disabledByEnv = state?.disabledByEnv ?? false;
  const enabled = state?.enabled ?? false;
  const shownPayload = state?.lastPayload ?? state?.previewPayload ?? null;

  const descriptionText = (() => {
    if (disabledByEnv) return '当前会话已通过环境变量禁用';
    if (state?.mock && !state.canTransmit) return '模拟账号模式下不会发送数据';
    if (state?.lastSentAt) return `最近上报 ${formatSentTime(state.lastSentAt)}`;
    return '不收集账号、群号与聊天内容';
  })();

  return (
    <>
      <div className="flex flex-col gap-1.5 rounded-2xl border border-separator bg-surface p-5">
        <Switch
          isSelected={enabled}
          isDisabled={state === undefined || disabledByEnv || setConsent.isPending}
          onChange={(checked) => setConsent.mutate({ consent: checked ? 'granted' : 'denied' })}
          className="w-full"
        >
          <Switch.Content className="flex w-full items-center justify-between gap-4">
            <Label className="font-semibold text-sm">发送匿名遥测</Label>
            <Switch.Control>
              <Switch.Thumb />
            </Switch.Control>
          </Switch.Content>
        </Switch>

        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-muted text-xs">
          <span className="tabular-nums">{descriptionText}</span>
          {shownPayload && (
            <button
              type="button"
              onClick={() => setPreviewOpen(true)}
              className="shrink-0 cursor-pointer rounded-sm text-foreground/80 underline-offset-4 outline-none transition-colors hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-focus"
            >
              查看上报内容
            </button>
          )}
        </div>
      </div>

      <Modal.Backdrop
        isOpen={previewOpen}
        onOpenChange={(open) => !open && setPreviewOpen(false)}
        isDismissable
        className="app-no-drag"
      >
        <Modal.Container>
          <Modal.Dialog className="w-[480px] max-w-[calc(100vw-2rem)]">
            <Modal.Header>
              <Modal.Heading>{state?.lastPayload ? '最近一次上报内容' : '遥测上报内容预览'}</Modal.Heading>
            </Modal.Header>
            <Modal.Body className="flex max-h-[calc(100vh-12rem)] flex-col gap-3 overflow-y-auto pt-1 pb-5">
              <p className="text-muted text-xs leading-relaxed">
                {state?.lastPayload
                  ? '以下为最近一次心跳实际发送的完整 JSON 载荷。'
                  : '当前尚未发送过心跳，以下为开启后将发送的完整心跳 JSON 载荷预览。'}
              </p>
              {shownPayload && (
                <pre className="selectable overflow-x-auto rounded-xl border border-separator bg-default/50 p-3 font-mono text-foreground text-xs leading-relaxed">
                  {JSON.stringify(shownPayload, null, 2)}
                </pre>
              )}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
