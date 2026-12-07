/** One file stored in a group's shared file system. */
export interface GroupFile {
  fileId: string;
  name: string;
  parentFolderId: string;
  size: number;
  /** Unix timestamp in seconds when the file expires; 0 means permanent. */
  expireTime: number;
  /** Unix timestamp in seconds of the last modification. */
  modifiedTime: number;
  uploaderUin: number;
  /** Unix timestamp in seconds when the file was uploaded. */
  uploadedTime: number;
  downloadCount: number;
}

/** One folder in a group's shared file system. */
export interface GroupFolder {
  folderId: string;
  parentFolderId: string;
  name: string;
  /** Unix timestamp in seconds when the folder was created. */
  createdAt: number;
  /** Unix timestamp in seconds of the last modification. */
  modifiedAt: number;
  creatorUin: number;
  fileCount: number;
}

/** One page of contents in a single directory of a group's file system. */
export interface GroupFileList {
  folderId: string;
  folders: GroupFolder[];
  files: GroupFile[];
  isEnd: boolean;
}
