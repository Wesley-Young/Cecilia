import type { Peer, Scene } from '@acidify/cecilia-plugin-sdk/model';

export type { Peer, Scene };

/** Contact notification scenes that carry friend or group requests. */
export type NotificationScene = 'friend' | 'group';

/** Own-account device categories for QQ Dataline (`0x211_0x7`) conversations. */
export type DatalineDevice = 'phone' | 'pad' | 'pc' | 'unknown';

/** Positive synthetic peer IDs for each dataline device category. */
export const datalineDeviceUins = {
  phone: 1,
  pad: 2,
  pc: 3,
  unknown: 4,
} as const satisfies Record<DatalineDevice, number>;

/** Display names for each dataline device category. */
export const datalineDeviceNames = {
  phone: '我的手机',
  pad: '我的Pad',
  pc: '我的电脑',
  unknown: '其他设备',
} as const satisfies Record<DatalineDevice, string>;

export function datalinePeer(device: DatalineDevice): Peer {
  return { scene: 'dataline', uin: datalineDeviceUins[device] };
}

export function datalineDeviceOf(uin: number): DatalineDevice {
  switch (uin) {
    case datalineDeviceUins.phone:
      return 'phone';
    case datalineDeviceUins.pad:
      return 'pad';
    case datalineDeviceUins.pc:
      return 'pc';
    default:
      return 'unknown';
  }
}

export function datalineNameOf(uin: number): string {
  return datalineDeviceNames[datalineDeviceOf(uin)];
}

/** Whether a Dataline device category identifies a concrete target that QQ accepts for outgoing messages and files. */
export function isSendableDatalineDevice(device: DatalineDevice): device is Exclude<DatalineDevice, 'unknown'> {
  return device !== 'unknown';
}

/** Whether `peer` is a Dataline conversation backed by a concrete target device (phone, pad, or PC). */
export function isSendableDatalinePeer(peer: Peer): boolean {
  return peer.scene === 'dataline' && isSendableDatalineDevice(datalineDeviceOf(peer.uin));
}

/** A stable string key for maps and React lists. */
export function peerKey(peer: Peer): string {
  return `${peer.scene}:${peer.uin}`;
}

export function samePeer(a: Peer, b: Peer): boolean {
  return a.scene === b.scene && a.uin === b.uin;
}
