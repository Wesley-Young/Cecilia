import { samePeer } from '@acidify/cecilia-core/model/peer';
import { maxDatalineFaceId } from '@acidify/cecilia-core/model/segment';
import { hashKey, useQuery } from '@tanstack/react-query';

import { resolvePeerAvatarUrl } from '@/lib/avatar';
import {
  getRecentNormalFaces,
  loadCustomFaceImage,
  recordRecentCustomFace,
  recordRecentMarketFace,
  recordRecentNormalFace,
  resolveCustomFaceSendPayload,
  resolveMarketFaceSendPayload,
  toSystemFaceItems,
  useCustomFaceAsset,
  useRecentCustomFaces,
} from '@/lib/faces';
import { core, coreClient, queryClient, shellClient } from '@/lib/rpc';
import { getActiveChatSession } from './chat-session';
import { openMediaImage, openMediaVideo, runAfterSend, runBeforeSend } from './registry';
import { assertExtensionPermission } from './state';
import type { DisposableBag, RendererExtensionContext } from './types';

function encodeBase64Bytes(bytes: Uint8Array) {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function decodeBase64Bytes(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function createChatContext(id: string, bag: DisposableBag): RendererExtensionContext['chat'] {
  return {
    listConversations: async () => {
      assertExtensionPermission(id, 'chat:read');
      return await queryClient.ensureQueryData(core.conversations.list.queryOptions());
    },
    useConversations: (options) => {
      assertExtensionPermission(id, 'chat:read');
      return useQuery({
        ...core.conversations.list.queryOptions(),
        enabled: options?.enabled ?? true,
      }).data;
    },
    onConversationsChange: (listener) => {
      assertExtensionPermission(id, 'chat:read');
      const listHash = hashKey(core.conversations.list.queryKey());
      return bag.add(
        queryClient.getQueryCache().subscribe((event) => {
          if (event.type !== 'updated' && event.type !== 'added' && event.type !== 'removed') return;
          if (event.query.queryHash !== listHash) return;
          try {
            listener(queryClient.getQueryData(core.conversations.list.queryKey()));
          } catch (error) {
            console.error(`[extension:${id}] conversations change listener failed`, error);
          }
        }),
      );
    },
    getConversation: async (peer) => {
      assertExtensionPermission(id, 'chat:read');
      const list = await queryClient.ensureQueryData(core.conversations.list.queryOptions());
      return list.find((item) => samePeer(item.peer, peer)) ?? null;
    },
    getMessages: async (peer, options) => {
      assertExtensionPermission(id, 'chat:read');
      const normalizedPeer = { scene: peer.scene, uin: peer.uin };
      return await coreClient.messages.history.query({
        peer: normalizedPeer,
        ...(options?.cursor != null ? { cursor: options.cursor } : {}),
      });
    },
    getMessagesAround: async (peer, seq, options) => {
      assertExtensionPermission(id, 'chat:read');
      const normalizedPeer = { scene: peer.scene, uin: peer.uin };
      return await coreClient.messages.historyAround.query({
        peer: normalizedPeer,
        seq,
        ...(options?.cursor != null ? { cursor: options.cursor } : {}),
        ...(options?.direction !== undefined ? { direction: options.direction } : {}),
      });
    },
    getMessagesByIds: async (peer, ids, options) => {
      assertExtensionPermission(id, 'chat:read');
      const uniqueIds = [...new Set(ids.filter((value) => Number.isInteger(value) && value > 0))];
      if (uniqueIds.length === 0) return [];
      return await coreClient.messages.byIds.query(
        { peer: { scene: peer.scene, uin: peer.uin }, ids: uniqueIds },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
    searchMessages: async (options) => {
      assertExtensionPermission(id, 'chat:read');
      return await coreClient.messages.search.query({
        query: options.query,
        ...(options.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
        ...(options.type !== undefined ? { type: options.type } : {}),
        ...(options.startTime !== undefined ? { startTime: options.startTime } : {}),
        ...(options.endTime !== undefined ? { endTime: options.endTime } : {}),
        ...(options.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
        ...(options.cursor != null ? { cursor: options.cursor } : {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
      });
    },
    scanLocalMessages: async (options) => {
      assertExtensionPermission(id, 'chat:read');
      return await coreClient.messages.scanLocal.query(
        {
          ...(options?.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
          ...(options?.startTime !== undefined ? { startTime: options.startTime } : {}),
          ...(options?.endTime !== undefined ? { endTime: options.endTime } : {}),
          ...(options?.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
          ...(options?.includeRecalled !== undefined ? { includeRecalled: options.includeRecalled } : {}),
          ...(options?.includeNotices !== undefined ? { includeNotices: options.includeNotices } : {}),
          ...(options?.includeReactions !== undefined ? { includeReactions: options.includeReactions } : {}),
          ...(options?.order !== undefined ? { order: options.order } : {}),
          ...(options?.cursor != null ? { cursor: options.cursor } : {}),
          ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
    countLocalMessages: async (options) => {
      assertExtensionPermission(id, 'chat:read');
      return await coreClient.messages.countLocal.query(
        {
          ...(options?.peer ? { peer: { scene: options.peer.scene, uin: options.peer.uin } } : {}),
          ...(options?.scene !== undefined ? { scene: options.scene } : {}),
          ...(options?.startTime !== undefined ? { startTime: options.startTime } : {}),
          ...(options?.endTime !== undefined ? { endTime: options.endTime } : {}),
          ...(options?.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
          ...(options?.includeRecalled !== undefined ? { includeRecalled: options.includeRecalled } : {}),
          ...(options?.includeNotices !== undefined ? { includeNotices: options.includeNotices } : {}),
        },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
    countLocalMessagesByPeer: async (options) => {
      assertExtensionPermission(id, 'chat:read');
      return await coreClient.messages.countLocalByPeer.query(
        {
          ...(options?.scene !== undefined ? { scene: options.scene } : {}),
          ...(options?.startTime !== undefined ? { startTime: options.startTime } : {}),
          ...(options?.endTime !== undefined ? { endTime: options.endTime } : {}),
          ...(options?.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
          ...(options?.includeRecalled !== undefined ? { includeRecalled: options.includeRecalled } : {}),
          ...(options?.includeNotices !== undefined ? { includeNotices: options.includeNotices } : {}),
        },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
    listSearchSenders: async (peer, options) => {
      assertExtensionPermission(id, 'chat:read');
      const normalizedPeer = { scene: peer.scene, uin: peer.uin };
      if (!options?.signal) {
        return await queryClient.ensureQueryData(core.messages.searchSenders.queryOptions({ peer: normalizedPeer }));
      }
      return await coreClient.messages.searchSenders.query({ peer: normalizedPeer }, { signal: options.signal });
    },
    getSearchActiveDates: async (options) => {
      assertExtensionPermission(id, 'chat:read');
      return await coreClient.messages.searchActiveDates.query(
        {
          peer: { scene: options.peer.scene, uin: options.peer.uin },
          windows: options.windows.map((window) => ({
            date: window.date,
            startTime: window.startTime,
            endTime: window.endTime,
          })),
          ...(options.type !== undefined ? { type: options.type } : {}),
          ...(options.senderUins && options.senderUins.length > 0 ? { senderUins: [...options.senderUins] } : {}),
        },
        options.signal ? { signal: options.signal } : undefined,
      );
    },
    getForwardedMessages: async (resId, options) => {
      assertExtensionPermission(id, 'chat:read');
      const normalizedResId = resId.trim();
      if (!normalizedResId) {
        throw new Error('合并转发 resId 不能为空');
      }
      if (!options?.signal) {
        return await queryClient.ensureQueryData(
          core.messages.forwarded.queryOptions({ resId: normalizedResId }, { staleTime: Number.POSITIVE_INFINITY }),
        );
      }
      return await coreClient.messages.forwarded.query({ resId: normalizedResId }, { signal: options.signal });
    },
    send: async (peer, content, options) => {
      assertExtensionPermission(id, 'chat:write');
      const normalizedPeer = { scene: peer.scene, uin: peer.uin };
      const source = options?.source ?? 'extension';
      const reply = options?.reply ?? undefined;
      const pipeline = await runBeforeSend({
        peer: normalizedPeer,
        source,
        content,
        ...(reply !== undefined ? { reply } : {}),
      });
      if (pipeline.cancelled) {
        throw new Error(pipeline.reason || '消息发送被拦截');
      }
      const message = await coreClient.messages.send.mutate({
        peer: normalizedPeer,
        content: pipeline.content,
        ...(reply !== undefined ? { reply } : {}),
      });
      const session = getActiveChatSession();
      if (session && samePeer(session.peer, normalizedPeer)) {
        session.notifyMessageSent(message);
      }
      runAfterSend({
        peer: normalizedPeer,
        source,
        content: pipeline.content,
        ...(reply !== undefined ? { reply } : {}),
        message,
      });
      return message;
    },
    repeat: async (peer, messageId) => {
      assertExtensionPermission(id, 'chat:write');
      const normalizedPeer = { scene: peer.scene, uin: peer.uin };
      const sent = await coreClient.messages.repeat.mutate({
        peer: normalizedPeer,
        messageId,
      });
      const session = getActiveChatSession();
      if (session && samePeer(session.peer, normalizedPeer)) {
        session.notifyMessageSent(sent);
      }
      return sent;
    },
    toggleReaction: async (peer, seq, code, type, isAdd) => {
      assertExtensionPermission(id, 'chat:write');
      await coreClient.messages.setReaction.mutate({
        peer: { scene: peer.scene, uin: peer.uin },
        seq,
        code,
        type,
        isAdd,
      });
    },
    recall: async (peer, seq) => {
      assertExtensionPermission(id, 'chat:write');
      await coreClient.messages.recall.mutate({
        peer: { scene: peer.scene, uin: peer.uin },
        seq,
      });
    },
    getRawMessage: async (peer, seq, options) => {
      assertExtensionPermission(id, 'chat:raw');
      const raw: unknown = await coreClient.messages.rawProtobuf.query(
        { peer: { scene: peer.scene, uin: peer.uin }, seq },
        options?.signal ? { signal: options.signal } : undefined,
      );
      if (raw instanceof Uint8Array) return raw;
      if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
      throw new Error('返回了无效的 Protobuf 字节数据');
    },
  };
}

export function createContactsContext(id: string): RendererExtensionContext['contacts'] {
  return {
    listFriends: async () => {
      assertExtensionPermission(id, 'contacts:read');
      return await queryClient.ensureQueryData(core.contacts.friends.queryOptions());
    },
    getFriend: async (uin) => {
      assertExtensionPermission(id, 'contacts:read');
      return await queryClient.ensureQueryData(core.contacts.friend.queryOptions({ uin }));
    },
    listFriendCategories: async () => {
      assertExtensionPermission(id, 'contacts:read');
      return await queryClient.ensureQueryData(core.contacts.categories.queryOptions());
    },
    listGroups: async () => {
      assertExtensionPermission(id, 'contacts:read');
      return await queryClient.ensureQueryData(core.contacts.groups.queryOptions());
    },
    getGroup: async (uin) => {
      assertExtensionPermission(id, 'contacts:read');
      return await queryClient.ensureQueryData(core.contacts.group.queryOptions({ uin }));
    },
    getGroupMembers: async (group) => {
      assertExtensionPermission(id, 'contacts:read');
      return await queryClient.ensureQueryData(core.contacts.members.queryOptions({ group }));
    },
    getCachedGroupMembers: async (group, options) => {
      assertExtensionPermission(id, 'contacts:read');
      return await coreClient.contacts.cachedMembers.query(
        { group },
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
    listCachedMemberGroups: async (options) => {
      assertExtensionPermission(id, 'contacts:read');
      return await coreClient.contacts.cachedMemberGroups.query(
        undefined,
        options?.signal ? { signal: options.signal } : undefined,
      );
    },
    getUserProfile: async (uin, options) => {
      assertExtensionPermission(id, 'contacts:read');
      if (!options?.signal) {
        return await queryClient.ensureQueryData(core.contacts.profile.queryOptions({ uin }));
      }
      return await coreClient.contacts.profile.query({ uin }, { signal: options.signal });
    },
    getGroupCategories: async () => {
      assertExtensionPermission(id, 'contacts:read');
      return await queryClient.ensureQueryData(core.contacts.groupCategories.queryOptions());
    },
    setFriendRemark: async (uin, remark) => {
      assertExtensionPermission(id, 'contacts:write');
      await coreClient.contacts.setFriendRemark.mutate({ uin, remark });
    },
    createFriendCategory: async (name) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.createFriendCategory.mutate({ name });
    },
    renameFriendCategory: async (categoryId, name) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.renameFriendCategory.mutate({ categoryId, name });
    },
    deleteFriendCategory: async (categoryId) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.deleteFriendCategory.mutate({ categoryId });
    },
    reorderFriendCategories: async (categoryIds) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.reorderFriendCategories.mutate({ categoryIds: [...categoryIds] });
    },
    setFriendCategory: async (uin, categoryId) => {
      assertExtensionPermission(id, 'contacts:write');
      await coreClient.contacts.setFriendCategory.mutate({ uin, categoryId });
    },
    setFriendCategoryMembers: async (categoryId, friendUins) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.setFriendCategoryMembers.mutate({
        categoryId,
        friendUins: [...friendUins],
      });
    },
    createGroupCategory: async (name) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.createGroupCategory.mutate({ name });
    },
    renameGroupCategory: async (categoryId, name) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.renameGroupCategory.mutate({ categoryId, name });
    },
    deleteGroupCategory: async (categoryId) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.deleteGroupCategory.mutate({ categoryId });
    },
    reorderGroupCategories: async (categoryIds) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.reorderGroupCategories.mutate({ categoryIds: [...categoryIds] });
    },
    setGroupCategory: async (group, categoryId) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.setGroupCategory.mutate({ group, categoryId });
    },
    setGroupCategoryMembers: async (categoryId, groupUins) => {
      assertExtensionPermission(id, 'contacts:write');
      return await coreClient.contacts.setGroupCategoryMembers.mutate({
        categoryId,
        groupUins: [...groupUins],
      });
    },
  };
}

export function createFacesContext(id: string): RendererExtensionContext['faces'] {
  return {
    getCachedSystemFaces: (options) => {
      const catalog = queryClient.getQueryData(core.faces.catalog.queryKey());
      if (!catalog) return undefined;
      const maxFaceId = options?.peer?.scene === 'dataline' ? maxDatalineFaceId : undefined;
      return toSystemFaceItems(catalog, maxFaceId);
    },
    listSystemFaces: async (options) => {
      const catalog = await queryClient.ensureQueryData(core.faces.catalog.queryOptions());
      const maxFaceId = options?.peer?.scene === 'dataline' ? maxDatalineFaceId : undefined;
      return toSystemFaceItems(catalog, maxFaceId);
    },
    getRecentSystemFaces: () => getRecentNormalFaces(),
    recordRecentSystemFace: (faceId) => recordRecentNormalFace(faceId),
    useCustomFaces: (options) => {
      assertExtensionPermission(id, 'media:read');
      return useQuery(core.faces.customList.queryOptions(undefined, { enabled: options?.enabled ?? true })).data;
    },
    useMarketFaces: (options) => {
      assertExtensionPermission(id, 'media:read');
      return useQuery(core.faces.marketCatalog.queryOptions(undefined, { enabled: options?.enabled ?? true })).data;
    },
    useCustomFaceAsset: (url, options) => {
      assertExtensionPermission(id, 'media:read');
      return useCustomFaceAsset(url, options?.enabled ?? true);
    },
    useRecentStickers: () => useRecentCustomFaces(),
    recordRecentCustomFace: (resId) => recordRecentCustomFace(resId),
    recordRecentMarketFace: (face) => recordRecentMarketFace(face),
    resolveCustomFaceSend: async (face, asset) => {
      assertExtensionPermission(id, 'media:read');
      return await resolveCustomFaceSendPayload(face, asset);
    },
    resolveMarketFaceSend: async (face) => {
      assertExtensionPermission(id, 'media:read');
      return await resolveMarketFaceSendPayload(face);
    },
    loadCustomFaceInlineImage: async (face, asset) => {
      assertExtensionPermission(id, 'media:read');
      const loaded = await loadCustomFaceImage(face.url, asset);
      return {
        type: 'image',
        file: loaded.blob,
        format: loaded.format,
        width: loaded.width,
        height: loaded.height,
        subType: 'sticker',
      };
    },
  };
}

export function createMediaContext(id: string): RendererExtensionContext['media'] {
  return {
    openImage: (image) => openMediaImage(image),
    openVideo: (segment, posterSrc) => openMediaVideo(segment, posterSrc),
    getAvatarUrl: (peer, options) => resolvePeerAvatarUrl(peer, options),
    resolveUrl: async (segment, context) => {
      assertExtensionPermission(id, 'media:read');
      switch (segment.type) {
        case 'image':
          return await coreClient.media.imageUrl.query({ fileId: segment.fileId });
        case 'video':
          return await coreClient.media.videoUrl.query({ fileId: segment.fileId });
        case 'record':
          return await coreClient.media.recordUrl.query({ fileId: segment.fileId });
        case 'file':
          if (!context?.peer) {
            throw new Error('解析文件链接需要提供会话 context.peer');
          }
          return await coreClient.media.fileUrl.query({
            peer: { scene: context.peer.scene, uin: context.peer.uin },
            fileId: segment.fileId,
            hash: segment.hash,
            outgoing: context.outgoing ?? false,
          });
      }
    },
    read: async (target, options) => {
      assertExtensionPermission(id, 'media:read');
      const response = await fetch('/api/ext-media', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          extensionId: id,
          target,
          ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
        }),
        signal: options?.signal,
      });
      if (!response.ok) {
        let message = '读取媒体失败';
        try {
          const payload = (await response.json()) as { message?: unknown };
          if (typeof payload.message === 'string' && payload.message.trim()) {
            message = payload.message;
          }
        } catch {
          // Fall back to default error message when body is not JSON.
        }
        throw new Error(message);
      }
      const data = new Uint8Array(await response.arrayBuffer());
      const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
      const rawFileName = response.headers.get('x-cecilia-media-filename');
      let fileName: string | undefined;
      if (rawFileName) {
        try {
          fileName = decodeURIComponent(rawFileName);
        } catch {
          fileName = rawFileName;
        }
      }
      return { data, mimeType, ...(fileName ? { fileName } : {}) };
    },
    saveImage: async (data, options) => {
      let body: Blob;
      if (data instanceof Blob) {
        if (data.size === 0) throw new Error('图片内容为空');
        body = data;
      } else {
        if (!(data instanceof Uint8Array) || data.byteLength === 0) {
          throw new Error('无效的图片数据');
        }
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        body = new Blob([copy]);
      }
      const headers: Record<string, string> = {};
      if (options?.suggestedName?.trim()) {
        headers['x-cecilia-suggested-name'] = encodeURIComponent(options.suggestedName.trim());
      }
      const response = await fetch('/api/ext-save-image', {
        method: 'POST',
        headers,
        body,
      });
      if (!response.ok) {
        let message = '保存图片失败';
        try {
          const payload = (await response.json()) as { message?: unknown };
          if (typeof payload.message === 'string' && payload.message.trim()) {
            message = payload.message;
          }
        } catch {
          // Fall back to default message when response body is not JSON.
        }
        throw new Error(message);
      }
      const result = (await response.json()) as { saved?: unknown; fileName?: unknown };
      return {
        saved: result.saved === true,
        ...(typeof result.fileName === 'string' && result.fileName ? { fileName: result.fileName } : {}),
      };
    },
    encodeVoice: async (input, options) => {
      if (!(input instanceof Uint8Array) || input.byteLength === 0) {
        throw new Error('无效的音频数据');
      }
      const dataBase64 = encodeBase64Bytes(input);
      const encoded =
        options.format === 'wav'
          ? await shellClient.media.encodeVoice.mutate({ format: 'wav', dataBase64 })
          : await shellClient.media.encodeVoice.mutate({
              format: 'pcm',
              dataBase64,
              sampleRate: options.sampleRate,
            });
      return {
        data: decodeBase64Bytes(encoded.silkBase64),
        duration: encoded.duration,
        ...(encoded.waveform ? { waveform: encoded.waveform } : {}),
      };
    },
    decodeVoice: async (silk, options) => {
      if (!(silk instanceof Uint8Array) || silk.byteLength === 0) {
        throw new Error('无效的语音数据');
      }
      const decoded = await shellClient.media.decodeVoice.mutate({
        silkBase64: encodeBase64Bytes(silk),
        ...(options?.sampleRate !== undefined ? { sampleRate: options.sampleRate } : {}),
        ...(options?.format !== undefined ? { format: options.format } : {}),
      });
      return {
        data: decodeBase64Bytes(decoded.dataBase64),
        duration: decoded.duration,
        sampleRate: decoded.sampleRate,
        format: decoded.format,
      };
    },
  };
}
