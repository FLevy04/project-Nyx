import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

const roots = ['src', 'test', 'scripts', 'admin/public'];
const files = [];

/**
 * @param {string} directory
 */
function walk(directory) {
  for (const entry of readdirSync(directory)) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const fullPath = join(directory, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      walk(fullPath);
    } else if (stats.isFile() && entry.endsWith('.js')) {
      files.push(fullPath);
    }
  }
}

for (const root of roots) {
  walk(root);
}

let failed = false;
for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (error) {
    failed = true;
    process.stderr.write(`Syntax check failed: ${relative(process.cwd(), file)}\n`);
    if (error && typeof error === 'object' && 'stderr' in error) {
      process.stderr.write(String(error.stderr));
    }
  }
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log(`Syntax check passed for ${files.length} JavaScript files.`);
}
