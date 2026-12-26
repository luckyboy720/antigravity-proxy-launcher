import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { descriptorFor } from './candidates.ts';
import type { DetectedTarget, PathCandidate, TargetId } from './types.ts';

const execFileAsync = promisify(execFile);

/**
 * 读取 Windows 卸载注册表里的 InstallLocation。
 *
 * Antigravity IDE 常装在 `D:\my_software\Antigravity IDE\` 这类非标准位置，
 * 只能靠注册表定位 —— 不猜盘符。
 *
 * 注意：注册表项名往往是一串 GUID（`{AA73B3E3-...}_is1`），
 * 所以不能用项名来判断是不是 Antigravity，必须看 InstallLocation 的值。
 */
async function registryInstallLocations(env: NodeJS.ProcessEnv): Promise<PathCandidate[]> {
  if (platform() !== 'win32') return [];

  const out: PathCandidate[] = [];
  const roots = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];

  for (const root of roots) {
    let stdout = '';
    try {
      const r = await execFileAsync(
        'reg',
        ['query', root, '/s', '/v', 'InstallLocation'],
        { timeout: 20_000, windowsHide: true, env, maxBuffer: 8 * 1024 * 1024 },
      );
      stdout = r.stdout;
    } catch {
      continue;
    }

    // 输出形如：
    //   HKEY_CURRENT_USER\...\Uninstall\{GUID}_is1
    //       InstallLocation    REG_SZ    D:\my_software\Antigravity IDE\
    // 把项路径与紧随其后的 InstallLocation 行配对。
    const lines = stdout.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const keyLine = lines[i]?.trim() ?? '';
      if (!keyLine.startsWith('HKEY_')) continue;

      const valueLine = lines[i + 1]?.trim() ?? '';
      const m = valueLine.match(/^InstallLocation\s+REG_SZ\s+(.+)$/i);
      if (!m?.[1]) continue;

      const location = m[1].trim();
      const keyName = keyLine.split('\\').pop() ?? '';
      if (!/antigravity/i.test(keyName) && !/antigravity/i.test(location)) continue;

      out.push({ path: location, source: 'registry' });
    }
  }
  return out;
}

/**
 * 在安装目录里找目标的可执行文件。
 *
 * 候选名必须按目标区分 —— 否则 IDE 目录会被桌面版和 CLI 误命中
 * （注册表里 Antigravity IDE 的 InstallLocation 也匹配 "antigravity"）。
 */
function executableIn(dir: string, id: TargetId): string | null {
  const relPaths = relativeExecutablePaths(id);
  for (const rel of relPaths) {
    const p = join(dir, rel);
    if (existsSync(p)) return p;
  }
  return null;
}

/** 各目标在安装目录下的可执行文件相对路径（按优先级）。 */
function relativeExecutablePaths(id: TargetId): string[] {
  if (platform() === 'win32') {
    switch (id) {
      case 'antigravity_ide':
        return ['Antigravity IDE.exe', 'antigravity-ide.exe', 'bin\\antigravity-ide.cmd'];
      case 'agy':
        return ['agy.exe', 'agy-node.cmd', 'agy.cmd', 'bin\\agy-node.cmd'];
      default:
        return ['Antigravity.exe'];
    }
  }

  switch (id) {
    case 'antigravity_ide':
      return ['bin/antigravity-ide', 'antigravity-ide', 'Antigravity IDE', 'code'];
    case 'agy':
      return ['bin/agy', 'agy'];
    default:
      return ['antigravity', 'Antigravity'];
  }
}

/** 读取版本号。 */
async function readVersion(exePath: string | null, id: TargetId): Promise<string | null> {
  if (!exePath) return null;

  if (id === 'agy') {
    // CLI 用 --version 输出，其余靠 package.json
    const version = await runVersionCommand(exePath);
    if (version) return version;
  }

  const installDir = appDirFor(exePath);
  if (installDir) {
    const fromPackage = readPackageVersion(installDir);
    if (fromPackage) return fromPackage;
  }
  return null;
}

/**
 * 执行 `<exe> --version` 取版本号。
 *
 * Windows 上 CLI 常常是 `agy-node.cmd` —— 批处理文件不能被 execFile 直接执行，
 * 必须经由 cmd.exe（且要正确转义引号）。
 */
async function runVersionCommand(exePath: string): Promise<string | null> {
  const isCmd = /\.(cmd|bat)$/i.test(exePath);
  try {
    const { stdout } = await execFileAsync(
      isCmd ? (process.env.ComSpec ?? 'cmd.exe') : exePath,
      isCmd ? ['/d', '/c', `"${exePath}" --version`] : ['--version'],
      {
        timeout: 20_000,
        windowsHide: true,
        // cmd.exe 不认 Node 默认的引号转义方式，必须原样传参
        ...(isCmd ? { windowsVerbatimArguments: true } : {}),
      },
    );
    const first = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    if (first) return first.replace(/^v/i, '').split(/\s+/)[0] ?? null;
  } catch {
    /* 继续尝试其他途径 */
  }
  return null;
}

/**
 * 应用安装目录。
 *
 * 判定依据是「哪个目录里有 resources/app.asar 或 resources/app/package.json」——
 * 这比按固定层级往上数更可靠：
 *   - Windows: %LOCALAPPDATA%\Programs\antigravity\Antigravity.exe → ...\antigravity
 *   - Linux:   ~/.local/share/antigravity/antigravity → ~/.local/share/antigravity
 *   - VS Code fork: <install>/bin/code → <install>
 *
 * 找不到 resources 时退回 exe 所在目录（再往上一层作为兜底）。
 */
export function appDirFor(exePath: string): string | null {
  const exeDir = dirname(exePath);
  const candidates = [exeDir, dirname(exeDir)];

  for (const dir of candidates) {
    if (!dir) continue;
    const resources = join(dir, 'resources');
    if (existsSync(join(resources, 'app.asar')) || existsSync(join(resources, 'app', 'package.json'))) {
      return dir;
    }
  }

  // 相对路径（如 'Antigravity.exe'）会得到 '.' —— 它作为安装目录会让
  // 按目录匹配进程的逻辑匹配到所有进程，必须视为无效。
  if (!exeDir || exeDir === '.') return null;

  return exeDir;
}

/** 从 resources/app/package.json 或 resources/app.asar 里取版本。 */
function readPackageVersion(installDir: string): string | null {
  // VS Code fork：resources/app/package.json 是普通文件
  const plain = join(installDir, 'resources', 'app', 'package.json');
  if (existsSync(plain)) {
    try {
      const pkg = JSON.parse(readFileSync(plain, 'utf8')) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      /* 忽略 */
    }
  }

  // Electron 应用：resources/app.asar
  const asar = join(installDir, 'resources', 'app.asar');
  if (existsSync(asar)) {
    try {
      const req = createRequire(import.meta.url);
      const asarPkg = req('asar') as {
        extractFile(archive: string, filename: string): Buffer;
      };
      const buf = asarPkg.extractFile(asar, 'package.json');
      const pkg = JSON.parse(buf.toString('utf8')) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      /* asar 读取失败不算致命 */
    }
  }
  return null;
}

/**
 * 检测单个目标。
 *
 * 顺序：用户覆盖 → 注册表（Windows）→ 默认候选路径。
 */
export async function detectTarget(
  id: TargetId,
  options: { env?: NodeJS.ProcessEnv; userPath?: string | null; home?: string } = {},
): Promise<DetectedTarget> {
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const descriptor = descriptorFor(id, env, home);

  let exePath: string | null = null;
  let matchedSource: PathCandidate['source'] | null = null;

  // 1. 用户手动指定的路径
  if (options.userPath) {
    if (existsSync(options.userPath)) {
      exePath = options.userPath;
      matchedSource = 'user';
    }
  }

  // 2. 注册表（Windows）
  if (!exePath) {
    for (const loc of await registryInstallLocations(env)) {
      const candidate = executableIn(loc.path, id);
      if (candidate) {
        exePath = candidate;
        matchedSource = 'registry';
        break;
      }
    }
  }

  // 3. 默认候选路径
  if (!exePath) {
    for (const cand of descriptor.execCandidates) {
      if (existsSync(cand.path)) {
        exePath = cand.path;
        matchedSource = cand.source;
        break;
      }
    }
  }

  const installDir = exePath ? appDirFor(exePath) : null;
  const version = await readVersion(exePath, id);

  return {
    descriptor,
    exePath,
    installDir,
    version,
    running: false,
    matchedSource,
  };
}

/** 检测全部目标。 */
export async function detectAllTargets(
  options: { env?: NodeJS.ProcessEnv; userPaths?: Partial<Record<TargetId, string | null>> } = {},
): Promise<DetectedTarget[]> {
  const ids: TargetId[] = ['antigravity', 'antigravity_ide', 'agy'];
  const results: DetectedTarget[] = [];
  for (const id of ids) {
    results.push(
      await detectTarget(id, {
        env: options.env,
        userPath: options.userPaths?.[id] ?? null,
      }),
    );
  }
  return results;
}
