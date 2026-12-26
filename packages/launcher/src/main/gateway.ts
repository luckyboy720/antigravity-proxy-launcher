import { app } from 'electron';
import { join } from 'node:path';

import {
  GatewayManager,
  checkMitmCaInstalled,
  combinedCaBundlePath,
  gatewayCaCertPath,
  installMitmCa,
  loadProxyConfig,
  resolveChildCaEnv,
  uninstallMitmCa,
  type CaInstallResult,
  type GatewayStatus,
} from '@agl/shared';

/**
 * 启动器侧的 MITM 网关管理。
 *
 * 网关二进制的位置分两种：
 *  - 开发态：`packages/gateway/dist`（build-gateway.mjs 的产物目录）；
 *  - 打包态：`resources/gateway`（electron-builder 的 extraResources）。
 *
 * 打包时会把**当前平台**的那份二进制放进 resources/gateway/<os>-<arch>/，
 * 所以两种形态下 gatewayPaths() 都能按同一套规则找到文件。
 */
function gatewayDistRoot(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, 'gateway');
  }
  // 开发态：<repo>/packages/launcher/src/main → <repo>/packages/gateway/dist
  return join(app.getAppPath(), '..', 'gateway', 'dist');
}

let manager: GatewayManager | null = null;

function getManager(): GatewayManager {
  if (!manager) manager = new GatewayManager(gatewayDistRoot());
  return manager;
}

/** 网关状态（供 IPC 与诊断使用）。 */
export async function gatewayStatus(): Promise<GatewayStatus> {
  const cfg = loadProxyConfig().value;
  return getManager().status(cfg);
}

/**
 * 确保网关在跑。
 *
 * 开启 MITM 时，Antigravity 的流量会被指向网关；网关没起来的话，
 * Antigravity 会表现为「所有 AI 请求都失败」，而且很难自查。
 * 所以启动目标应用前必须先确保网关活着。
 */
export async function ensureGatewayRunning(): Promise<{ ok: boolean; message: string }> {
  const cfg = loadProxyConfig().value;
  if (!cfg.mitm.enabled) return { ok: true, message: 'MITM 未启用。' };

  const result = await getManager().ensureRunning(cfg);
  if (!result.ok) return { ok: false, message: result.message };
  return {
    ok: true,
    message: result.started ? 'MITM 网关已启动。' : 'MITM 网关已在运行。',
  };
}

/** 停止网关。 */
export async function stopGatewayProcess(): Promise<{ ok: boolean; message: string }> {
  const cfg = loadProxyConfig().value;
  const r = await getManager().stop(cfg);
  return { ok: r.stopped, message: r.message };
}

/**
 * 计算要注入给子进程（Antigravity 的 Go 语言服务器）的 CA 环境变量。
 *
 * 只有 Linux 需要 —— Windows 上把 CA 装进用户 Root 库后，Go 的平台验证器
 * 直接就能认（实测）。Linux 的 Chromium 用 NSS 数据库（走 installMitmCa），
 * Go 则认 SSL_CERT_FILE，但它是替换语义，必须给「系统根 + MITM CA」的合并包。
 */
export function childCaEnv(): Record<string, string> {
  const cfg = loadProxyConfig().value;
  if (!cfg.mitm.enabled) return {};
  return resolveChildCaEnv(gatewayCaCertPath(), combinedCaBundlePath());
}

/** 安装 MITM CA 到系统信任库。 */
export async function installCa(): Promise<CaInstallResult> {
  return installMitmCa(gatewayCaCertPath());
}

/** 从系统信任库移除 MITM CA。 */
export async function uninstallCa(): Promise<CaInstallResult> {
  return uninstallMitmCa();
}

/** 检查 MITM CA 是否已安装。 */
export async function caStatus(): Promise<{ installed: boolean; detail: string }> {
  return checkMitmCaInstalled();
}
