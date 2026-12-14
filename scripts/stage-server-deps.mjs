#!/usr/bin/env node

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const targetDir = resolve(process.argv[2] ?? 'out/server-runtime');
const serverDir = resolve('packages/server');
const bundlePath = join(serverDir, 'dist/index.mjs');

if (!existsSync(bundlePath)) {
  throw new Error(`Server bundle not found at ${bundlePath}. Run "pnpm build:server" first.`);
}

// Keep runtime dependencies strictly scoped to the external packages allowed by `tsdown.config.ts`.
const rootExternals = ['@acidify/core'];

function findPackageDir(pkgName, fromDir) {
  let dir = fromDir;
  while (true) {
    const candidate = join(dir, 'node_modules', pkgName, 'package.json');
    if (existsSync(candidate)) {
      return realpathSync(dirname(candidate));
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`Cannot resolve package "${pkgName}" from ${fromDir}`);
    }
    dir = parent;
  }
}

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });
cpSync(bundlePath, join(targetDir, 'index.mjs'));

const runtimeModules = join(targetDir, 'node_modules');
const staged = new Map();

function stagePackage(pkgName, fromDir) {
  const pkgDir = findPackageDir(pkgName, fromDir);
  const prev = staged.get(pkgName);
  if (prev) {
    if (prev !== pkgDir) {
      throw new Error(`Conflicting versions of "${pkgName}": ${prev} vs ${pkgDir}`);
    }
    return;
  }
  staged.set(pkgName, pkgDir);

  const dest = join(runtimeModules, pkgName);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(pkgDir, dest, { recursive: true, dereference: true });

  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    stagePackage(dep, pkgDir);
  }
}

for (const pkgName of rootExternals) {
  stagePackage(pkgName, serverDir);
}

console.log(`Staged cecilia-server into ${targetDir} (${[...staged.keys()].join(', ')})`);
