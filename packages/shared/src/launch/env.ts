import { LOOPBACK_NO_PROXY } from '../config/schema.ts';
import { httpProxyUrl, socksProxyUrl, supportsSocks5 } from '../proxy/endpoint.ts';
import type { ProxyEndpoint } from '../proxy/endpoint.ts';

/**
 * 启动子进程时注入的环境变量 —— **这就是修复本体**。
 *
 * 背景：Antigravity 的 Go 语言服务器（language_server）不读系统代理，
 * 只认 HTTP_PROXY / HTTPS_PROXY / NO_PROXY 环境变量（Go 标准库
 * http.ProxyFromEnvironment）。Electron 主进程用
 * `const env = { ...process.env, ...loginShellEnv }` 拉起它，
 * 且 Windows 上 readLoginShellEnv 直接返回 {}，所以环境变量干净透传。
 *
 * 因此只要启动器代为启动并注入这些变量，Go LS 就会走代理。
 */

/** 需要从继承环境中剥离的代理变量（含大小写变体）。 */
export const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
] as const;

/**
 * 合并 NO_PROXY：回环条目恒在首位，用户的条目追加在后（去重）。
 *
 * 回环必须绕过代理：Antigravity 的 UI、OAuth 回调、LS 自身的 gRPC/HTTP
 * 服务、sidecar gateway、模型目录全在 127.0.0.1 上。代理掉回环会导致
 * 白屏或自调用死锁。
 */
export function buildNoProxy(extra: string | undefined | null): string {
  const items: string[] = [...LOOPBACK_NO_PROXY];
  const seen = new Set(items);

  const source = (extra ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const item of source) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items.join(',');
}

export interface BuildEnvOptions {
  /** 继承的父进程环境。 */
  base: NodeJS.ProcessEnv;
  /** 生效的代理端点；null 表示禁用代理（用于 A/B 基线）。 */
  endpoint: ProxyEndpoint | null;
  /** 用户配置的额外 NO_PROXY 条目。 */
  noProxyExtra?: string | null;
  /** 是否设置 ELECTRON_NO_UPDATER=1。 */
  electronNoUpdater?: boolean;
  /** 目标自带的额外环境变量。 */
  extraEnv?: Record<string, string>;
  /**
   * MITM CA 相关的环境变量（目前只有 Linux 的 SSL_CERT_FILE）。
   *
   * 开启 MITM 后，Antigravity 的 Go 语言服务器要通过网关访问
   * generativelanguage.googleapis.com，证书由网关自己的 CA 签发，
   * Go 不认就会报 x509 错误。Windows 上装进用户 Root 库即可解决；
   * Linux 上必须给「系统根 + MITM CA」的合并包（替换语义，不能只给 MITM CA）。
   */
  caEnv?: Record<string, string>;
}

/**
 * 构建子进程环境变量。
 *
 * 顺序很关键：
 * 1. 先剥离继承来的代理变量，避免用户级设置抢先；
 * 2. 再写入我们的大小写两份（Go 只认大写，Node 生态习惯小写）；
 * 3. 最后叠加目标自带的额外变量。
 */
export function buildChildEnv(options: BuildEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...options.base };

  for (const key of PROXY_ENV_KEYS) delete env[key];

  // 继承来的 SSL_CERT_FILE 必须先剥离：它是替换语义，指向一份不含
  // MITM CA 的包会让 Go 拒绝网关签发的证书。
  if (options.caEnv?.SSL_CERT_FILE) delete env.SSL_CERT_FILE;

  if (options.endpoint) {
    const http = httpProxyUrl(options.endpoint);
    const noProxy = buildNoProxy(options.noProxyExtra);

    env.HTTP_PROXY = http;
    env.HTTPS_PROXY = http;
    env.http_proxy = http;
    env.https_proxy = http;

    // ALL_PROXY 走 SOCKS5。纯 http 类型的端点不支持 SOCKS5，
    // 这时不能写 ALL_PROXY —— 否则某些库会优先用 ALL_PROXY 然后失败。
    if (supportsSocks5(options.endpoint)) {
      const socks = socksProxyUrl(options.endpoint);
      env.ALL_PROXY = socks;
      env.all_proxy = socks;
    }

    env.NO_PROXY = noProxy;
    env.no_proxy = noProxy;
  }

  if (options.electronNoUpdater) {
    env.ELECTRON_NO_UPDATER = '1';
  }

  if (options.caEnv) {
    Object.assign(env, options.caEnv);
  }

  if (options.extraEnv) {
    Object.assign(env, options.extraEnv);
  }

  return env;
}

/**
 * 用户级环境变量模式写入的值。
 *
 * Windows 写 HKCU\Environment，Linux 写 ~/.config/environment.d/。
 * 此模式影响全局（git/npm/curl 都会走代理），故默认关闭。
 */
export function buildUserScopeEnv(endpoint: ProxyEndpoint | null, noProxyExtra?: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!endpoint) return out;

  const http = httpProxyUrl(endpoint);
  const noProxy = buildNoProxy(noProxyExtra);

  out.HTTP_PROXY = http;
  out.HTTPS_PROXY = http;
  out.http_proxy = http;
  out.https_proxy = http;
  if (supportsSocks5(endpoint)) {
    const socks = socksProxyUrl(endpoint);
    out.ALL_PROXY = socks;
    out.all_proxy = socks;
  }
  out.NO_PROXY = noProxy;
  out.no_proxy = noProxy;
  return out;
}
