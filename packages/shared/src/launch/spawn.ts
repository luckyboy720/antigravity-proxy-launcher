import { spawn } from 'node:child_process';
import { dirname } from 'node:path';

import type { ProxyEndpoint } from '../proxy/endpoint.ts';
import { buildChildEnv } from './env.ts';
import { buildChromiumFlags } from './flags.ts';

export interface LaunchOptions {
  exePath: string;
  /** 生效的代理端点；null 表示不带代理启动（用于 A/B 基线）。 */
  endpoint: ProxyEndpoint | null;
  /** 继承的父进程环境。 */
  baseEnv: NodeJS.ProcessEnv;
  /** 额外 NO_PROXY 条目。 */
  noProxyExtra?: string | null;
  /** 是否注入 Chromium 代理开关。 */
  chromiumProxy?: boolean;
  /** 是否设置 ELECTRON_NO_UPDATER。 */
  electronNoUpdater?: boolean;
  /** 目标自带的环境变量。 */
  extraEnv?: Record<string, string>;
  /** 用户自定义启动参数。 */
  extraArgs?: string[];
  /** 是否使用 Chromium 开关（GUI 应用 true，CLI false）。 */
  wantsChromiumFlags?: boolean;
  /** 是否忽略 TLS 校验错误（Electron 加载语言服务器的自签名地址时需要）。 */
  ignoreCertificateErrors?: boolean;
  /** MITM CA 相关的环境变量（Linux 上是 SSL_CERT_FILE 合并包）。 */
  caEnv?: Record<string, string>;
}

export interface LaunchResult {
  pid: number | undefined;
  /** spawn 本身失败（ENOENT / EACCES 等）。 */
  spawnError: string | null;
  /**
   * 进程在 1 秒内退出。
   * Electron 的单实例锁会导致这种情况：已有实例占用 profile 时，
   * 新实例转发 argv 后立刻退出 0 —— 此时绝不能报告「启动成功」。
   */
  earlyExit: { code: number | null; signal: string | null } | null;
  /** 实际使用的参数，便于诊断展示。 */
  args: string[];
  /** 实际注入的环境变量键值对（仅代理相关）。 */
  appliedEnv: Record<string, string>;
}

export interface SpawnInvocation {
  /** 实际要执行的程序。批处理文件会改成 cmd.exe。 */
  command: string;
  args: string[];
  /** cmd.exe 不认 Node 默认的引号转义，必须原样传参。 */
  windowsVerbatimArguments: boolean;
}

/**
 * 计算实际要执行的命令。
 *
 * Windows 上 `.cmd` / `.bat` 不能被直接 spawn（CreateProcess 只认 PE 文件），
 * 必须交给 cmd.exe 执行。抽成纯函数以便单元测试。
 */
export function buildSpawnInvocation(
  exePath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): SpawnInvocation {
  const isBatch = /\.(cmd|bat)$/i.test(exePath);
  if (!isBatch) {
    return { command: exePath, args, windowsVerbatimArguments: false };
  }
  return {
    command: env.ComSpec ?? 'cmd.exe',
    // 路径可能含空格，必须整体加引号
    args: ['/d', '/c', `"${exePath}" ${args.join(' ')}`.trim()],
    windowsVerbatimArguments: true,
  };
}

/**
 * 启动目标应用。
 *
 * 关键点：
 * - `windowsHide` 必须为 false。传 true 会给子进程传 SW_HIDE，
 *   Antigravity 继承它之后首个窗口永不出现（表现为「启动了但没界面」）。
 * - `detached: true` + `unref()` 让应用能在启动器退出后继续运行。
 */
export async function launchTarget(options: LaunchOptions): Promise<LaunchResult> {
  const args = options.wantsChromiumFlags
    ? buildChromiumFlags({
        endpoint: options.endpoint,
        chromiumProxy: options.chromiumProxy ?? true,
        ignoreCertificateErrors: options.ignoreCertificateErrors ?? true,
        extraArgs: options.extraArgs,
      })
    : (options.extraArgs ?? []);

  const env = buildChildEnv({
    base: options.baseEnv,
    endpoint: options.endpoint,
    noProxyExtra: options.noProxyExtra,
    electronNoUpdater: options.electronNoUpdater,
    extraEnv: options.extraEnv,
    caEnv: options.caEnv,
  });

  const appliedEnv: Record<string, string> = {};
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'NO_PROXY',
    'SSL_CERT_FILE',
    'ELECTRON_NO_UPDATER',
    'ELECTRON_RUN_AS_NODE',
  ]) {
    const v = env[key];
    if (v !== undefined) appliedEnv[key] = v;
  }

  const invocation = buildSpawnInvocation(options.exePath, args, options.baseEnv);

  const child = spawn(invocation.command, invocation.args, {
    env,
    cwd: dirname(options.exePath),
    detached: true,
    stdio: 'ignore',
    // 必须保持 false，见上方注释。
    windowsHide: false,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });

  let spawnError: string | null = null;
  let exitInfo: { code: number | null; signal: string | null } | null = null;

  child.on('error', (err) => {
    spawnError = err.message;
  });
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal };
  });
  child.unref();

  // spawn 的 error 事件在下一个 tick 才触发，先等一小会儿再判断，
  // 避免在错误落地前就报告成功。
  await delay(400);
  if (spawnError) {
    return { pid: child.pid, spawnError, earlyExit: null, args, appliedEnv };
  }

  // 已存在的实例会持有 profile 锁，新实例转发 argv 后立刻退出。
  await delay(900);
  if (exitInfo) {
    return { pid: child.pid, spawnError: null, earlyExit: exitInfo, args, appliedEnv };
  }

  return { pid: child.pid, spawnError: null, earlyExit: null, args, appliedEnv };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
