/**
 * MITM 网关的运行时管理。
 *
 * 与 `process.ts` 的区别：
 *  - `process.ts` 是无状态的底层操作（起进程、杀进程、探端口）；
 *  - `manager.ts` 记住「这次是谁起的、pid 是多少」，并保证幂等
 *    （重复点「启动」不会起第二个网关占同一个端口）。
 *
 * 网关的生命周期与启动器解耦：网关用 detached 启动，Launcher 退出后它
 * 仍在跑 —— Antigravity 里的 Go 组件还得靠它出网。反过来，Launcher 重启后
 * 应当能认领已经在跑的网关（靠端口探测，而不是靠 pid 记录）。
 */

import type { ProxyConfig } from '../config/schema.ts';
import {
  gatewayBinaryExists,
  gatewayPaths,
  probeGateway,
  startGateway,
  stopGateway,
  type GatewayPaths,
} from './process.ts';

export interface GatewayStatus {
  /** 网关是否在监听端口。 */
  running: boolean;
  /** 网关监听的端口。 */
  port: number;
  /** 由本次 Launcher 会话启动时的 pid；外部启动或未知时为 null。 */
  pid: number | null;
  /** 二进制是否存在（不存在说明用户还没构建网关）。 */
  binaryExists: boolean;
  /** 二进制路径。 */
  binary: string;
  /** CA 证书路径。 */
  caCert: string;
  /** 网关日志路径。 */
  log: string;
  /** model_routing.json 路径。 */
  modelRouting: string;
}

export type StartGatewayOutcome =
  | { ok: true; status: GatewayStatus; started: boolean }
  | { ok: false; message: string };

export class GatewayManager {
  private readonly distRoot: string;
  private pid: number | null = null;

  constructor(distRoot: string) {
    this.distRoot = distRoot;
  }

  paths(): GatewayPaths {
    return gatewayPaths(this.distRoot);
  }

  /**
   * 查询网关状态。
   *
   * 以端口探测为准 —— 进程 pid 可能因为 Launcher 重启而丢失，
   * 但只要端口在监听，网关就是活的。
   */
  async status(config: ProxyConfig): Promise<GatewayStatus> {
    const paths = this.paths();
    const port = config.mitm.port || 18081;
    const running = await probeGateway(config.mitm.host || '127.0.0.1', port);
    return {
      running,
      port,
      pid: running ? this.pid : null,
      binaryExists: gatewayBinaryExists(this.distRoot),
      binary: paths.binary,
      caCert: paths.caCert,
      log: paths.log,
      modelRouting: paths.modelRouting,
    };
  }

  /**
   * 确保网关在跑。
   *
   * 幂等：已经在跑就直接返回，不会起第二个进程。
   */
  async ensureRunning(config: ProxyConfig): Promise<StartGatewayOutcome> {
    const paths = this.paths();
    const port = config.mitm.port || 18081;
    const host = config.mitm.host || '127.0.0.1';

    if (await probeGateway(host, port)) {
      return { ok: true, status: await this.status(config), started: false };
    }

    if (!gatewayBinaryExists(this.distRoot)) {
      return {
        ok: false,
        message:
          `找不到网关二进制：${paths.binary}\n` +
          '请先构建它：node packages/gateway/build/build-gateway.mjs',
      };
    }

    try {
      const handle = startGateway({ distRoot: this.distRoot, config });
      this.pid = handle.pid;
    } catch (err) {
      return { ok: false, message: `网关启动失败：${(err as Error).message}` };
    }

    // 端口要等一小会儿才 bind 上，最多等 5 秒。
    const up = await this.waitForPort(host, port, 5000);
    if (!up) {
      return {
        ok: false,
        message: `网关进程已启动（pid ${this.pid}），但 ${host}:${port} 没有开始监听。请查看日志：${paths.log}`,
      };
    }

    return { ok: true, status: await this.status(config), started: true };
  }

  /** 停止网关。只停自己起的进程。 */
  async stop(config: ProxyConfig): Promise<{ stopped: boolean; message: string }> {
    if (this.pid === null) {
      const status = await this.status(config);
      if (!status.running) return { stopped: false, message: '网关没有在运行。' };
      // 端口在监听但不是我们起的 —— 不杀，避免误伤用户手工启动的实例。
      return { stopped: false, message: '网关在运行，但不是由本启动器启动的，未停止。' };
    }

    await stopGateway(this.pid);
    this.pid = null;

    const host = config.mitm.host || '127.0.0.1';
    const port = config.mitm.port || 18081;
    // waitForPort(..., false) 返回 true 表示「端口已经不再监听」。
    const closed = await this.waitForPort(host, port, 3000, false);
    if (!closed) {
      return { stopped: false, message: '已发出停止信号，但端口仍在监听。' };
    }
    return { stopped: true, message: '网关已停止。' };
  }

  /**
   * 等待端口进入（或离开）监听状态。
   *
   * @param want true 表示等它起来，false 表示等它关掉
   * @returns true 表示达到了期望状态；false 表示超时仍未达到
   */
  private async waitForPort(
    host: string,
    port: number,
    timeoutMs: number,
    want = true,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const listening = await probeGateway(host, port, 500);
      if (listening === want) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}
