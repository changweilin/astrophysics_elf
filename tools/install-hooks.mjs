#!/usr/bin/env node
// Install tracked local git hooks from tools/git-hooks/ into .git/hooks/.
// Normalizes CRLF -> LF so Git Bash / sh never hits bad-interpreter errors.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'tools', 'git-hooks');
const DST_DIR = path.join(ROOT, '.git', 'hooks');
const HOOKS = ['pre-push'];

if (!existsSync(path.join(ROOT, '.git'))) {
  console.error('install-hooks: .git directory not found');
  process.exit(1);
}

mkdirSync(DST_DIR, { recursive: true });
for (const name of HOOKS) {
  const src = path.join(SRC_DIR, name);
  const dst = path.join(DST_DIR, name);
  const content = readFileSync(src, 'utf8').replace(/\r\n/g, '\n');
  writeFileSync(dst, content, { encoding: 'utf8', mode: 0o755 });
  chmodSync(dst, 0o755);
  console.log(`installed ${path.relative(ROOT, dst)} (LF, 0755)`);
}
