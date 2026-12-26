import { connect } from 'node:net';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

import { makeAgent } from './agent.ts';
import { supportsHttp, supportsSocks5 } from './endpoint.ts';
import type { ProxyEndpoint } from './endpoint.ts';

/**
 * 连通性自检。
 *
 * 三级递进，逐级给出结论：
 *   1. 代理端口可达 + 协议握手成功（识别 mixed / http / socks5）
 *   2. 真实 HTTPS 穿透代理到 Google 端点
 *   3. 出口 IP 与地区判定
 *
 * 第 2 步是决定性的：任何 HTTP 状态码（包括 404）都证明链路通，
 * 只有传输层错误才算失败。
 */

export interface ProbeStep {
  name: string;
  ok: boolean;
  detail: string;
  latencyMs?: number;
}

export interface ProbeResult {
  ok: boolean;
  /** 实际识别出的代理协议（可能与配置不同 —— 混合端口常被误配）。 */
  detectedType: 'http' | 'socks5' | 'unknown';
  exitIp?: string;
  country?: string;
  /** 出口 IP 落在封禁地区。 */
  blocked?: boolean;
  steps: ProbeStep[];
}

export interface ProbeOptions {
  timeoutMs?: number;
  /** 要探测的目标 URL。 */
  probeUrls?: string[];
  /** 判定为封禁的地区代码（大写，如 CN）。 */
  blockedRegions?: string[];
  /** 出口 IP 查询地址（可为多个备用源）。 */
  ipLookupUrl?: string | readonly string[];
}

const DEFAULT_TIMEOUT = 12_000;

/**
 * 第一步：TCP 连接 + 协议握手。
 *
 * SOCKS5 握手发 `05 01 00`（VER/方法数/无认证），
 * 期望响应 `05 00`。这与上游 macOS 版的 ProxyConnectivityService 做法一致。
 */
export async function probeProxyReachable(
  endpoint: ProxyEndpoint,
  timeoutMs = DEFAULT_TIMEOUT,
): Promise<{ ok: boolean; detectedType: 'http' | 'socks5' | 'unknown'; detail: string; latencyMs: number }> {
  const started = Date.now();

  // 先试 SOCKS5 —— 混合端口两种都收，SOCKS5 的响应有明确 magic number，
  // 误判概率比 HTTP 低。
  const socks = await trySocks5Handshake(endpoint, timeoutMs);
  if (socks.ok) {
    return {
      ok: true,
      detectedType: 'socks5',
      detail: `SOCKS5 握手成功 (${endpoint.host}:${endpoint.port})`,
      latencyMs: Date.now() - started,
    };
  }

  const http = await tryHttpConnect(endpoint, timeoutMs);
  if (http.ok) {
    return {
      ok: true,
      detectedType: 'http',
      detail: `HTTP 代理握手成功 (${endpoint.host}:${endpoint.port})`,
      latencyMs: Date.now() - started,
    };
  }

  return {
    ok: false,
    detectedType: 'unknown',
    detail: `无法连接到 ${endpoint.host}:${endpoint.port} — ${socks.detail}；${http.detail}`,
    latencyMs: Date.now() - started,
  };
}

function trySocks5Handshake(
  endpoint: ProxyEndpoint,
  timeoutMs: number,
): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
      resolve({ ok, detail });
    };

    const sock = connect({ host: endpoint.host, port: endpoint.port });
    const timer = setTimeout(() => done(false, 'SOCKS5 握手超时'), timeoutMs);

    sock.on('error', (err) => {
      clearTimeout(timer);
      done(false, `SOCKS5 连接失败: ${err.message}`);
    });

    sock.on('connect', () => {
      sock.write(Buffer.from([0x05, 0x01, 0x00]));
    });

    sock.on('data', (buf) => {
      clearTimeout(timer);
      if (buf.length >= 2 && buf[0] === 0x05) {
        if (buf[1] === 0x00) done(true, 'SOCKS5 握手成功');
        else done(false, `SOCKS5 拒绝认证方式 (0x${buf[1]?.toString(16)})`);
      } else {
        done(false, '不是 SOCKS5 响应');
      }
    });
  });
}

function tryHttpConnect(
  endpoint: ProxyEndpoint,
  timeoutMs: number,
): Promise<{ ok: boolean; detail: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      try {
        req.destroy();
      } catch {
        /* ignore */
      }
      resolve({ ok, detail });
    };

    const req = httpRequest({
      host: endpoint.host,
      port: endpoint.port,
      method: 'CONNECT',
      path: 'www.gstatic.com:443',
      headers: { Host: 'www.gstatic.com:443' },
      timeout: timeoutMs,
      agent: false,
    });

    req.on('connect', (_res, socket) => {
      socket.destroy();
      done(true, 'HTTP CONNECT 成功');
    });
    req.on('response', (res) => {
      // 返回普通响应说明这是 HTTP 服务器而非代理
      res.resume();
      done(false, `返回 HTTP ${res.statusCode}，不是代理响应`);
    });
    req.on('error', (err) => done(false, `HTTP 代理连接失败: ${err.message}`));
    req.on('timeout', () => done(false, 'HTTP 代理连接超时'));
    req.end();
  });
}

/**
 * 第二步：真实 HTTPS 请求穿透代理。
 * 任何 HTTP 状态码都算通过 —— 404 也说明链路完全可用。
 */
export async function probeHttpsThroughProxy(
  endpoint: ProxyEndpoint,
  url: string,
  timeoutMs = DEFAULT_TIMEOUT,
): Promise<{ ok: boolean; status?: number; detail: string; latencyMs: number }> {
  const started = Date.now();
  const agent = makeAgent(endpoint);

  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean, detail: string, status?: number) => {
      if (settled) return;
      settled = true;
      resolve({ ok, detail, status, latencyMs: Date.now() - started });
    };

    let req: ReturnType<typeof httpsRequest>;
    try {
      req = httpsRequest(
        url,
        { method: 'GET', agent, timeout: timeoutMs, headers: { 'user-agent': 'agl-selftest/1.0' } },
        (res) => {
          res.resume();
          // 任何状态码都证明链路可用
          done(true, `HTTP ${res.statusCode}`, res.statusCode);
        },
      );
    } catch (err) {
      done(false, `请求构造失败: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    req.on('error', (err) => done(false, `请求失败: ${err.message}`));
    req.on('timeout', () => {
      req.destroy();
      done(false, `请求超时 (${timeoutMs}ms)`);
    });
    req.end();
  });
}

/**
 * 出口 IP 查询地址列表。
 *
 * 用多个备用源：ipinfo.io 对共享出口 IP 常返回 429 限流，
 * ip-api.com 无需注册且限流宽松，api.ipify.org 只给 IP 不给地区。
 */
export const EXIT_IP_LOOKUP_URLS: readonly string[] = [
  'http://ip-api.com/json/?fields=query,countryCode',
  'https://ipinfo.io/json',
  'https://api.ipify.org?format=json',
];

/**
 * 第三步：出口 IP 与地区。
 *
 * 依次尝试备用源 —— 任何一个成功即可。
 */
export async function probeExitIp(
  endpoint: ProxyEndpoint,
  lookupUrls: string | readonly string[] = EXIT_IP_LOOKUP_URLS,
  timeoutMs = DEFAULT_TIMEOUT,
): Promise<{ ok: boolean; ip?: string; country?: string; detail: string; latencyMs: number }> {
  const urls = Array.isArray(lookupUrls) ? [...lookupUrls] : [lookupUrls as string];
  const started = Date.now();
  const failures: string[] = [];

  for (const url of urls) {
    const r = await singleExitIpLookup(endpoint, url, timeoutMs);
    if (r.ok) {
      return { ...r, latencyMs: Date.now() - started };
    }
    failures.push(`${hostOf(url)}: ${r.detail}`);
  }

  return {
    ok: false,
    detail: `所有出口 IP 查询源都失败 — ${failures.join('；')}`,
    latencyMs: Date.now() - started,
  };
}

async function singleExitIpLookup(
  endpoint: ProxyEndpoint,
  url: string,
  timeoutMs: number,
): Promise<{ ok: boolean; ip?: string; country?: string; detail: string }> {
  const agent = makeAgent(endpoint);
  const isHttps = url.startsWith('https');

  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean, detail: string, ip?: string, country?: string) => {
      if (settled) return;
      settled = true;
      resolve({ ok, detail, ip, country });
    };

    const requestFn = isHttps ? httpsRequest : httpRequest;
    let req: ReturnType<typeof httpsRequest>;
    try {
      req = requestFn(
        url,
        { method: 'GET', agent, timeout: timeoutMs, headers: { 'user-agent': 'agl-selftest/1.0' } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            // 限流服务会返回 JSON 错误体
            try {
              const body = JSON.parse(text) as Record<string, unknown>;
              const status = body['status'];
              if (typeof status === 'number' && status >= 400) {
                done(false, `服务返回 ${status}`);
                return;
              }
              const ip = pickString(body, ['ip', 'query']);
              const country = pickString(body, ['country', 'countryCode', 'country_code']);
              if (ip) {
                done(true, `出口 IP ${ip}${country ? ` (${country})` : ''}`, ip, country);
              } else {
                done(false, '响应中没有 IP 字段');
              }
            } catch {
              done(false, '响应不是有效 JSON');
            }
          });
        },
      );
    } catch (err) {
      done(false, `请求构造失败: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    req.on('error', (err) => done(false, `请求失败: ${err.message}`));
    req.on('timeout', () => {
      req.destroy();
      done(false, `请求超时 (${timeoutMs}ms)`);
    });
    req.end();
  });
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

/** 完整的三级自检。 */
export async function runSelfTest(endpoint: ProxyEndpoint, options: ProbeOptions = {}): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT;
  const probeUrls = options.probeUrls?.length
    ? options.probeUrls
    : ['https://cloudcode-pa.googleapis.com', 'https://oauth2.googleapis.com/token'];
  const blockedRegions = (options.blockedRegions ?? ['CN']).map((r) => r.toUpperCase());

  const steps: ProbeStep[] = [];

  // 1. 代理可达性
  const reach = await probeProxyReachable(endpoint, timeoutMs);
  steps.push({ name: '代理连通性', ok: reach.ok, detail: reach.detail, latencyMs: reach.latencyMs });

  if (!reach.ok) {
    return { ok: false, detectedType: reach.detectedType, steps };
  }

  // 2. HTTPS 穿透
  let httpsOk = false;
  for (const url of probeUrls) {
    const r = await probeHttpsThroughProxy(endpoint, url, timeoutMs);
    steps.push({ name: `HTTPS ${hostOf(url)}`, ok: r.ok, detail: r.detail, latencyMs: r.latencyMs });
    if (r.ok) {
      httpsOk = true;
      break;
    }
  }

  // 3. 出口 IP 与地区
  let exitIp: string | undefined;
  let country: string | undefined;
  let blocked = false;

  const ipResult = await probeExitIp(endpoint, options.ipLookupUrl ?? EXIT_IP_LOOKUP_URLS, timeoutMs);
  steps.push({ name: '出口 IP', ok: ipResult.ok, detail: ipResult.detail, latencyMs: ipResult.latencyMs });

  if (ipResult.ok) {
    exitIp = ipResult.ip;
    country = ipResult.country;
    if (country && blockedRegions.includes(country.toUpperCase())) {
      blocked = true;
      steps.push({
        name: '地区判定',
        ok: false,
        detail: `出口 IP 位于 ${country}，属于 Antigravity 后端的限制地区 —— 请切换代理节点`,
      });
    } else {
      steps.push({
        name: '地区判定',
        ok: true,
        detail: country ? `出口地区 ${country}，不在限制列表中` : '未取得地区信息（不影响连通性判定）',
      });
    }
  }

  return {
    ok: httpsOk && !blocked,
    detectedType: reach.detectedType,
    exitIp,
    country,
    blocked,
    steps,
  };
}

/**
 * 校验配置的 proxy.type 与实际探测结果是否一致。
 * 混合端口被写成 socks5（或反之）是最常见的配置错误。
 */
export function typeMismatchWarning(configured: ProxyEndpoint, detected: 'http' | 'socks5' | 'unknown'): string | null {
  if (detected === 'unknown') return null;
  if (configured.type === 'mixed') return null;
  const configuredAs = configured.type === 'socks5' ? 'socks5' : 'http';
  if (configuredAs !== detected) {
    return `配置的类型是 ${configured.type}，但探测到代理实际是 ${detected}。请修正 proxy.type。`;
  }
  return null;
}

export { supportsHttp, supportsSocks5 };

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
