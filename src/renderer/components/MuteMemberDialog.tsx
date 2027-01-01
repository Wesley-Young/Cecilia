import { type GroupMember, maxMemberMuteSeconds, minMemberMuteSeconds } from '@acidify/cecilia-core/model/contact';
import { formatMuteDuration } from '@acidify/cecilia-core/model/segment';
import { Button, Label, Modal, NumberField } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';

import PeerAvatar from '@/components/PeerAvatar';
import { muteUntilTime } from '@/lib/format';
import { displayMemberName, useGroupFriendRemarks } from '@/lib/members';
import { core, errorMessage } from '@/lib/rpc';

const minMuteMinutes = minMemberMuteSeconds / 60;
const maxMuteMinutes = maxMemberMuteSeconds / 60;
const minutesPerHour = 60;
const minutesPerDay = 24 * minutesPerHour;

/** Quick preset durations shown inside the custom mute dialog, in minutes. */
const quickPresets: readonly { minutes: number; label: string }[] = [
  { minutes: 10, label: '10 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: minutesPerDay, label: '1 天' },
  { minutes: 7 * minutesPerDay, label: '7 天' },
  { minutes: 30 * minutesPerDay, label: '30 天' },
];

function clampMinutes(value: number) {
  if (!Number.isFinite(value)) return minMuteMinutes;
  return Math.min(maxMuteMinutes, Math.max(minMuteMinutes, Math.round(value)));
}

const defaultMuteMinutes = 10;

interface Props {
  group: number;
  member: GroupMember;
  onClose: () => void;
}

/** Custom mute duration picker: 1 minute to 30 days at 1-minute resolution with steppers and quick presets. */
export default function MuteMemberDialog({ group, member, onClose }: Props) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const nowSeconds = Math.floor(nowMs / 1000);
  const [totalMinutes, setTotalMinutes] = useState(defaultMuteMinutes);
  const totalMinutesRef = useRef(totalMinutes);
  const mute = useMutation(core.contacts.setMemberMute.mutationOptions());

  // Refresh the estimated unmute clock while the dialog remains open.
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const updateTotal = (next: number) => {
    const clamped = clampMinutes(next);
    totalMinutesRef.current = clamped;
    setTotalMinutes(clamped);
    if (mute.isError) mute.reset();
  };

  const days = Math.floor(totalMinutes / minutesPerDay);
  const hours = Math.floor((totalMinutes % minutesPerDay) / minutesPerHour);
  const minutes = totalMinutes % minutesPerHour;
  const durationSeconds = totalMinutes * 60;
  const durationLabel = formatMuteDuration(durationSeconds);
  const untilLabel = muteUntilTime(nowSeconds + durationSeconds, nowMs);
  const friendRemarks = useGroupFriendRemarks();
  const name = displayMemberName(member, friendRemarks);

  const maxHours = Math.floor((maxMuteMinutes - days * minutesPerDay) / minutesPerHour);
  const maxMinutes = maxMuteMinutes - (days * minutesPerDay + hours * minutesPerHour);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const duration = totalMinutesRef.current * 60;
    mute.mutate({ group, uin: member.uin, duration }, { onSuccess: onClose });
  };

  return (
    <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog className="w-96 max-w-[calc(100vw-2rem)]">
          <form onSubmit={submit} noValidate>
            <Modal.Header className="gap-1.5">
              <Modal.Heading>自定义禁言时长</Modal.Heading>
              <div className="flex min-w-0 items-center gap-1.5 text-muted text-xs">
                <PeerAvatar peer={{ scene: 'friend', uin: member.uin }} name={name} size="xs" />
                <span className="min-w-0 truncate">{name}</span>
              </div>
            </Modal.Header>
            <Modal.Body className="flex flex-col gap-4">
              <div className="flex items-baseline justify-between gap-3 rounded-xl bg-default px-3.5 py-2.5">
                <span className="font-semibold text-base tabular-nums">{durationLabel}</span>
                <span className="shrink-0 text-muted text-xs tabular-nums">至 {untilLabel} 解禁</span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <NumberField
                  variant="secondary"
                  value={days}
                  minValue={0}
                  maxValue={30}
                  step={1}
                  formatOptions={{ useGrouping: false }}
                  onChange={(value) => {
                    const nextDays = Number.isNaN(value) ? 0 : Math.max(0, Math.round(value));
                    updateTotal(nextDays * minutesPerDay + hours * minutesPerHour + minutes);
                  }}
                >
                  <Label className="text-muted text-xs">天</Label>
                  <NumberField.Group className="grid-cols-[28px_1fr_28px]!">
                    <NumberField.DecrementButton className="w-7" />
                    <NumberField.Input
                      autoFocus
                      onFocus={(event) => event.currentTarget.select()}
                      className="px-1 text-center"
                    />
                    <NumberField.IncrementButton className="w-7" />
                  </NumberField.Group>
                </NumberField>

                <NumberField
                  variant="secondary"
                  value={hours}
                  minValue={days > 0 ? -1 : 0}
                  maxValue={maxHours}
                  step={1}
                  formatOptions={{ useGrouping: false }}
                  onChange={(value) => {
                    const nextHours = Number.isNaN(value) ? 0 : Math.round(value);
                    updateTotal(days * minutesPerDay + nextHours * minutesPerHour + minutes);
                  }}
                >
                  <Label className="text-muted text-xs">小时</Label>
                  <NumberField.Group className="grid-cols-[28px_1fr_28px]!">
                    <NumberField.DecrementButton className="w-7" />
                    <NumberField.Input onFocus={(event) => event.currentTarget.select()} className="px-1 text-center" />
                    <NumberField.IncrementButton className="w-7" />
                  </NumberField.Group>
                </NumberField>

                <NumberField
                  variant="secondary"
                  value={minutes}
                  minValue={days > 0 || hours > 0 ? -1 : minMuteMinutes}
                  maxValue={maxMinutes}
                  step={1}
                  formatOptions={{ useGrouping: false }}
                  onChange={(value) => {
                    const nextMinutes = Number.isNaN(value) ? 0 : Math.round(value);
                    updateTotal(days * minutesPerDay + hours * minutesPerHour + nextMinutes);
                  }}
                >
                  <Label className="text-muted text-xs">分钟</Label>
                  <NumberField.Group className="grid-cols-[28px_1fr_28px]!">
                    <NumberField.DecrementButton className="w-7" />
                    <NumberField.Input onFocus={(event) => event.currentTarget.select()} className="px-1 text-center" />
                    <NumberField.IncrementButton className="w-7" />
                  </NumberField.Group>
                </NumberField>
              </div>

              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="快捷时长">
                {quickPresets.map((preset) => {
                  const active = totalMinutes === preset.minutes;
                  return (
                    <button
                      key={preset.minutes}
                      type="button"
                      aria-pressed={active}
                      onClick={() => updateTotal(preset.minutes)}
                      className={`h-7 cursor-pointer rounded-lg px-2 text-xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus ${
                        active
                          ? 'bg-accent-soft font-medium text-accent-soft-foreground'
                          : 'bg-default text-muted hover:bg-default-hover hover:text-foreground'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {mute.error && <p className="text-danger text-xs">{errorMessage(mute.error)}</p>}
            </Modal.Body>
            <Modal.Footer>
              <Button variant="secondary" onPress={onClose}>
                取消
              </Button>
              <Button type="submit" variant="primary" isPending={mute.isPending}>
                确定
              </Button>
            </Modal.Footer>
          </form>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
