#!/usr/bin/env node
/**
 * 交叉编译 MITM 网关二进制。
 *
 * Go 天然支持交叉编译（纯 Go，无 cgo），所以在 Windows 上就能编出 Linux 版，
 * 不需要 Docker / WSL —— 这与 AppImage/deb 必须回 Linux 主机构建不同。
 *
 * 产物：
 *   packages/gateway/dist/<os>-<arch>/mitm-gateway[.exe]
 *
 * 用法：
 *   node build/build-gateway.mjs              # 编当前平台
 *   node build/build-gateway.mjs --all        # 编 windows + linux
 *   node build/build-gateway.mjs --os linux
 *
 * 环境变量：
 *   GOPROXY   默认走 goproxy.cn（国内直连 proxy.golang.org 常常超时）
 *   GO        指定 go 可执行文件（默认从 PATH 找）
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, '..');
const distDir = join(pkgRoot, 'dist');

const argv = process.argv.slice(2);
const all = argv.includes('--all');
const osIndex = argv.indexOf('--os');
const onlyOS = osIndex >= 0 ? argv[osIndex + 1] : null;

const GOARCH_LIST = ['amd64'];

/**
 * Node 的 process.platform 与 Go 的 GOOS 命名不一致：
 *   Node 'win32'  → Go 'windows'
 *   Node 'darwin' → Go 'darwin'
 *   Node 'linux'  → Go 'linux'
 */
const GOOS_BY_NODE = { win32: 'windows', darwin: 'darwin', linux: 'linux' };

const GOOS_LIST = onlyOS
  ? [onlyOS]
  : all
    ? ['windows', 'linux']
    : [GOOS_BY_NODE[process.platform] ?? process.platform];

const GO_BIN = process.env.GO || 'go';
const GOPROXY = process.env.GOPROXY || 'https://goproxy.cn,direct';

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    ...options,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} 退出码 ${res.status}`);
  }
}

function main() {
  const version = spawnSync(GO_BIN, ['version'], { encoding: 'utf8' });
  if (version.status !== 0) {
    console.error('找不到 go 可执行文件。安装 Go 后重试，或设置环境变量 GO 指向它。');
    process.exit(1);
  }
  console.log(`==> ${(version.stdout || '').trim()}`);

  for (const goos of GOOS_LIST) {
    for (const goarch of GOARCH_LIST) {
      const outDir = join(distDir, `${goos}-${goarch}`);
      mkdirSync(outDir, { recursive: true });
      const binary = goos === 'windows' ? 'mitm-gateway.exe' : 'mitm-gateway';

      console.log(`==> 编译 ${goos}/${goarch} -> ${outDir}`);
      run(GO_BIN, [
        'build',
        '-trimpath',
        '-ldflags', '-s -w',
        '-o', join(outDir, binary),
        '.',
      ], {
        cwd: pkgRoot,
        env: {
          ...process.env,
          GOPROXY,
          GOOS: goos,
          GOARCH: goarch,
          CGO_ENABLED: '0',
        },
      });

      if (!existsSync(join(outDir, binary))) {
        throw new Error(`编译产物缺失: ${join(outDir, binary)}`);
      }
      console.log(`    完成: ${binary}`);
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`构建失败: ${err.message}`);
  process.exit(1);
}
