import type { ContactService } from '@acidify/cecilia-core/contacts/service';
import {
  groupMsgMasks,
  isValidMuteDuration,
  maxFriendCategoryNameLength,
  maxGroupAnnouncementLength,
  maxGroupCategoryNameLength,
  maxMemberTitleBytes,
  maxServerCategoryId,
  utf8ByteLength,
} from '@acidify/cecilia-core/model/contact';
import { imageFormats, maxImageSize } from '@acidify/cecilia-core/model/segment';
import { z } from 'zod';

import { publicProcedure } from '../procedures.ts';

const uin = z.number().int().positive();
const categoryId = z.number().int().min(0).max(maxServerCategoryId);
const categoryName = z
  .string()
  .trim()
  .min(1, '分组名称不能为空')
  .max(maxFriendCategoryNameLength, `分组名称不能超过 ${maxFriendCategoryNameLength} 个字符`);
const groupCategoryId = z.string().trim().min(1, '无效的群聊分组').max(64, '无效的群聊分组');
const groupCategoryName = z
  .string()
  .trim()
  .min(1, '分组名称不能为空')
  .max(maxGroupCategoryNameLength, `分组名称不能超过 ${maxGroupCategoryNameLength} 个字符`);
const announcementId = z.string().trim().min(1, '无效的群公告').max(256, '无效的群公告');
const announcementContent = z
  .string()
  .trim()
  .min(1, '公告内容不能为空')
  .max(maxGroupAnnouncementLength, `公告内容不能超过 ${maxGroupAnnouncementLength} 个字`);
const announcementImageData = z
  .custom<Uint8Array>((value): value is Uint8Array => value instanceof Uint8Array, '无效的图片数据')
  .refine((data) => data.byteLength > 0, '图片数据不能为空')
  .refine((data) => data.byteLength <= maxImageSize, '公告图片不能超过 30 MB');
const announcementImageUpload = z.object({
  data: announcementImageData,
  format: z.enum(imageFormats).optional(),
});
const editAnnouncementImage = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('keep') }),
  z.object({ kind: z.literal('none') }),
  z.object({
    kind: z.literal('upload'),
    data: announcementImageData,
    format: z.enum(imageFormats).optional(),
  }),
]);

export function contactRoutes(contacts: ContactService) {
  return {
    friends: publicProcedure.query(() => contacts.listFriends()),
    categories: publicProcedure.query(() => contacts.listFriendCategories()),
    groups: publicProcedure.query(() => contacts.listGroups()),
    /** Local per-profile group categories and group-to-category assignments. */
    groupCategories: publicProcedure.query(() => contacts.getGroupCategories()),
    /** Creates a new local group category. */
    createGroupCategory: publicProcedure
      .input(z.object({ name: groupCategoryName }))
      .mutation(({ input }) => contacts.createGroupCategory(input.name)),
    /** Renames an existing local group category. */
    renameGroupCategory: publicProcedure
      .input(z.object({ categoryId: groupCategoryId, name: groupCategoryName }))
      .mutation(({ input }) => contacts.renameGroupCategory(input.categoryId, input.name)),
    /** Deletes a local group category and returns its groups to ungrouped. */
    deleteGroupCategory: publicProcedure
      .input(z.object({ categoryId: groupCategoryId }))
      .mutation(({ input }) => contacts.deleteGroupCategory(input.categoryId)),
    /** Saves a new display order for local group categories. */
    reorderGroupCategories: publicProcedure
      .input(z.object({ categoryIds: z.array(groupCategoryId).min(1) }))
      .mutation(({ input }) => contacts.reorderGroupCategories(input.categoryIds)),
    /** Assigns a group chat to a local category, or ungroups it when `categoryId` is `null`. */
    setGroupCategory: publicProcedure
      .input(z.object({ group: uin, categoryId: groupCategoryId.nullable() }))
      .mutation(({ input }) => contacts.setGroupCategory(input.group, input.categoryId)),
    /** Replaces all groups assigned to a local group category. */
    setGroupCategoryMembers: publicProcedure
      .input(z.object({ categoryId: groupCategoryId, groupUins: z.array(uin) }))
      .mutation(({ input }) => contacts.setGroupCategoryMembers(input.categoryId, input.groupUins)),
    /** Forces a fresh fetch of server friend categories. */
    refreshCategories: publicProcedure.mutation(() => contacts.refreshFriendCategories()),
    /** Creates a new server friend category. */
    createFriendCategory: publicProcedure
      .input(z.object({ name: categoryName }))
      .mutation(({ input }) => contacts.createFriendCategory(input.name)),
    /** Renames an existing server friend category. */
    renameFriendCategory: publicProcedure
      .input(z.object({ categoryId, name: categoryName }))
      .mutation(({ input }) => contacts.renameFriendCategory(input.categoryId, input.name)),
    /** Deletes a non-default server friend category. */
    deleteFriendCategory: publicProcedure
      .input(z.object({ categoryId }))
      .mutation(({ input }) => contacts.deleteFriendCategory(input.categoryId)),
    /** Saves a new server friend category display order. */
    reorderFriendCategories: publicProcedure
      .input(z.object({ categoryIds: z.array(categoryId).min(1) }))
      .mutation(({ input }) => contacts.reorderFriendCategories(input.categoryIds)),
    /** Forces a fresh fetch from the server, or silently refreshes stale lists when `ifStale` is true. */
    refresh: publicProcedure
      .input(
        z
          .object({
            scope: z.enum(['friends', 'groups']).optional(),
            ifStale: z.boolean().default(false),
          })
          .default({ ifStale: false }),
      )
      .mutation(({ input }) => contacts.sync({ scope: input.scope, ifStale: input.ifStale })),
    /** Null until the friend list has loaded, or for someone who is no longer a friend. */
    friend: publicProcedure.input(z.object({ uin })).query(({ input }) => contacts.friend(input.uin) ?? null),
    profile: publicProcedure.input(z.object({ uin })).query(({ input }) => contacts.profile(input.uin)),
    profileByUid: publicProcedure
      .input(z.object({ uid: z.string().min(1).max(256) }))
      .query(({ input }) => contacts.profileByUid(input.uid)),
    /** Null until the group list has loaded, or for a group this account has left. */
    group: publicProcedure.input(z.object({ uin })).query(({ input }) => contacts.group(input.uin) ?? null),
    members: publicProcedure.input(z.object({ group: uin })).query(({ input }) => contacts.membersOf(input.group)),
    /** Currently cached group members without triggering a server fetch (`null` when uncached). */
    cachedMembers: publicProcedure
      .input(z.object({ group: uin }))
      .query(({ input }) => contacts.cachedMembersOf(input.group)),
    /** Group UINs whose member lists are currently cached in memory. */
    cachedMemberGroups: publicProcedure.query(() => contacts.listCachedMemberGroupUins()),
    /** A group's member level/title visibility flags and configured level names. */
    memberLevelInfo: publicProcedure
      .input(z.object({ group: uin }))
      .query(({ input }) => contacts.memberLevelInfoOf(input.group)),
    /** Forces a fresh fetch of a group's member list from the server. */
    refreshMembers: publicProcedure
      .input(z.object({ group: uin }))
      .mutation(({ input }) => contacts.refreshMembers(input.group)),
    announcements: publicProcedure
      .input(z.object({ group: uin }))
      .query(({ input }) => contacts.announcementsOf(input.group)),
    /** Publishes a new announcement in a group (owner/admin only). */
    createAnnouncement: publicProcedure
      .input(
        z.object({
          group: uin,
          content: announcementContent,
          image: announcementImageUpload.optional(),
          isPinned: z.boolean().optional(),
          confirmRequired: z.boolean().optional(),
          showTipWindow: z.boolean().optional(),
          showEditCard: z.boolean().optional(),
        }),
      )
      .mutation(({ input }) =>
        contacts.createAnnouncement(input.group, {
          content: input.content,
          ...(input.image ? { image: input.image } : {}),
          ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
          ...(input.confirmRequired !== undefined ? { confirmRequired: input.confirmRequired } : {}),
          ...(input.showTipWindow !== undefined ? { showTipWindow: input.showTipWindow } : {}),
          ...(input.showEditCard !== undefined ? { showEditCard: input.showEditCard } : {}),
        }),
      ),
    /** Edits an existing group announcement by deleting the original and publishing a replacement (owner/admin only). */
    editAnnouncement: publicProcedure
      .input(
        z.object({
          group: uin,
          announcementId,
          content: announcementContent,
          image: editAnnouncementImage,
          isPinned: z.boolean().optional(),
          confirmRequired: z.boolean().optional(),
          showTipWindow: z.boolean().optional(),
          showEditCard: z.boolean().optional(),
        }),
      )
      .mutation(({ input }) =>
        contacts.editAnnouncement(input.group, input.announcementId, {
          content: input.content,
          image: input.image,
          ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
          ...(input.confirmRequired !== undefined ? { confirmRequired: input.confirmRequired } : {}),
          ...(input.showTipWindow !== undefined ? { showTipWindow: input.showTipWindow } : {}),
          ...(input.showEditCard !== undefined ? { showEditCard: input.showEditCard } : {}),
        }),
      ),
    /** Permanently deletes one published group announcement (owner/admin only). */
    deleteAnnouncement: publicProcedure
      .input(z.object({ group: uin, announcementId }))
      .mutation(({ input }) => contacts.deleteAnnouncement(input.group, input.announcementId)),
    /** Unread counts of unseen actionable friend and group requests. */
    notificationUnread: publicProcedure.query(() => contacts.notificationUnreadCounts()),
    /** Marks regular friend or group notifications as seen up to the latest loaded entry. */
    markNotificationsRead: publicProcedure
      .input(z.object({ scene: z.enum(['friend', 'group']) }))
      .mutation(({ input }) => contacts.markNotificationsRead(input.scene)),
    friendNotifications: publicProcedure
      .input(
        z
          .object({
            isFiltered: z.boolean().default(false),
            limit: z.number().int().min(1).max(100).default(80),
          })
          .default({ isFiltered: false, limit: 80 }),
      )
      .query(({ input }) => contacts.friendNotifications(input.isFiltered, input.limit)),
    handleFriendRequest: publicProcedure
      .input(
        z.object({
          initiatorUid: z.string().min(1),
          accept: z.boolean(),
          isFiltered: z.boolean().default(false),
          initiatorUin: uin.optional(),
          remark: z.string().trim().optional(),
          categoryId: z.number().int().min(0).max(maxServerCategoryId).optional(),
        }),
      )
      .mutation(({ input }) =>
        contacts.handleFriendRequest(input.initiatorUid, input.accept, input.isFiltered, {
          initiatorUin: input.initiatorUin,
          remark: input.remark,
          categoryId: input.categoryId,
        }),
      ),
    /** Cursor-paginated group notifications; `cursor` is the sequence returned by the previous page. */
    groupNotifications: publicProcedure
      .input(
        z.object({
          cursor: z.string().regex(/^\d+$/).nullish(),
          isFiltered: z.boolean().default(false),
          count: z.number().int().min(1).max(50).default(20),
        }),
      )
      .query(async ({ input }) => {
        const page = await contacts.groupNotifications(input.cursor ?? undefined, input.isFiltered, input.count);
        return { ...page, nextCursor: page.nextSequence };
      }),
    handleGroupRequest: publicProcedure
      .input(
        z.object({
          group: uin,
          seq: z.string().regex(/^\d+$/),
          type: z.enum(['join-request', 'invited-join-request']),
          accept: z.boolean(),
          isFiltered: z.boolean().default(false),
          reason: z.string().trim().max(200).optional(),
        }),
      )
      .mutation(({ input }) =>
        contacts.handleGroupRequest(
          input.group,
          input.seq,
          input.type,
          input.accept,
          input.isFiltered,
          input.reason ?? '',
        ),
      ),
    handleGroupInvitation: publicProcedure
      .input(
        z.object({
          group: uin,
          seq: z.string().regex(/^\d+$/),
          accept: z.boolean(),
        }),
      )
      .mutation(({ input }) => contacts.handleGroupInvitation(input.group, input.seq, input.accept)),
    setGroupMsgMask: publicProcedure
      .input(z.object({ group: uin, msgMask: z.enum(groupMsgMasks) }))
      .mutation(({ input }) => contacts.setGroupMsgMask(input.group, input.msgMask)),
    /** An empty remark clears it. */
    setFriendRemark: publicProcedure
      .input(z.object({ uin, remark: z.string().trim() }))
      .mutation(({ input }) => contacts.setFriendRemark(input.uin, input.remark)),
    /** Moves a friend into another server friend category. */
    setFriendCategory: publicProcedure
      .input(z.object({ uin, categoryId: z.number().int().min(0).max(maxServerCategoryId) }))
      .mutation(({ input }) => contacts.setFriendCategory(input.uin, input.categoryId)),
    /** Replaces all non-robot friends assigned to a server friend category. */
    setFriendCategoryMembers: publicProcedure
      .input(z.object({ categoryId, friendUins: z.array(uin) }))
      .mutation(({ input }) => contacts.setFriendCategoryMembers(input.categoryId, input.friendUins)),
    /** An empty card clears it. */
    setMemberCard: publicProcedure
      .input(z.object({ group: uin, uin, card: z.string().trim() }))
      .mutation(({ input }) => contacts.setMemberCard(input.group, input.uin, input.card)),
    /** An empty title clears it; QQ limits special titles to 18 UTF-8 bytes. */
    setMemberTitle: publicProcedure
      .input(
        z.object({
          group: uin,
          uin,
          title: z
            .string()
            .trim()
            .refine((value) => utf8ByteLength(value) <= maxMemberTitleBytes, {
              message: `群头衔不能超过 ${maxMemberTitleBytes} 个字节`,
            }),
        }),
      )
      .mutation(({ input }) => contacts.setMemberTitle(input.group, input.uin, input.title)),
    /** Mutes a group member for `duration` seconds (`0` unmutes); non-zero durations are 1 minute to 30 days. */
    setMemberMute: publicProcedure
      .input(
        z.object({
          group: uin,
          uin,
          duration: z.number().int().refine(isValidMuteDuration, { message: '禁言时长须在 1 分钟至 30 天之间' }),
        }),
      )
      .mutation(({ input }) => contacts.setMemberMute(input.group, input.uin, input.duration)),
  };
}
