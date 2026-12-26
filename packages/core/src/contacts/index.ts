import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { SettingsStore } from '#core/settings/service.ts';
import { ContactService } from './service.ts';

export const ContactsPlugin = definePlugin({
  name: 'contacts',
  inject: { client: ChatClient, settings: SettingsStore },
  provides: [ContactService],
  async apply(ctx, options: { profileDir?: string | null } = {}) {
    const contacts = new ContactService(ctx, ctx.client, ctx.settings, options.profileDir ?? null);
    await contacts.loadLocalState();
    ctx.provide(ContactService, contacts);
    ctx.on('client/login', async (state) => {
      if (state.kind === 'online') {
        await contacts.refresh();
        void contacts.syncNotificationUnread();
      } else if (state.kind === 'idle') {
        contacts.clear();
      }
    });
    ctx.on('client/message', (message) => {
      contacts.applyMessageSender(message);
      void contacts.ensurePeer(message.peer, { force: message.peer.scene === 'friend' });
    });
    ctx.on('client/pin', ({ peer, pinned }) => {
      void contacts.ensurePeer(peer, { force: pinned && peer.scene === 'friend' });
    });
    ctx.on('client/nudge', ({ peer }) => {
      void contacts.ensurePeer(peer, { force: peer.scene === 'friend' });
    });
    ctx.on('client/recall', ({ peer }) => {
      void contacts.ensurePeer(peer, { force: peer.scene === 'friend' });
    });
    ctx.on('client/read', ({ peer, readSeq, readTime }) => {
      if (peer.scene === 'friend' && (readSeq > 0 || readTime > 0)) {
        void contacts.ensurePeer(peer, { force: true });
      }
    });
    ctx.on('client/friend-dnd', ({ uin, doNotDisturb }) => contacts.applyFriendDoNotDisturb(uin, doNotDisturb));
    ctx.on('client/friend-special-care', ({ uin, specialCare }) => contacts.applyFriendSpecialCare(uin, specialCare));
    ctx.on('client/friend-categories-changed', () => contacts.applyFriendCategoriesChanged());
    ctx.on('client/friend-deleted', ({ uin }) => contacts.applyFriendDeleted(uin));
    ctx.on('client/friend-request', () => contacts.onFriendRequestPush());
    ctx.on('client/group-notification', ({ kind }) => contacts.onGroupNotificationPush(kind));
    ctx.on('client/group-admin', ({ group, uin, role }) => {
      contacts.applyGroupAdmin(group, uin, role);
      ctx.emit('contacts/group-notifications', undefined);
    });
    ctx.on('client/group-title', ({ group, uin, title }) => contacts.applyGroupTitle(group, uin, title));
    ctx.on('client/group-member-increase', ({ group }) => {
      contacts.applyGroupMemberIncrease(group);
      ctx.emit('contacts/group-notifications', undefined);
    });
    ctx.on('client/group-member-decrease', ({ group, uin }) => {
      contacts.applyGroupMemberDecrease(group, uin);
      ctx.emit('contacts/group-notifications', undefined);
    });
    ctx.on('client/group-mute', ({ group, userUin, duration }) => {
      contacts.applyGroupMute(group, userUin, duration);
      void contacts.ensurePeer({ scene: 'group', uin: group });
    });
    ctx.on('client/group-whole-mute', ({ group, isMute }) => {
      contacts.applyGroupWholeMute(group, isMute);
      void contacts.ensurePeer({ scene: 'group', uin: group });
    });
    ctx.on('client/group-essence', ({ group }) => {
      void contacts.ensurePeer({ scene: 'group', uin: group });
    });
    ctx.on('client/group-name', ({ group, name }) => contacts.applyGroupName(group, name));
    ctx.on('client/group-msg-mask', ({ group, msgMask }) => contacts.applyGroupMsgMask(group, msgMask));
  },
});
