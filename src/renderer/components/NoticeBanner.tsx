// Hopefully I'll never use this feature
import { Button, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CircleAlert, Info, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { useExternalLink } from '@/components/ExternalLinkDialog';
import type { SettingsSection } from '@/components/SettingsNav';
import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

type NoticeItem = NonNullable<ShellOutputs['notices']['state']['active']>;
type NoticeSeverity = NoticeItem['severity'];

const exitDurationMs = 180;

const severityStyles = {
  info: {
    container: 'border-separator bg-accent-soft text-accent-soft-foreground',
    icon: Info,
  },
  warning: {
    container: 'border-warning/30 bg-warning-soft text-warning-soft-foreground',
    icon: TriangleAlert,
  },
  critical: {
    container: 'border-danger/30 bg-danger-soft text-danger-soft-foreground',
    icon: CircleAlert,
  },
} satisfies Record<NoticeSeverity, { container: string; icon: typeof Info }>;

function prefersReducedMotion(): boolean {
  return document.documentElement.dataset.motion === 'reduce';
}

interface Props {
  /** Spacing classes applied to the inner card so margins collapse smoothly with the banner height. */
  className?: string;
  onOpenUpdater: () => void;
  onOpenSettings?: (section: SettingsSection) => void;
}

/** Displays at most one highest-priority server notice with smooth enter/exit motion, safe actions, and dismissal. */
export default function NoticeBanner({ className = '', onOpenUpdater, onOpenSettings }: Props) {
  const openExternal = useExternalLink();
  const state = useQuery(shell.notices.state.queryOptions());
  const dismiss = useMutation({
    ...shell.notices.dismiss.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.notices.state.queryKey(), next);
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const activeNotice = state.data?.active ?? null;
  const [rendered, setRendered] = useState<NoticeItem | null>(activeNotice);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (activeNotice) {
      setRendered(activeNotice);
      if (prefersReducedMotion()) {
        setVisible(true);
        return;
      }
      // Paint collapsed once so CSS transitions animate cleanly on initial appearance.
      let frame2 = 0;
      const frame1 = requestAnimationFrame(() => {
        frame2 = requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        cancelAnimationFrame(frame1);
        cancelAnimationFrame(frame2);
      };
    }

    setVisible(false);
    if (prefersReducedMotion()) {
      setRendered(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setRendered(null);
    }, exitDurationMs);
    return () => window.clearTimeout(timer);
  }, [activeNotice]);

  if (!rendered) return null;

  const { container, icon: SeverityIcon } = severityStyles[rendered.severity];
  const action = rendered.action;
  const canRunAction = action !== undefined && (action.kind !== 'open-settings' || onOpenSettings !== undefined);

  const handleAction = () => {
    if (!action) return;
    if (action.kind === 'open-updater') {
      onOpenUpdater();
    } else if (action.kind === 'open-url') {
      openExternal?.(action.url);
    } else if (action.kind === 'open-settings') {
      onOpenSettings?.(action.section);
    }
  };

  return (
    <div
      data-open={visible}
      className={`grid w-full shrink-0 transition-[grid-template-rows,opacity] ${
        visible
          ? 'grid-rows-[1fr] opacity-100 duration-240 ease-spring-gentle'
          : 'pointer-events-none grid-rows-[0fr] opacity-0 duration-180 ease-exit'
      } motion-reduce:transition-none`}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          key={`${rendered.id}@${rendered.revision}`}
          role={rendered.severity === 'critical' ? 'alert' : 'status'}
          className={`app-no-drag flex flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-xs transition-[transform,opacity] ${
            visible
              ? 'translate-y-0 scale-100 opacity-100 duration-240 ease-spring-gentle'
              : '-translate-y-1.5 scale-[0.98] opacity-0 duration-180 ease-exit'
          } motion-reduce:transition-none ${container} ${className}`}
        >
          <div className="flex items-start gap-2">
            <SeverityIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="break-words font-medium leading-snug">{rendered.title}</div>
              {rendered.body && <p className="break-words leading-relaxed opacity-85">{rendered.body}</p>}
            </div>
            {rendered.dismissible && (
              <button
                type="button"
                disabled={dismiss.isPending || !visible}
                onClick={() => dismiss.mutate({ id: rendered.id, revision: rendered.revision })}
                aria-label="关闭公告"
                className="-mt-0.5 -mr-1 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md opacity-70 outline-none transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-focus disabled:pointer-events-none disabled:opacity-40"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {canRunAction && action && (
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="ghost"
                isDisabled={!visible}
                className="h-6 px-2 text-current text-xs"
                onPress={handleAction}
              >
                {action.label}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
