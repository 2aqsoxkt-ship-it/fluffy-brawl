import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const shell = process.platform === 'win32';
const npx = shell ? 'npx.cmd' : 'npx';

function run(cmd, args, name, color) {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell });
  const tag = `\x1b[${color}m[${name}]\x1b[0m`;
  const pipe = (stream, isErr) => {
    stream.setEncoding('utf8');
    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) console.log(`${tag} ${line}`);
      if (isErr && buf.trim()) {
        // 保留错误行
      }
    });
  };
  pipe(p.stdout, false);
  pipe(p.stderr, true);
  p.on('exit', (code) => {
    if (code !== 0) console.log(`${tag} exited with ${code}`);
  });
  return p;
}

async function main() {
  console.log('\n🐾 Fluffy Brawl dev server\n');
  // 先编译房间服
  const build = spawn(shell ? 'npx.cmd' : 'npx', ['tsc', '-p', 'tsconfig.server.json'], { stdio: 'inherit', shell });
  await new Promise((res) => build.on('exit', res));
  if (!existsSync('dist-server/server/index.js')) {
    console.error('房间服编译失败，先修复 TypeScript 错误');
  }
  run(process.execPath, ['dist-server/server/index.js'], 'room', '35');
  run(npx, ['vite', '--host', '0.0.0.0'], 'web', '36');
  console.log('\n  客户端  http://localhost:5173');
  console.log('  联机服  ws://localhost:8787/ws');
  console.log('  局域网/手机：用本机 IP 打开 5173 端口即可\n');
}

main();
