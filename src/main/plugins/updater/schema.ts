export type UpdateErrorStage = 'check' | 'download' | 'apply';

export type UpdateDownloadStage = 'downloading' | 'patching';

export type UpdateState =
  | { kind: 'unsupported'; reason: 'dev' | 'not-installed' }
  | { kind: 'idle'; lastCheckedAt: number | null }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; lastCheckedAt: number }
  | {
      kind: 'available';
      version: string;
      size: number;
      isDelta: boolean;
      notesMarkdown: string;
      releaseUrl: string;
    }
  | { kind: 'downloading'; version: string; progress: number; stage: UpdateDownloadStage }
  | { kind: 'ready'; version: string; notesMarkdown: string; releaseUrl: string }
  | { kind: 'error'; stage: UpdateErrorStage; message: string };

/** Whether a semver version string carries a prerelease identifier (e.g. `0.6.0-beta.1`). */
export function isPrereleaseVersion(version: string): boolean {
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-/.test(version);
}

/** Builds the GitHub release page URL for a version tag. */
export function releaseUrlFor(repoUrl: string, version: string): string {
  const base = repoUrl.replace(/\/+$/, '');
  const tag = version.startsWith('v') ? version : `v${version}`;
  return `${base}/releases/tag/${encodeURIComponent(tag)}`;
}
