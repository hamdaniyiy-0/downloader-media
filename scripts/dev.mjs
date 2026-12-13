import { spawn } from 'node:child_process';
import path from 'node:path';

const node = process.execPath;
const root = process.cwd();

/** @type {import('node:child_process').ChildProcess[]} */
const children = [];

function start(name, entry, args) {
  const child = spawn(node, [path.join(root, 'node_modules', entry), ...args], {
    stdio: 'inherit',
    env: process.env,
  });
  child.on('error', (error) => {
    console.error(`[dev] Gagal menjalankan ${name}: ${error.message}`);
  });
  child.on('exit', (code) => {
    console.log(`[dev] Proses ${name} berhenti dengan kode ${code ?? 'unknown'}.`);
  });
  children.push(child);
  return child;
}

console.log('[dev] Menjalankan backend Express dan Vite...');
start('server', 'tsx/dist/cli.mjs', ['watch', 'server/index.ts']);
start('client', 'vite/bin/vite.js', []);

let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n[dev] Menghentikan server...');
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
