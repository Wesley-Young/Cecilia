import { serviceToken } from '@fraqjs/kernel';

import { bundledAppInfoOptions } from '#core/acidify/app-info.ts';
import type { ChatClient } from '#core/client/service.ts';
import { AppError } from '#core/errors.ts';
import {
  type AccountSettings,
  type CustomAppInfo,
  customAppInfoId,
  parseCustomAppInfo,
  type SettingsView,
  validateSignUrl,
} from '#core/model/settings.ts';
import type { SettingsStore } from '#core/settings/service.ts';

export interface SettingsInput {
  signUrl: string;
  /** Omitted to keep the token already saved. */
  signToken?: string | undefined;
  appInfo: string;
  customAppInfo?: CustomAppInfo | undefined;
}

/** Settings and session lifecycle of the active account profile. */
export class AccountService {
  static readonly token = serviceToken<AccountService>('cecilia/AccountService');
  private readonly settings: SettingsStore;
  private readonly client: ChatClient;

  constructor(settings: SettingsStore, client: ChatClient) {
    this.settings = settings;
    this.client = client;
  }

  async view(): Promise<SettingsView> {
    return toView(await this.settings.load());
  }

  /**
   * Saves the sign service and protocol settings for this profile and reconnects with them. The profile's QQ number
   * stays fixed; switching to another account happens at the profile level in the main process.
   */
  async update(input: SettingsInput): Promise<SettingsView> {
    const signUrl = input.signUrl.trim();
    const signUrlError = validateSignUrl(signUrl);
    if (signUrlError) {
      throw new AppError('bad_request', signUrlError);
    }
    let customAppInfo: CustomAppInfo | undefined;
    if (input.appInfo === customAppInfoId) {
      customAppInfo = parseCustomAppInfo(input.customAppInfo);
      if (!customAppInfo) {
        throw new AppError('bad_request', '自定义协议版本参数不正确');
      }
    } else if (!bundledAppInfoOptions().some((option) => option.id === input.appInfo)) {
      throw new AppError('bad_request', '所选的协议版本不存在');
    }
    const previous = await this.settings.load();
    if (previous.uin === null) {
      throw new AppError('precondition_failed', '请先添加账号');
    }
    const nextCustomAppInfo = input.appInfo === customAppInfoId ? customAppInfo : previous.customAppInfo;
    const next: AccountSettings = {
      uin: previous.uin,
      signUrl,
      signToken: input.signToken ?? previous.signToken,
      appInfo: input.appInfo,
      ...(nextCustomAppInfo ? { customAppInfo: nextCustomAppInfo } : {}),
    };
    await this.settings.save(next);
    await this.client.applySettings(next);
    return toView(next);
  }

  /**
   * Clears saved login credentials (keeping the profile's device identity) and prepares a fresh QR login, for when
   * logging in with saved credentials keeps failing. Local messages stay.
   */
  async resetSession() {
    await this.client.logout({ clearCredentials: true });
    await this.client.applySettings(await this.settings.load());
  }
}

function toView(settings: AccountSettings): SettingsView {
  return {
    uin: settings.uin,
    signUrl: settings.signUrl,
    hasSignToken: settings.signToken !== '',
    appInfo: settings.appInfo,
    ...(settings.customAppInfo ? { customAppInfo: settings.customAppInfo } : {}),
    appInfoOptions: bundledAppInfoOptions(),
  };
}
