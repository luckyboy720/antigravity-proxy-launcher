import type { ProxyConfig, ProxyType } from '../config/schema.ts';

/**
 * 生效的代理端点。
 *
 * 这是整个项目的唯一真相来源：`buildChildEnv()` 与 `buildChromiumFlags()` 都消费它。
 * Phase 2 打开 `mitm.enabled` 时，两者会一起指向本地 MITM 网关，无需改动其他代码。
 */
export interface ProxyEndpoint {
  host: string;
  port: number;
  /** mixed 表示该端口同时支持 HTTP 与 SOCKS5（FlClash 常见）。 */
  type: ProxyType;
  user?: string;
  pass?: string;
}

/**
 * 解析生效的代理端点。
 *
 * - mitm.enabled → 指向本地 MITM 网关（Phase 2）
 * - 否则 → 用户配置的上游代理
 */
export function resolveEffectiveProxy(config: ProxyConfig): ProxyEndpoint {
  if (config.mitm.enabled) {
    return {
      host: config.mitm.host || '127.0.0.1',
      port: config.mitm.port || 18081,
      type: 'http',
    };
  }
  return {
    host: config.proxy.host,
    port: config.proxy.port,
    type: config.proxy.type,
  };
}

/**
 * 构造代理 URL。
 *
 * 凭据只允许出现在这里生成的环境变量 URL 里 —— Chromium 的 `--proxy-server`
 * 无法携带认证信息，所以 flag 那条路径必须用裸 host:port（见 flags.ts）。
 */
export function urlFor(endpoint: ProxyEndpoint, scheme: 'http' | 'socks5'): string {
  const auth = endpoint.user
    ? `${encodeURIComponent(endpoint.user)}:${encodeURIComponent(endpoint.pass ?? '')}@`
    : '';
  return `${scheme}://${auth}${endpoint.host}:${endpoint.port}`;
}

/**
 * HTTP(S) 代理 URL。mixed 端口按 HTTP 处理 —— 它同时接受 HTTP 代理请求。
 */
export function httpProxyUrl(endpoint: ProxyEndpoint): string {
  return urlFor(endpoint, 'http');
}

/**
 * ALL_PROXY 用的 SOCKS5 URL。
 *
 * mixed 端口也用 socks5 —— 混合端口两种协议都收。
 */
export function socksProxyUrl(endpoint: ProxyEndpoint): string {
  return urlFor(endpoint, 'socks5');
}

/**
 * 该端点是否支持 SOCKS5。纯 http 类型不支持。
 */
export function supportsSocks5(endpoint: ProxyEndpoint): boolean {
  return endpoint.type === 'socks5' || endpoint.type === 'mixed';
}

/** 该端点是否支持 HTTP 代理。纯 socks5 类型不支持。 */
export function supportsHttp(endpoint: ProxyEndpoint): boolean {
  return endpoint.type === 'http' || endpoint.type === 'mixed';
}

/**
 * 裸 host:port，用于 Chromium 的 --proxy-server（不能带凭据）。
 */
export function bareHostPort(endpoint: ProxyEndpoint): string {
  return `${endpoint.host}:${endpoint.port}`;
}
