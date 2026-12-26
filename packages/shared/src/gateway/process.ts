/**
 * MITM 网关的进程生命周期管理。
 *
 * 网关是一个独立的 Go 进程（本项目里的 `mitm-gateway[.exe]`），由启动器
 * 拉起并在需要时终止。它做三件事：
 *
 *  1. 以 HTTP 代理的身份接管 Antigravity 的出网流量，解密后按
 *     model_routing.json 重写模型并转发到第三方 provider；
 *  2. 导出自己的 CA 证书（goproxy_ca.pem）供用户安装；
 *  3. 提供 SIGHUP / 文件监听触发的路由热重载。
 *
 * 网关的**出网**走用户配置的上游代理（UPSTREAM_PROXY 环境变量），
 * 它的**入站**是本地回环 127.0.0.1:18081。
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Socket } from 'node:net';
import { platform } from 'node:os';
import { join } from 'node:path';

import { combinedCaBundlePath, configRoot, gatewayCaCertPath } from '../config/paths.ts';
import type { ProxyConfig } from '../config/schema.ts';
import { runCommand } from '../util/exec.ts';

/** 网关二进制在仓库/安装包内的相对位置（相对于 packages/gateway/dist）。 */
const BINARY_NAME = platform() === 'win32' ? 'mitm-gateway.exe' : 'mitm-gateway';

export interface GatewayPaths {
  /** 网关可执行文件路径。 */
  binary: string;
  /** 网关导出的 CA 证书。 */
  caCert: string;
  /** Linux 上注入给 Go 子进程的合并根证书包。 */
  caBundle: string;
  /** 网关日志。 */
  log: string;
  /** model_routing.json 路径。 */
  modelRouting: string;
  /** proxy_config.json 路径。 */
  proxyConfig: string;
}

/**
 * 解析网关各文件路径。
 *
 * `distRoot` 由调用方给出：
 *   - 开发态：packages/gateway/dist
 *   - 打包态：<app>/resources/gateway
 *
 * 二进制放在 `<os>-<arch>/` 子目录下，命名与 Go 的 GOOS 一致
 * （windows / linux / darwin），与 build-gateway.mjs 的产物布局对应。
 */
export function gatewayPaths(distRoot: string): GatewayPaths {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const os = platform();
  const osDir = os === 'win32' ? 'windows' : os === 'linux' ? 'linux' : 'darwin';
  const root = configRoot();

  return {
    binary: join(distRoot, `${osDir}-${arch}`, BINARY_NAME),
    caCert: gatewayCaCertPath(),
    caBundle: combinedCaBundlePath(),
    log: join(root, 'mitm_proxy.log'),
    modelRouting: join(root, 'model_routing.json'),
    proxyConfig: join(root, 'proxy_config.json'),
  };
}

/** 网关是否已构建（用于 UI 提示「请先构建网关」）。 */
export function gatewayBinaryExists(distRoot: string): boolean {
  return existsSync(gatewayPaths(distRoot).binary);
}

/**
 * 构造网关的环境变量。
 *
 * 关键点：
 *  - UPSTREAM_PROXY 携带类型（`socks5://host:port` / `http://host:port`），
 *    网关据此选择拨号器。SOCKS5 由**代理侧**解析域名（本地 DNS 被污染）。
 *  - MODEL_ROUTING_CONFIG / PROXY_CONFIG 显式指向我们的配置目录，
 *    避免网关自己再猜一遍路径。
 *  - MITM_PROXY_PORT 与配置里的 mitm.port 保持一致。
 */
export function gatewayEnv(
  config: ProxyConfig,
  paths: GatewayPaths,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  // ⚠️ 必须用 config.proxy（用户配置的上游），**不能**用 resolveEffectiveProxy()：
  // mitm.enabled 时后者返回的是网关自己，网关再指向自己就是死循环。
  const upstream = config.proxy;
  // mixed 端口同时支持 SOCKS5，优先用它 —— SOCKS5 由代理侧解析域名，
  // 能规避本地 DNS 被污染的问题。
  const upstreamType = upstream.type === 'http' ? 'http' : 'socks5';

  const child: NodeJS.ProcessEnv = {
    ...env,
    UPSTREAM_PROXY: `${upstreamType}://${upstream.host}:${upstream.port}`,
    MITM_PROXY_PORT: String(config.mitm.port || 18081),
    MODEL_ROUTING_CONFIG: paths.modelRouting,
    PROXY_CONFIG: paths.proxyConfig,
    GOPROXY_CA_PATH: paths.caCert,
    MITM_LOG_PATH: paths.log,
    ANTIGRAVITY_LAUNCHER_CONFIG_DIR: configRoot(env),
  };

  // 上游 macOS 版的兼容变量：老网关只认 SOCKS5_PROXY。
  child.SOCKS5_PROXY = `${upstream.host}:${upstream.port}`;
  return child;
}

export interface GatewayHandle {
  pid: number;
  /** 启动时的端口。 */
  port: number;
}

export interface StartGatewayOptions {
  distRoot: string;
  config: ProxyConfig;
  env?: NodeJS.ProcessEnv;
}

/**
 * 启动网关进程。
 *
 * detached + unref：网关独立于启动器存活（与 Antigravity 一样），
 * 这样用户关掉启动器窗口但托盘还在时，Antigravity 的流量仍走网关。
 */
export function startGateway(options: StartGatewayOptions): GatewayHandle {
  const paths = gatewayPaths(options.distRoot);
  if (!existsSync(paths.binary)) {
    throw new Error(`找不到网关二进制：${paths.binary}`);
  }

  const child: ChildProcess = spawn(paths.binary, [], {
    env: gatewayEnv(options.config, paths, options.env ?? process.env),
    cwd: options.distRoot,
    detached: true,
    stdio: 'ignore',
    // 同 Phase 1 的 D4：Electron 的 windowsHide:true 会传 SW_HIDE。
    windowsHide: false,
  });
  child.unref();

  if (typeof child.pid !== 'number') {
    throw new Error('网关启动失败：无法取得进程号');
  }
  return { pid: child.pid, port: options.config.mitm.port || 18081 };
}

/**
 * 终止网关进程。
 *
 * Windows 用 taskkill /T /F 杀整棵进程树；Linux 用进程组信号。
 */
export async function stopGateway(pid: number): Promise<void> {
  if (!pid || pid <= 0) return;

  if (platform() === 'win32') {
    await runCommand('taskkill', ['/PID', String(pid), '/T', '/F']);
    return;
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* 已经退出 */
    }
  }
}

/** 网关健康检查：TCP 能否连上监听端口。 */
export async function probeGateway(
  host: string,
  port: number,
  timeoutMs = 1500,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new Socket();
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}
