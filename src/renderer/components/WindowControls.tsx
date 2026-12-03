import { useMutation, useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';

import { queryClient, shell } from '@/lib/rpc';

const buttonClass =
  'flex h-9 w-[46px] cursor-pointer items-center justify-center text-muted outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus';

/** Top-right minimize / maximize / close buttons for the frameless window. */
export default function WindowControls() {
  const state = useQuery(shell.window.state.queryOptions());
  useSubscription(
    shell.window.stateUpdates.subscriptionOptions(undefined, {
      onData: (next) => queryClient.setQueryData(shell.window.state.queryKey(), next),
    }),
  );
  const minimize = useMutation(shell.window.minimize.mutationOptions());
  const toggleMaximize = useMutation(shell.window.toggleMaximize.mutationOptions());
  const close = useMutation(shell.window.close.mutationOptions());
  const maximized = state.data?.maximized ?? false;
  const maximizeLabel = maximized ? '还原' : '最大化';

  return (
    <div role="group" aria-label="窗口控制" className="app-no-drag fixed top-0 right-0 z-30 flex items-stretch">
      <button
        type="button"
        aria-label="最小化"
        title="最小化"
        onClick={() => minimize.mutate()}
        className={`${buttonClass} hover:bg-default-hover hover:text-foreground active:bg-default`}
      >
        <svg
          viewBox="0 0 12 12"
          className="size-3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          aria-hidden="true"
        >
          <path d="M1.5 6h9" strokeLinecap="round" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => toggleMaximize.mutate()}
        className={`${buttonClass} hover:bg-default-hover hover:text-foreground active:bg-default`}
      >
        {maximized ? (
          <svg
            viewBox="0 0 12 12"
            className="size-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            aria-hidden="true"
          >
            <rect x="1.5" y="3.5" width="7" height="7" rx="1.25" />
            <path d="M3.5 3.5V2.75A1.25 1.25 0 0 1 4.75 1.5h4.5A1.25 1.25 0 0 1 10.5 2.75v4.5A1.25 1.25 0 0 1 9.25 8.5H8.5" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 12 12"
            className="size-3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            aria-hidden="true"
          >
            <rect x="1.75" y="1.75" width="8.5" height="8.5" rx="1.25" />
          </svg>
        )}
      </button>
      <button
        type="button"
        aria-label="关闭"
        title="关闭"
        onClick={() => close.mutate()}
        className={`${buttonClass} hover:bg-danger hover:text-danger-foreground active:bg-danger/90`}
      >
        <svg
          viewBox="0 0 12 12"
          className="size-3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          aria-hidden="true"
        >
          <path d="M2 2l8 8M10 2l-8 8" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
