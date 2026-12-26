import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ProcessInfo {
  pid: number;
  ppid: number;
  name: string;
  /** 完整可执行文件路径（若可得）。 */
  exePath: string | null;
  commandLine: string | null;
}

/**
 * 列出系统上正在运行的进程。
 *
 * Windows 用 CIM（Get-CimInstance）而非 wmic —— wmic 已废弃且正在被移除。
 * Linux 直接读 /proc（纯 Node，无原生依赖）。
 */
export async function listProcesses(): Promise<ProcessInfo[]> {
  if (platform() === 'win32') return listProcessesWindows();
  return listProcessesLinux();
}

async function listProcessesWindows(): Promise<ProcessInfo[]> {
  const ps = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress';
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 30_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
    );
    const text = stdout.trim();
    if (!text) return [];
    const parsed = JSON.parse(text) as
      | {
          ProcessId: number;
          ParentProcessId: number;
          Name: string;
          ExecutablePath?: string | null;
          CommandLine?: string | null;
        }
      | {
          ProcessId: number;
          ParentProcessId: number;
          Name: string;
          ExecutablePath?: string | null;
          CommandLine?: string | null;
        }[];

    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.map((p) => ({
      pid: p.ProcessId,
      ppid: p.ParentProcessId,
      name: p.Name ?? '',
      exePath: p.ExecutablePath ?? null,
      commandLine: p.CommandLine ?? null,
    }));
  } catch {
    return [];
  }
}

async function listProcessesLinux(): Promise<ProcessInfo[]> {
  const out: ProcessInfo[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync('/proc');
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    try {
      let exePath: string | null = null;
      try {
        exePath = readlinkSync(`/proc/${pid}/exe`);
      } catch {
        /* 无权限或已退出 */
      }

      let ppid = 0;
      let name = '';
      let commandLine: string | null = null;
      try {
        const statText = await readFile(`/proc/${pid}/stat`, 'utf8');
        // comm 字段可能含空格与括号，从最后一个 ')' 之后解析
        const after = statText.slice(statText.lastIndexOf(')') + 2).split(' ');
        ppid = Number(after[1] ?? 0);
        name = statText.slice(statText.indexOf('(') + 1, statText.lastIndexOf(')')) || '';
      } catch {
        /* ignore */
      }
      try {
        commandLine = await readFile(`/proc/${pid}/cmdline`, 'utf8').then((s) =>
          s.split('\0').filter(Boolean).join(' '),
        );
      } catch {
        /* ignore */
      }

      out.push({ pid, ppid, name, exePath, commandLine });
    } catch {
      /* 单个进程读取失败不影响整体 */
    }
  }
  return out;
}

/**
 * 找出属于某个安装目录的进程。
 *
 * 用于清理孤儿：Electron helper 与 Go language_server 在父进程被杀后仍会残留。
 */
export function processesUnderInstallDir(processes: ProcessInfo[], installDir: string): ProcessInfo[] {
  const needle = normalizePath(installDir);
  if (!needle) return [];
  return processes.filter((p) => {
    const exe = p.exePath ? normalizePath(p.exePath) : '';
    if (!exe) return false;
    // 必须按路径分隔符对齐，否则 `/opt/antigravity` 会误匹配
    // `/opt/antigravity-ide/...`（停桌面版时连带杀掉 IDE）。
    return exe === needle || exe.startsWith(`${needle}/`);
  });
}

/**
 * 语言服务器自己拉起的 sidecar 特征。
 *
 * 桌面版启动后，language_server.exe 会用同一个 agy-node.cmd 拉起一个
 * Node sidecar（`--import=.../sidecar_sdk/register_loader.js main.mjs`）。
 * 这个 sidecar 属于桌面版，不能当成独立的 CLI。
 */
const SIDECAR_MARKER = 'sidecar_sdk';

/**
 * 进程可执行文件的「词干」：去掉目录与扩展名，并把 `-` / `_` 归一成空格。
 *
 * `Antigravity IDE.exe` → `antigravity ide`；`antigravity-ide` → `antigravity ide`。
 * 没有可执行路径时退回进程名。
 */
export function exeStem(p: ProcessInfo): string {
  const raw = p.exePath ?? p.name;
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? raw;
  return base
    .replace(/\.(exe|cmd|bat|com|sh)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * 按可执行文件名**精确**匹配目标进程（大小写不敏感）。
 *
 * 为什么不能做子串匹配：实测本机装着的第三方 `antigravity.launcher-1.5.1-win-x64.exe`
 * 与 `Antigravity Launcher.exe` 的文件名都含有 "antigravity"，子串匹配会把它们
 * 当成 Antigravity IDE 本身，于是启动器报「已在运行」而真正的 IDE 起不来。
 * 词干相等则不会误伤。
 *
 * 带扩展名的提示（如 `agy-node.cmd`）额外允许在命令行里出现 ——
 * Windows 上的 CLI 是 cmd.exe 拉起脚本，进程名根本不含脚本名。
 * 但桌面版 language_server 拉起的 sidecar 也用同一个脚本，靠 sidecar 标记排除。
 */
export function processesByTargetName(processes: ProcessInfo[], hints: string[]): ProcessInfo[] {
  const wanted = new Set(hints.map((h) => h.toLowerCase()));
  const scriptHints = hints.filter((h) => h.includes('.'));
  return processes.filter((p) => {
    if (wanted.has(exeStem(p))) return true;
    if (!scriptHints.length) return false;
    const cmd = (p.commandLine ?? '').toLowerCase();
    if (!cmd.includes(SIDECAR_MARKER) && scriptHints.some((h) => cmd.includes(h.toLowerCase()))) {
      return true;
    }
    return false;
  });
}

/** 收集指定 pid 的全部后代（含自身）。 */
export function descendantsOf(processes: ProcessInfo[], rootPid: number): number[] {
  const childrenOf = new Map<number, number[]>();
  for (const p of processes) {
    const list = childrenOf.get(p.ppid);
    if (list) list.push(p.pid);
    else childrenOf.set(p.ppid, [p.pid]);
  }

  const result: number[] = [rootPid];
  const queue = [rootPid];
  while (queue.length) {
    const current = queue.shift() as number;
    for (const child of childrenOf.get(current) ?? []) {
      result.push(child);
      queue.push(child);
    }
  }
  return result;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * CLI 启动脚本的特征片段。
 *
 * CLI 进程与桌面版共用同一个 Antigravity.exe，必须靠脚本名区分。
 */
export const CLI_LAUNCHER_HINTS = ['agy-node.cmd', 'agy.cmd', 'agentapi.bat'] as const;

/**
 * 找出「独立运行」的 CLI 启动器进程。
 *
 * 判定条件（三条同时满足）：
 *   1. 命令行里带 CLI 脚本名（agy-node.cmd 等）
 *   2. 命令行里不含 sidecar 特征（说明它不是桌面版的 sidecar）
 *   3. 祖先链里没有 language_server.exe / Antigravity.exe
 *      （说明它不是被桌面版拉起来的）
 */
export function standaloneCliLaunchers(
  processes: ProcessInfo[],
  cliHints: string[] = [...CLI_LAUNCHER_HINTS],
): ProcessInfo[] {
  const lowered = cliHints.map((h) => h.toLowerCase());
  if (!lowered.length) return [];

  const byPid = new Map(processes.map((p) => [p.pid, p]));

  return processes.filter((p) => {
    const cmdline = (p.commandLine ?? '').toLowerCase();
    if (!lowered.some((h) => cmdline.includes(h))) return false;
    if (cmdline.includes(SIDECAR_MARKER)) return false;

    // 祖先链里不能出现桌面版 / 语言服务器
    let current = byPid.get(p.ppid);
    const seen = new Set<number>();
    while (current && !seen.has(current.pid)) {
      seen.add(current.pid);
      const hay = `${current.name} ${current.exePath ?? ''}`.toLowerCase();
      if (hay.includes('language_server') || hay.includes('antigravity')) return false;
      current = byPid.get(current.ppid);
    }
    return true;
  });
}

/**
 * 找出属于独立 CLI 的全部进程（含后代）。
 *
 * Antigravity CLI 的启动脚本（agy-node.cmd）内部是
 * `set ELECTRON_RUN_AS_NODE=1` + 调用桌面版的 Antigravity.exe，
 * 所以 CLI 进程与桌面版**共用同一个可执行文件路径**，
 * 必须靠「谁拉起的」来区分。
 */
export function cliProcessPids(
  processes: ProcessInfo[],
  cliHints: string[] = [...CLI_LAUNCHER_HINTS],
): Set<number> {
  const launchers = standaloneCliLaunchers(processes, cliHints);
  if (!launchers.length) return new Set();

  const childrenOf = new Map<number, number[]>();
  for (const p of processes) {
    const list = childrenOf.get(p.ppid);
    if (list) list.push(p.pid);
    else childrenOf.set(p.ppid, [p.pid]);
  }

  const result = new Set<number>();
  const queue = launchers.map((p) => p.pid);
  while (queue.length) {
    const pid = queue.shift() as number;
    if (result.has(pid)) continue;
    result.add(pid);
    for (const child of childrenOf.get(pid) ?? []) queue.push(child);
  }
  return result;
}

export { existsSync };
