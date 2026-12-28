import { defineConfig } from 'bumpp';
import { runGitCliff } from 'git-cliff';

import { execFileSync } from 'node:child_process';
import path from 'node:path';

export default defineConfig({
  files: ['package.json', 'packages/*/package.json', 'plugins/*/package.json'],
  commit: 'Release v%s',
  // Git tag and GitHub Release are created by .github/workflows/build-app.yml
  // after cross-platform builds, notarization, and Docker smoke tests succeed.
  tag: false,
  push: true,
  noGitCheck: false,
  printCommits: true,
  async execute(operation) {
    const cwd = operation.options.cwd;
    const nextTag = `v${operation.state.newVersion}`;
    const changelogPath = path.resolve(cwd, 'CHANGELOG.md');

    await runGitCliff({ tag: nextTag, output: 'CHANGELOG.md' }, { cwd, stdio: 'inherit' });

    if (operation.options.commit) {
      execFileSync('git', ['add', 'CHANGELOG.md'], {
        cwd,
        stdio: 'inherit',
      });
      if (!operation.state.updatedFiles.includes(changelogPath)) {
        operation.update({
          updatedFiles: [...operation.state.updatedFiles, changelogPath],
        });
      }
    }
  },
});
