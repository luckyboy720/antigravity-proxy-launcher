import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import type { Agent as HttpAgent } from 'node:http';

import { supportsHttp, supportsSocks5 } from './endpoint.ts';
import type { ProxyEndpoint } from './endpoint.ts';

/**
 * 构造 HTTPS 请求用的 agent。
 *
 * Node 的 `fetch()` 不认 HTTP_PROXY 环境变量，必须显式传 agent。
 *
 * SOCKS5 一律用 `socks5h://` —— 让**代理侧**解析 DNS。
 * 用 `socks5://` 会先在本地解析域名，而在网络受限环境本地 DNS 常被污染，
 * 结果是拿到污染的 IP 再去连，必然失败。Go 的 net/http 对 socks5 的处理
 * 与此一致（等价于 socks5h）。
 */
export function makeAgent(endpoint: ProxyEndpoint): HttpAgent {
  if (endpoint.type === 'socks5') {
    return new SocksProxyAgent(socks5hUrl(endpoint));
  }
  if (endpoint.type === 'mixed') {
    // 混合端口两种协议都接受。默认走 HTTP —— 绝大多数混合端口的 HTTP 支持更完整。
    return new HttpsProxyAgent(httpUrl(endpoint));
  }
  return new HttpsProxyAgent(httpUrl(endpoint));
}

function httpUrl(endpoint: ProxyEndpoint): string {
  const auth = endpoint.user
    ? `${encodeURIComponent(endpoint.user)}:${encodeURIComponent(endpoint.pass ?? '')}@`
    : '';
  return `http://${auth}${endpoint.host}:${endpoint.port}`;
}

function socks5hUrl(endpoint: ProxyEndpoint): string {
  const auth = endpoint.user
    ? `${encodeURIComponent(endpoint.user)}:${encodeURIComponent(endpoint.pass ?? '')}@`
    : '';
  return `socks5h://${auth}${endpoint.host}:${endpoint.port}`;
}

/**
 * 判断端点协议是否与预期一致。用于自检时识别「混合端口填错了 type」。
 */
export function endpointSupports(endpoint: ProxyEndpoint, scheme: 'http' | 'socks5'): boolean {
  return scheme === 'http' ? supportsHttp(endpoint) : supportsSocks5(endpoint);
}

export { HttpsProxyAgent, SocksProxyAgent };
export type { HttpAgent };
