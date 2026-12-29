import {
  bundledExtensionDefaults,
  bundledExtensionIds,
  findBundledManifest,
} from '@acidify/cecilia-core/model/extension';
import { BrowserWindow, Notification } from 'electron';

import type { BundledMainExtensionDefinition } from '#main/plugins/extensions/types.ts';
import { escapeBodyMarkup } from '#main/plugins/notifications/service.ts';

const id = bundledExtensionIds.mail;

export const mailMainExtension: BundledMainExtensionDefinition = {
  manifest: findBundledManifest(id),
  defaultConfig: bundledExtensionDefaults[id],
  activate(ctx) {
    const active = new Set<Notification>();
    const closeAll = () => {
      for (const notification of active) notification.close();
      active.clear();
    };
    ctx.subscriptions.add(closeAll);
    let currentUin = ctx.account.getStatus().uin;
    ctx.account.onStatusChange(({ uin }) => {
      if (uin !== currentUin) closeAll();
      currentUin = uin;
    });
    ctx.account.onMailReceived((mail, prefs) => {
      if (!prefs.enabled || !Notification.isSupported() || currentUin !== mail.uin) return;
      const sender = mail.sender || mail.name;
      const body = prefs.showPreview
        ? [mail.subject.trim() || '（无主题）', mail.preview.trim()].filter(Boolean).join('\n')
        : '收到一封新邮件';
      const notification = new Notification({
        title: prefs.showPreview && sender ? `QQ 邮箱：${sender}` : 'QQ 邮箱',
        body: process.platform === 'linux' ? escapeBodyMarkup(body) : body,
        silent: !prefs.sound || !!BrowserWindow.getFocusedWindow(),
      });
      const oldest = active.size >= 8 && active.values().next().value;
      if (oldest) {
        active.delete(oldest);
        oldest.close();
      }
      active.add(notification);
      const remove = () => active.delete(notification);
      notification.on('close', remove);
      notification.on('failed', remove);
      notification.on('click', () => {
        remove();
        if (currentUin !== mail.uin) return;
        ctx.window.focus();
        ctx.rpc.emit('open');
      });
      notification.show();
    });
  },
};
