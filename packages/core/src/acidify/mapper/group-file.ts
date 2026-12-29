import type { GroupFileEntry, GroupFileSystemList, GroupFolderEntry } from '@acidify/core';

import type { GroupFile, GroupFileList, GroupFolder } from '#core/model/group-file.ts';

function toGroupFile(file: GroupFileEntry): GroupFile {
  return {
    fileId: file.fileId,
    name: file.fileName,
    parentFolderId: file.parentFolderId,
    size: Number(file.fileSize),
    expireTime: Number(file.expireTime),
    modifiedTime: Number(file.modifiedTime),
    uploaderUin: Number(file.uploaderUin),
    uploadedTime: Number(file.uploadedTime),
    downloadCount: file.downloadedTimes,
  };
}

function toGroupFolder(folder: GroupFolderEntry): GroupFolder {
  return {
    folderId: folder.folderId,
    parentFolderId: folder.parentFolderId,
    name: folder.folderName,
    createdAt: Number(folder.createTime),
    modifiedAt: Number(folder.modifiedTime),
    creatorUin: Number(folder.creatorUin),
    fileCount: folder.totalFileCount,
  };
}

export function toGroupFileList(folderId: string, result: GroupFileSystemList): GroupFileList {
  return {
    folderId,
    folders: result.folders.map(toGroupFolder),
    files: result.files.map(toGroupFile),
    isEnd: result.isEnd,
  };
}
