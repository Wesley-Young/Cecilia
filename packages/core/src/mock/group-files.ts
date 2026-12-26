import type { GroupFile, GroupFileList, GroupFolder } from '#core/model/group-file.ts';
import { self } from './contacts.ts';

type MockEntry = { kind: 'folder'; folder: GroupFolder } | { kind: 'file'; file: GroupFile };

export function getMockGroupFiles(
  group: number,
  folderId: string,
  startIndex: number,
  limit: number,
  uploadedIn: (targetFolderId: string) => GroupFile[],
  now: number,
): GroupFileList {
  const uploadedHere = uploadedIn(folderId);
  if (group !== 20001) {
    const start = Math.max(0, startIndex);
    const size = Math.max(1, limit);
    const files = uploadedHere.slice(start, start + size);
    return { folderId, folders: [], files, isEnd: start + size >= uploadedHere.length };
  }

  const day = 86_400;
  const makeFile = (
    id: string,
    name: string,
    size: number,
    uploaderUin: number,
    ageSeconds: number,
    expireDays = 0,
    downloadCount = 0,
  ): GroupFile => ({
    fileId: id,
    name,
    parentFolderId: folderId,
    size,
    expireTime: expireDays > 0 ? now + expireDays * day : 0,
    modifiedTime: now - ageSeconds,
    uploaderUin,
    uploadedTime: now - ageSeconds,
    downloadCount,
  });

  const paginate = (folders: GroupFolder[], files: GroupFile[]): GroupFileList => {
    const start = Math.max(0, startIndex);
    const size = Math.max(1, limit);
    const all: MockEntry[] = [
      ...folders.map((folder): MockEntry => ({ kind: 'folder', folder })),
      ...files.map((file): MockEntry => ({ kind: 'file', file })),
    ];
    const slice = all.slice(start, start + size);
    return {
      folderId,
      folders: slice.filter((entry) => entry.kind === 'folder').map((entry) => entry.folder),
      files: slice.filter((entry) => entry.kind === 'file').map((entry) => entry.file),
      isEnd: start + size >= all.length,
    };
  };

  if (folderId === '/') {
    const folders: GroupFolder[] = [
      {
        folderId: '/design-specs',
        parentFolderId: '/',
        name: '设计稿与规范',
        createdAt: now - 30 * day,
        modifiedAt: now - 2 * day,
        creatorUin: 10001,
        fileCount: 4 + uploadedIn('/design-specs').length,
      },
      {
        folderId: '/releases',
        parentFolderId: '/',
        name: '版本归档',
        createdAt: now - 60 * day,
        modifiedAt: now - 5 * day,
        creatorUin: 10004,
        fileCount: 3 + uploadedIn('/releases').length,
      },
      {
        folderId: '/temp-empty',
        parentFolderId: '/',
        name: '临时共享',
        createdAt: now - 10 * day,
        modifiedAt: now - 10 * day,
        creatorUin: 10003,
        fileCount: uploadedIn('/temp-empty').length,
      },
    ];
    const featured: GroupFile[] = [
      makeFile('/gf-arch-pdf', 'Cecilia 架构设计与协议说明_v2.4.pdf', 4_620_288, 10001, 1800, 0, 18),
      makeFile(
        '/gf-roadmap-docx',
        '2026年第四季度产品研发规划与版本排期详细清单（最终修订版）.docx',
        1_342_510,
        10004,
        7200,
        7,
        6,
      ),
      makeFile('/gf-bench-xlsx', '性能基准测试数据.xlsx', 518_400, 10002, day + 3600, 0, 11),
      makeFile('/gf-logs-zip', 'cecilia-logs-20261201.zip', 44_302_336, 10003, 2 * day, 3, 4),
      makeFile('/gf-demo-mp4', '交互动效录屏_高帧率.mp4', 134_217_728, 10001, 4 * day, 0, 9),
      makeFile('/gf-sound-flac', '提示音采样_母带.flac', 31_457_280, 10004, 6 * day, 0, 3),
      makeFile('/gf-code-tsx', 'SegmentView.tsx', 14_820, self.uin, 9 * day, 0, 2),
      makeFile('/gf-notes-txt', '更新日志.txt', 4_920, 10002, 14 * day, 0, 25),
    ];
    const extensions = ['pdf', 'md', 'xlsx', 'zip', 'png', 'json', 'txt', 'mp4'] as const;
    const topics = ['需求评审记录', '协议抓包样本', '界面切图合集', '构建产物归档', '周会纪要', '故障复盘报告'];
    const uploaders = [10001, 10002, 10003, 10004, self.uin];
    const generated: GroupFile[] = Array.from({ length: 64 }, (_, index) => {
      const number = String(index + 1).padStart(2, '0');
      const ext = extensions[index % extensions.length] ?? 'txt';
      const topic = topics[index % topics.length] ?? '资料归档';
      const uploader = uploaders[index % uploaders.length] ?? 10001;
      return makeFile(
        `/gf-archive-${number}`,
        `${topic}_${number}.${ext}`,
        24_576 + ((index * 197_113) % 18_000_000),
        uploader,
        (15 + index * 2) * day,
        index % 11 === 0 ? 5 : 0,
        (index * 3) % 29,
      );
    });
    return paginate(folders, [...uploadedHere, ...featured, ...generated]);
  }

  if (folderId === '/design-specs') {
    const files: GroupFile[] = [
      makeFile('/gf-review-pptx', '桌面端设计评审汇报.pptx', 9_845_120, 10001, 2 * day, 0, 14),
      makeFile('/gf-splash-psd', '启动页设计稿.psd', 19_482_100, 10004, 5 * day, 0, 7),
      makeFile('/gf-tokens-json', 'theme-tokens.json', 8_640, 10001, 8 * day, 0, 12),
      makeFile('/gf-icon-png', 'app-icon-1024.png', 412_800, 10003, 12 * day, 0, 19),
    ];
    return paginate([], [...uploadedHere, ...files]);
  }

  if (folderId === '/releases') {
    const files: GroupFile[] = [
      makeFile('/gf-dmg-040', 'Cecilia-0.4.0-arm64.dmg', 162_529_280, 10001, 5 * day, 0, 31),
      makeFile('/gf-dmg-030', 'Cecilia-0.3.0-arm64.dmg', 158_120_960, 10001, 35 * day, 0, 48),
      makeFile('/gf-checksum-txt', 'SHA256SUMS.txt', 1_240, 10004, 5 * day, 0, 10),
    ];
    return paginate([], [...uploadedHere, ...files]);
  }

  return paginate([], uploadedHere);
}
