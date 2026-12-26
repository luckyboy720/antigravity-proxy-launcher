import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { appDirFor } from '../src/targets/detect.ts';
import { cliProcessPids, standaloneCliLaunchers } from '../src/process/find.ts';
import type { ProcessInfo } from '../src/process/find.ts';
import { antigravityDataRoot, configRoot, proxyConfigPath } from '../src/config/paths.ts';

describe('配置目录', () => {
  it('不能与 Antigravity 自己的数据目录重合', () => {
    // Windows 路径不区分大小写：
    // %APPDATA%\antigravity 与 Antigravity 的 %APPDATA%\Antigravity 会是同一个目录，
    // 那样我们的 settings.json 就会落进 Antigravity 的数据目录里。
    assert.notEqual(
      configRoot().toLowerCase(),
      antigravityDataRoot().toLowerCase(),
      '配置目录不能与 Antigravity 数据目录相同',
    );
  });

  it('配置文件名与上游 macOS 版保持一致', () => {
    assert.ok(proxyConfigPath().endsWith('proxy_config.json'));
  });
});

describe('appDirFor', () => {
  it('exe 所在目录没有 resources 时退回该目录本身', () => {
    // 不存在的路径 → 退回 exe 所在目录（Windows 上是 C:\）
    assert.equal(appDirFor('C:\\nonexistent\\Antigravity.exe'), 'C:\\nonexistent');
  });

  it('路径为空时返回 null', () => {
    assert.equal(appDirFor('Antigravity.exe'), null);
  });
});

describe('cliProcessPids', () => {
  const processes: ProcessInfo[] = [
    // 独立 CLI：cmd.exe 调起 agy-node.cmd，脚本再拉起 Antigravity.exe
    { pid: 100, ppid: 1, name: 'cmd.exe', exePath: 'C:\\Windows\\system32\\cmd.exe', commandLine: 'cmd /c "C:\\Users\\x\\agy-node.cmd" --version' },
    { pid: 200, ppid: 100, name: 'Antigravity.exe', exePath: 'C:\\App\\antigravity\\Antigravity.exe', commandLine: '"C:\\App\\antigravity\\Antigravity.exe" --version' },
    // 桌面版：独立启动，与 CLI 无关
    { pid: 300, ppid: 1, name: 'Antigravity.exe', exePath: 'C:\\App\\antigravity\\Antigravity.exe', commandLine: '"C:\\App\\antigravity\\Antigravity.exe"' },
    { pid: 400, ppid: 300, name: 'Antigravity.exe', exePath: 'C:\\App\\antigravity\\Antigravity.exe', commandLine: '"C:\\App\\antigravity\\Antigravity.exe" --type=renderer' },
    // 桌面版的 sidecar：language_server 用同一个 agy-node.cmd 拉起的
    { pid: 500, ppid: 300, name: 'language_server.exe', exePath: 'C:\\App\\antigravity\\resources\\bin\\language_server.exe', commandLine: 'language_server.exe --standalone' },
    { pid: 600, ppid: 500, name: 'cmd.exe', exePath: 'C:\\Windows\\system32\\cmd.exe', commandLine: 'cmd /c ""C:\\Users\\x\\agy-node.cmd" --import=file:///x/sidecar_sdk/register_loader.js main.mjs"' },
    { pid: 700, ppid: 600, name: 'Antigravity.exe', exePath: 'C:\\App\\antigravity\\Antigravity.exe', commandLine: '"C:\\App\\antigravity\\Antigravity.exe" --import=... main.mjs' },
  ];

  it('把独立 CLI 的启动链上的进程全部标记出来', () => {
    const pids = cliProcessPids(processes);
    assert.ok(pids.has(100), 'cmd.exe 启动器');
    assert.ok(pids.has(200), 'CLI 的 Antigravity.exe');
  });

  it('不误伤桌面版进程', () => {
    const pids = cliProcessPids(processes);
    assert.ok(!pids.has(300), '桌面版主进程');
    assert.ok(!pids.has(400), '桌面版渲染进程');
  });

  it('不把桌面版的 sidecar 当成独立 CLI', () => {
    const pids = cliProcessPids(processes);
    assert.ok(!pids.has(600), 'sidecar 的 cmd.exe');
    assert.ok(!pids.has(700), 'sidecar 的 Antigravity.exe');
    assert.ok(!pids.has(500), 'language_server');
  });

  it('standaloneCliLaunchers 只返回独立 CLI 的启动器', () => {
    const launchers = standaloneCliLaunchers(processes);
    assert.equal(launchers.length, 1);
    assert.equal(launchers[0]?.pid, 100);
  });

  it('没有 CLI 特征时返回空集合', () => {
    assert.equal(cliProcessPids(processes, ['nonexistent-marker']).size, 0);
  });
});
