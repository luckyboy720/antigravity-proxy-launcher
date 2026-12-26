import { execFile } from 'node:child_process';
import { platform } from 'node:os';
import { promisify } from 'node:util';

import {
  cliProcessPids,
  descendantsOf,
  listProcesses,
  processesByTargetName,
  processesUnderInstallDir,
} from './find.ts';
import type { ProcessInfo } from './find.ts';

const execFileAsync = promisify(execFile);

export interface KillOptions {
  /** 根进程 pid（若已知）。 */
  rootPid?: number | undefined;
  /** 安装目录 —— 用于清理孤儿（helper 与 Go LS 会残留）。 */
  installDir?: string | null;
  /** 可执行文件名片段，用于跨平台兜底匹配。 */
  nameHints?: string[];
  /**
   * CLI 进程的特征片段。
   *
   * CLI 与桌面版共用同一个 Antigravity.exe，按安装目录扫描时必须把 CLI 排除，
   * 否则「停止桌面版」会连带杀掉正在跑的 CLI。
   */
  excludePids?: number[];
}

export interface KillReport {
  /** 被终止的 pid。 */
  killed: number[];
  /** 未能终止的 pid。 */
  failed: number[];
  /** 使用的策略，便于诊断展示。 */
  strategy: string;
  notes: string[];
}

/**
 * 终止目标应用及其全部子进程。
 *
 * 只杀父进程会留下 Electron helper 与 Go language_server 孤儿 ——
 * 上游 macOS 版就踩过这个坑（用 bundle id 匹配 + 向进程组发 SIGKILL）。
 *
 * Windows：先 `taskkill /T /F` 杀进程树，再按安装目录扫描清理孤儿。
 * Linux：detached 启动使子进程成为进程组组长，向负 pid 发 SIGTERM → SIGKILL，
 *        再读 /proc 清理孤儿。
 */
export async function terminateTarget(options: KillOptions): Promise<KillReport> {
  if (platform() === 'win32') return terminateWindows(options);
  return terminateLinux(options);
}

async function terminateWindows(options: KillOptions): Promise<KillReport> {
  const killed: number[] = [];
  const failed: number[] = [];
  const notes: string[] = [];

  if (options.rootPid) {
    try {
      await execFileAsync('taskkill', ['/PID', String(options.rootPid), '/T', '/F'], {
        timeout: 20_000,
        windowsHide: true,
      });
      killed.push(options.rootPid);
    } catch (err) {
      // 进程可能已经退出
      const msg = err instanceof Error ? err.message : String(err);
      if (/not found|没有找到/i.test(msg)) {
        notes.push(`pid ${options.rootPid} 已不存在`);
      } else {
        failed.push(options.rootPid);
        notes.push(`taskkill 失败: ${msg.split('\n')[0]}`);
      }
    }
  }

  // 孤儿清理：按安装目录匹配
  if (options.installDir) {
    const processes = await listProcesses();
    const cliPids = cliProcessPids(processes);
    const orphans = processesUnderInstallDir(processes, options.installDir).filter(
      (p) => !cliPids.has(p.pid) && !options.excludePids?.includes(p.pid),
    );
    for (const p of orphans) {
      if (killed.includes(p.pid)) continue;
      try {
        await execFileAsync('taskkill', ['/PID', String(p.pid), '/T', '/F'], {
          timeout: 15_000,
          windowsHide: true,
        });
        killed.push(p.pid);
      } catch {
        // 进程可能已被前一次 taskkill /T 连带清掉 —— 不算失败
        if (await isAlive(p.pid)) failed.push(p.pid);
        else killed.push(p.pid);
      }
    }
    if (orphans.length) {
      notes.push(`按安装目录清理 ${orphans.length} 个残留进程`);
    }
  }

  return { killed, failed, strategy: 'taskkill /T /F + 安装目录扫描', notes };
}

async function terminateLinux(options: KillOptions): Promise<KillReport> {
  const killed: number[] = [];
  const failed: number[] = [];
  const notes: string[] = [];

  if (options.rootPid) {
    // 向进程组发信号（负 pid）。detached 启动使子进程成为组长。
    const group = -options.rootPid;
    try {
      process.kill(group, 'SIGTERM');
      await delay(600);
      try {
        process.kill(group, 'SIGKILL');
      } catch {
        /* 组可能已经全部退出 */
      }
      killed.push(options.rootPid);
      notes.push('已向进程组发送 SIGTERM → SIGKILL');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/ESRCH/i.test(msg)) {
        notes.push(`pid ${options.rootPid} 已不存在`);
      } else {
        failed.push(options.rootPid);
        notes.push(`进程组终止失败: ${msg}`);
      }
    }
  }

  if (options.installDir || options.nameHints?.length) {
    const processes = await listProcesses();
    const cliPids = cliProcessPids(processes);
    const excluded = new Set([...cliPids, ...(options.excludePids ?? [])]);
    const candidates: ProcessInfo[] = options.installDir
      ? processesUnderInstallDir(processes, options.installDir).filter(
          (p) => !excluded.has(p.pid),
        )
      : [];

    if (options.nameHints?.length) {
      const hits = processesByTargetName(processes, options.nameHints).filter(
        (p) => !excluded.has(p.pid) && !candidates.includes(p),
      );
      candidates.push(...hits);
    }

    for (const p of candidates) {
      if (killed.includes(p.pid)) continue;
      try {
        process.kill(p.pid, 'SIGKILL');
        killed.push(p.pid);
      } catch {
        failed.push(p.pid);
      }
    }
    if (candidates.length) {
      notes.push(`按路径/名称清理 ${candidates.length} 个残留进程`);
    }
  }

  return { killed, failed, strategy: '进程组 SIGTERM → SIGKILL + /proc 扫描', notes };
}

/**
 * 判断目标是否正在运行。
 * 通过安装目录下的可执行文件匹配，比按进程名匹配更可靠。
 */
export async function isTargetRunning(options: KillOptions): Promise<boolean> {
  const processes = await listProcesses();
  if (options.rootPid && processes.some((p) => p.pid === options.rootPid)) return true;
  if (options.installDir) {
    const cliPids = cliProcessPids(processes);
    const under = processesUnderInstallDir(processes, options.installDir).filter(
      (p) => !cliPids.has(p.pid) && !options.excludePids?.includes(p.pid),
    );
    if (under.length > 0) return true;
  }
  return false;
}

/** 找出目标当前的主进程 pid（用于「结束并重启」）。 */
export async function findTargetPid(options: KillOptions): Promise<number | null> {
  const processes = await listProcesses();
  const cliPids = cliProcessPids(processes);
  const excluded = new Set([...cliPids, ...(options.excludePids ?? [])]);

  if (options.installDir) {
    const under = processesUnderInstallDir(processes, options.installDir).filter(
      (p) => !excluded.has(p.pid),
    );
    // 主进程通常是最早启动的（pid 最小）
    const sorted = [...under].sort((a, b) => a.pid - b.pid);
    const first = sorted[0];
    if (first) return first.pid;
  }
  if (options.nameHints?.length) {
    const hits = processesByTargetName(processes, options.nameHints).filter(
      (p) => !excluded.has(p.pid),
    );
    const first = hits[0];
    if (first) return first.pid;
  }
  return null;
}

/** 目标下的全部子进程 pid（诊断用）。 */
export async function listTargetProcesses(options: KillOptions): Promise<ProcessInfo[]> {
  const processes = await listProcesses();
  if (options.rootPid) {
    const ids = new Set(descendantsOf(processes, options.rootPid));
    return processes.filter((p) => ids.has(p.pid));
  }
  if (options.installDir) {
    const cliPids = cliProcessPids(processes);
    return processesUnderInstallDir(processes, options.installDir).filter(
      (p) => !cliPids.has(p.pid) && !options.excludePids?.includes(p.pid),
    );
  }
  return [];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 进程是否还活着。 */
async function isAlive(pid: number): Promise<boolean> {
  try {
    const processes = await listProcesses();
    return processes.some((p) => p.pid === pid);
  } catch {
    return false;
  }
}
