import { homedir, platform } from 'node:os';
import { join } from 'node:path';

import type { PathCandidate, TargetDescriptor, TargetId } from './types.ts';

/**
 * 各平台的候选路径。
 *
 * 注意 Antigravity IDE 的真实安装位置是 `D:\my_software\Antigravity IDE\` 这类
 * 非标准路径 —— 只能靠注册表卸载项或用户手动覆盖来定位，不猜盘符。
 */
export function candidatePaths(
  id: TargetId,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): PathCandidate[] {
  if (platform() === 'win32') return windowsCandidates(id, env, home);
  return linuxCandidates(id, env, home);
}

function windowsCandidates(id: TargetId, env: NodeJS.ProcessEnv, home: string): PathCandidate[] {
  const localAppData = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
  const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';

  switch (id) {
    case 'antigravity':
      return [
        { path: join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'), source: 'default' },
        { path: join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'), source: 'default' },
        { path: join(programFiles, 'Antigravity', 'Antigravity.exe'), source: 'default' },
        { path: join(programFilesX86, 'Antigravity', 'Antigravity.exe'), source: 'default' },
      ];
    case 'antigravity_ide':
      return [
        { path: join(programFiles, 'Antigravity IDE', 'Antigravity IDE.exe'), source: 'default' },
        { path: join(localAppData, 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe'), source: 'default' },
        { path: join(programFiles, 'Google', 'Antigravity IDE', 'Antigravity IDE.exe'), source: 'default' },
      ];
    case 'agy':
      return [
        { path: join(appData, 'Antigravity', 'bin', 'agy-node.cmd'), source: 'default' },
        { path: join(appData, 'Antigravity', 'bin', 'agy.cmd'), source: 'default' },
        { path: join(home, '.gemini', 'antigravity', 'bin', 'agentapi.bat'), source: 'default' },
      ];
  }
}

function linuxCandidates(id: TargetId, env: NodeJS.ProcessEnv, home: string): PathCandidate[] {
  const localShare = env.XDG_DATA_HOME ?? join(home, '.local', 'share');
  switch (id) {
    case 'antigravity':
      return [
        { path: join(localShare, 'antigravity', 'antigravity'), source: 'default' },
        { path: '/opt/Antigravity/Antigravity', source: 'default' },
        { path: '/usr/share/antigravity/antigravity', source: 'default' },
        { path: '/opt/antigravity/antigravity', source: 'default' },
      ];
    case 'antigravity_ide':
      return [
        { path: '/opt/Antigravity IDE/antigravity-ide', source: 'default' },
        { path: join(localShare, 'Antigravity IDE', 'bin', 'antigravity-ide'), source: 'default' },
        { path: '/usr/share/antigravity-ide/antigravity-ide', source: 'default' },
      ];
    case 'agy':
      return [
        { path: join(home, '.local', 'bin', 'agy'), source: 'default' },
        { path: '/usr/local/bin/agy', source: 'default' },
        { path: join(localShare, 'Antigravity', 'bin', 'agy'), source: 'default' },
      ];
  }
}

/** 目标描述表。 */
export const TARGET_DESCRIPTORS: Record<TargetId, TargetDescriptor> = {
  antigravity: {
    id: 'antigravity',
    displayName: 'Antigravity',
    kind: 'electron_app',
    execCandidates: [],
    versionArgs: [],
    extraEnv: {},
    wantsChromiumFlags: true,
    wantsIdeSettings: false,
    wantsAntigravityConfig: true,
    processNameHints: ['antigravity'],
  },
  antigravity_ide: {
    id: 'antigravity_ide',
    displayName: 'Antigravity IDE',
    kind: 'vscode_fork',
    execCandidates: [],
    versionArgs: [],
    extraEnv: {},
    wantsChromiumFlags: true,
    wantsIdeSettings: true,
    wantsAntigravityConfig: true,
    processNameHints: ['antigravity ide'],
  },
  agy: {
    id: 'agy',
    displayName: 'Agy CLI',
    kind: 'cli',
    execCandidates: [],
    versionArgs: ['--version'],
    // agy-node.cmd 自己会设置 ELECTRON_RUN_AS_NODE=1，
    // 但直接指向底层可执行文件时需要我们补上。
    extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
    wantsChromiumFlags: false,
    wantsIdeSettings: false,
    wantsAntigravityConfig: true,
    // CLI 在 Windows 上是 cmd.exe 拉起 agy-node.cmd 脚本，进程名不含 "agy"；
    // Linux 上是 ~/.local/bin/agy。两种都得覆盖。
    processNameHints: ['agy', 'agy-node.cmd', 'agy.cmd', 'agentapi.bat'],
  },
};

/** 取得带候选路径的目标描述。 */
export function descriptorFor(
  id: TargetId,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): TargetDescriptor {
  const base = TARGET_DESCRIPTORS[id];
  return { ...base, execCandidates: candidatePaths(id, env, home) };
}
