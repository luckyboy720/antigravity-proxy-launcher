import {
  applyAntigravityAuthMode,
  applyAntigravityProxy,
  applyIdeProxySettings,
  detectTarget,
  findTargetPid,
  httpProxyUrl,
  launchTarget,
  listTargetProcesses,
  loadProxyConfig,
  resolveEffectiveProxy,
  runSelfTest,
  terminateTarget,
  typeMismatchWarning,
} from '@agl/shared';
import type { ProbeResult, TargetId } from '@agl/shared';

import { childCaEnv, ensureGatewayRunning } from './gateway.ts';
import { clearRunning, getRunning, setRunning } from './state.ts';

/**
 * 主进程里的「动作」层。
 *
 * IPC 与托盘菜单都调用这里的函数，保证两条入口的行为完全一致
 * （尤其是「已有实例在跑时必须报 already-running」这条规则）。
 */

export interface LaunchOutcome {
  ok: boolean;
  reason?: 'not-installed' | 'already-running' | 'spawn-failed' | 'early-exit';
  message?: string;
  pid?: number | undefined;
  args?: string[];
  appliedEnv?: Record<string, string>;
  ideResult?: { ok: boolean; path: string; changed: boolean; detail: string } | null;
}

export async function performLaunch(id: TargetId, noProxy = false): Promise<LaunchOutcome> {
  const cfg = loadProxyConfig().value;
  const detected = await detectTarget(id, { userPath: cfg.launcher.targets[id].path });

  if (!detected.exePath) {
    return {
      ok: false,
      reason: 'not-installed',
      message: `未找到 ${detected.descriptor.displayName}，请先在设置里指定路径`,
    };
  }

  // 已有实例在跑时，Electron 单实例锁会让新进程转发 argv 后立刻退出。
  // 与其让用户以为「启动了但没代理」，不如明确报出来。
  const existing = await findTargetPid({
    installDir: detected.installDir,
    nameHints: detected.descriptor.processNameHints,
  });
  if (existing) {
    return {
      ok: false,
      reason: 'already-running',
      message: `${detected.descriptor.displayName} 已在运行（pid ${existing}）。请先「结束并重启」以带上代理环境变量。`,
      pid: existing,
    };
  }

  const endpoint = noProxy ? null : resolveEffectiveProxy(cfg);

  // MITM 打开时，流量会指向本地网关。网关没起来的话 Antigravity 的
  // 所有 AI 请求都会失败，而且用户很难自查 —— 所以先确保网关活着。
  if (!noProxy && cfg.mitm.enabled) {
    const gw = await ensureGatewayRunning();
    if (!gw.ok) {
      return { ok: false, reason: 'spawn-failed', message: gw.message };
    }
  }

  // Antigravity 的 Go 语言服务器用两套出网方式，其中 OAuth token 交换
  // 只认配置文件里的 gateway.proxy（不认环境变量）。不写的话登录必然
  // 报「Sign-in failed while exchanging authorization code」。
  if (detected.descriptor.wantsAntigravityConfig && !noProxy && endpoint) {
    await applyAntigravityProxy(httpProxyUrl(endpoint));
  }

  // 认证模式：`gateway.enabled: true` 时 Antigravity 走企业网关，
  // 界面显示「Your plan: Enterprise Gateway」，Google 登录入口根本不出现。
  // 用户要用自己的账号 + Pro 计划时必须是 `google` 模式。
  if (detected.descriptor.wantsAntigravityConfig) {
    await applyAntigravityAuthMode(cfg.launcher.antigravity_auth_mode);
  }

  const result = await launchTarget({
    exePath: detected.exePath,
    endpoint,
    baseEnv: process.env,
    noProxyExtra: cfg.launcher.no_proxy,
    chromiumProxy: cfg.launcher.chromium_proxy,
    electronNoUpdater: cfg.launcher.electron_no_updater,
    extraEnv: detected.descriptor.extraEnv,
    wantsChromiumFlags: detected.descriptor.wantsChromiumFlags,
    // Electron 要加载语言服务器的自签名 HTTPS 地址（https://127.0.0.1:<port>/），
    // Chromium 只认 Windows 证书库，不认 Go 的 SSL_CERT_FILE —— 不忽略证书错误
    // 的话 hub 窗口加载不出来，表现为「启动了但没有界面」。
    ignoreCertificateErrors: cfg.mitm.enabled,
    caEnv: noProxy ? undefined : childCaEnv(),
  });

  if (result.spawnError) {
    return { ok: false, reason: 'spawn-failed', message: `启动失败: ${result.spawnError}` };
  }
  if (result.earlyExit) {
    return {
      ok: false,
      reason: 'early-exit',
      message: `进程启动后立即退出（code=${result.earlyExit.code}）。通常是已有实例占用了用户配置目录。`,
    };
  }

  setRunning(id, {
    pid: result.pid,
    installDir: detected.installDir,
    nameHints: detected.descriptor.processNameHints,
  });

  // IDE 分支：额外把代理写进 settings.json（扩展宿主不认环境变量）
  let ideResult = null;
  if (detected.descriptor.wantsIdeSettings && cfg.launcher.ide_http_proxy_setting) {
    ideResult = applyIdeProxySettings(endpoint);
  }

  return { ok: true, pid: result.pid, args: result.args, appliedEnv: result.appliedEnv, ideResult };
}

export async function performStop(id: TargetId) {
  const rec = getRunning(id);
  const cfg = loadProxyConfig().value;
  const detected = await detectTarget(id, { userPath: cfg.launcher.targets[id].path });

  const report = await terminateTarget({
    rootPid: rec?.pid,
    installDir: detected.installDir ?? rec?.installDir ?? null,
    nameHints: detected.descriptor.processNameHints,
  });
  clearRunning(id);
  return report;
}

export interface SelfTestOutcome extends ProbeResult {
  warning: string | null;
  endpoint: { host: string; port: number; type: string };
}

export async function performSelfTest(): Promise<SelfTestOutcome> {
  const cfg = loadProxyConfig().value;
  const endpoint = resolveEffectiveProxy(cfg);
  const result = await runSelfTest(endpoint, {
    probeUrls: cfg.self_test.probe_urls,
    blockedRegions: cfg.self_test.blocked_regions,
  });
  const warning = typeMismatchWarning(endpoint, result.detectedType);
  return { ...result, warning, endpoint };
}

/** 某目标当前是否有进程在跑（含系统里扫描到的孤儿）。 */
export async function isRunning(id: TargetId): Promise<{ running: boolean; pid: number | null; processes: number }> {
  const rec = getRunning(id);
  const cfg = loadProxyConfig().value;
  const detected = await detectTarget(id, { userPath: cfg.launcher.targets[id].path });
  const procs = detected.installDir
    ? await listTargetProcesses({ installDir: detected.installDir })
    : [];
  return {
    running: procs.length > 0 || Boolean(rec?.pid),
    pid: rec?.pid ?? null,
    processes: procs.length,
  };
}
