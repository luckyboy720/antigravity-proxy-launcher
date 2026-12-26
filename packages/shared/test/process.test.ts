import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  descendantsOf,
  exeStem,
  processesByTargetName,
  processesUnderInstallDir,
} from '../src/process/find.ts';
import type { ProcessInfo } from '../src/process/find.ts';

function proc(pid: number, ppid: number, name: string, exePath: string | null, cmd = ''): ProcessInfo {
  return { pid, ppid, name, exePath, commandLine: cmd || null };
}

describe('processesUnderInstallDir', () => {
  const processes: ProcessInfo[] = [
    proc(1, 0, 'Antigravity.exe', 'C:\\Users\\x\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe'),
    proc(2, 1, 'language_server.exe', 'C:\\Users\\x\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\language_server.exe'),
    // 同前缀但不同目录 —— 不能被当成同一个安装
    proc(3, 0, 'Antigravity IDE.exe', 'C:\\Users\\x\\AppData\\Local\\Programs\\antigravity-ide\\Antigravity IDE.exe'),
    // 没有 exePath 的系统进程
    proc(4, 0, 'System', null),
  ];

  const dir = 'C:\\Users\\x\\AppData\\Local\\Programs\\antigravity';

  it('匹配安装目录下的进程（含子目录）', () => {
    const pids = processesUnderInstallDir(processes, dir).map((p) => p.pid);
    assert.deepEqual(pids, [1, 2]);
  });

  it('不误匹配同前缀的兄弟目录', () => {
    // `antigravity-ide` 以 `antigravity` 开头，但它们是不同安装
    const pids = processesUnderInstallDir(processes, dir).map((p) => p.pid);
    assert.ok(!pids.includes(3), '不应匹配 antigravity-ide 目录');
  });

  it('正反斜杠与大小写都能对上', () => {
    const pids = processesUnderInstallDir(processes, 'c:/users/X/appdata/local/programs/ANTIGRAVITY').map(
      (p) => p.pid,
    );
    assert.deepEqual(pids, [1, 2]);
  });

  it('没有 exePath 的进程一律排除', () => {
    const pids = processesUnderInstallDir(processes, dir).map((p) => p.pid);
    assert.ok(!pids.includes(4));
  });

  it('安装目录为空时返回空数组', () => {
    assert.deepEqual(processesUnderInstallDir(processes, ''), []);
  });
});

describe('exeStem', () => {
  it('去掉目录与扩展名', () => {
    assert.equal(exeStem(proc(1, 0, 'x', 'C:\\App\\Antigravity.exe')), 'antigravity');
    assert.equal(exeStem(proc(1, 0, 'x', '/usr/share/antigravity/antigravity')), 'antigravity');
  });

  it('连字符与下划线归一成空格', () => {
    assert.equal(exeStem(proc(1, 0, 'x', '/opt/Antigravity IDE/antigravity-ide')), 'antigravity ide');
    assert.equal(exeStem(proc(1, 0, 'x', 'C:\\App\\Antigravity IDE.exe')), 'antigravity ide');
  });

  it('去掉脚本扩展名', () => {
    assert.equal(exeStem(proc(1, 0, 'x', 'C:\\App\\bin\\agy-node.cmd')), 'agy node');
  });

  it('没有 exePath 时退回进程名', () => {
    assert.equal(exeStem(proc(1, 0, 'Antigravity.exe', null)), 'antigravity');
  });
});

describe('processesByTargetName', () => {
  // 本机实测装着的第三方启动器：文件名里同样含 "antigravity"，
  // 但它们不是 Antigravity IDE 本身，绝不能被当成目标进程。
  const processes: ProcessInfo[] = [
    proc(1, 0, 'Antigravity.exe', 'C:\\Users\\x\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe'),
    proc(2, 0, 'antigravity.launcher-1.5.1-win-x64.exe', 'D:\\download\\edge\\antigravity.launcher-1.5.1-win-x64.exe'),
    proc(3, 0, 'Antigravity Launcher.exe', 'C:\\Users\\x\\AppData\\Local\\Temp\\abc\\Antigravity Launcher.exe'),
    proc(4, 0, 'Antigravity IDE.exe', 'C:\\Program Files\\Antigravity IDE\\Antigravity IDE.exe'),
  ];

  it('词干相等才命中', () => {
    assert.deepEqual(processesByTargetName(processes, ['antigravity']).map((p) => p.pid), [1]);
  });

  it('不把第三方启动器误判成 Antigravity', () => {
    const pids = processesByTargetName(processes, ['antigravity']).map((p) => p.pid);
    assert.ok(!pids.includes(2), 'antigravity.launcher-1.5.1-win-x64.exe 不该命中');
    assert.ok(!pids.includes(3), 'Antigravity Launcher.exe 不该命中');
  });

  it('IDE 与桌面版是不同目标，互不误伤', () => {
    assert.deepEqual(processesByTargetName(processes, ['antigravity ide']).map((p) => p.pid), [4]);
  });

  it('带扩展名的脚本提示可从命令行命中（Windows CLI 由 cmd.exe 拉起）', () => {
    const cli = [proc(10, 0, 'cmd.exe', 'C:\\Windows\\System32\\cmd.exe', 'cmd /c "C:\\App\\bin\\agy-node.cmd"')];
    assert.deepEqual(processesByTargetName(cli, ['agy-node.cmd']).map((p) => p.pid), [10]);
  });

  it('桌面版拉起的 sidecar 不算独立 CLI', () => {
    const sidecar = [
      proc(20, 0, 'cmd.exe', 'C:\\Windows\\System32\\cmd.exe', 'cmd /c agy-node.cmd --import=.../sidecar_sdk/register_loader.js main.mjs'),
    ];
    assert.deepEqual(processesByTargetName(sidecar, ['agy-node.cmd']), []);
  });

  it('空提示列表返回空数组', () => {
    assert.deepEqual(processesByTargetName(processes, []), []);
  });
});

describe('descendantsOf', () => {
  const processes: ProcessInfo[] = [
    proc(100, 0, 'root', 'C:\\App\\root.exe'),
    proc(101, 100, 'child-a', 'C:\\App\\a.exe'),
    proc(102, 100, 'child-b', 'C:\\App\\b.exe'),
    proc(103, 101, 'grandchild', 'C:\\App\\g.exe'),
    proc(200, 0, 'unrelated', 'C:\\Other\\x.exe'),
  ];

  it('收集根进程及其全部后代（递归）', () => {
    const ids = descendantsOf(processes, 100).sort((a, b) => a - b);
    assert.deepEqual(ids, [100, 101, 102, 103]);
  });

  it('不包含无关进程', () => {
    assert.ok(!descendantsOf(processes, 100).includes(200));
  });

  it('根进程不存在时仍返回它自身', () => {
    assert.deepEqual(descendantsOf(processes, 999), [999]);
  });
});
