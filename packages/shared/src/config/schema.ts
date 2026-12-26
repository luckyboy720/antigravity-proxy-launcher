/**
 * 配置 schema。
 *
 * 上游 macOS 版的 Swift `ProxyConfig` 中 `log_level` / `dylib_log_enabled` / `proxy` / `fake_ip`
 * 均为非可选字段 —— 删掉任何一项都会让 macOS 版解码失败。故这里保留全部上游 key，
 * 其中 dylib / fake_ip 在 Windows/Linux 上是惰性的（无注入、无 FakeIP），固定为关闭值。
 *
 * `mitm` 段扩出 `enabled` / `host` / `port`：Swift `Codable` 的 keyed container 会忽略
 * 未知键，所以上游仍能正常解码这份文件。
 */

export const PROXY_TYPES = ['http', 'socks5', 'mixed'] as const;
export type ProxyType = (typeof PROXY_TYPES)[number];

export const LOG_LEVELS = ['debug', 'info', 'warn', 'warning', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export interface ProxyEndpointConfig {
  host: string;
  port: number;
  type: ProxyType;
}

export interface FakeIpConfig {
  enabled: boolean;
  cidr: string;
}

export interface MitmConfig {
  /** 上游字段：模型路由总开关。 */
  model_routing_enabled: boolean;
  /** Phase 2：MITM 网关总开关。 */
  enabled: boolean;
  host: string;
  port: number;
}

export interface TargetOverride {
  path: string | null;
}

export interface LauncherConfig {
  /** 追加到回环之后的额外 NO_PROXY 条目。 */
  no_proxy: string;
  /** 是否给 Chromium 注入 --proxy-server。 */
  chromium_proxy: boolean;
  /** 是否设置 ELECTRON_NO_UPDATER=1（有自动更新器会在重启时丢掉环境变量）。 */
  electron_no_updater: boolean;
  /** 是否把 http.proxy 写进 Antigravity IDE 的 settings.json。 */
  ide_http_proxy_setting: boolean;
  /** 用户级环境变量模式（影响全局，默认关闭）。 */
  env_var_mode: boolean;
  /** 是否给 CLI 注入 Node 预加载脚本（Node 的 http/https 不认 HTTP_PROXY）。 */
  node_preload_for_cli: boolean;
  /**
   * Antigravity 的认证模式。
   *
   * - `google`（默认）—— 用自己的 Google 账号登录，走 OAuth，
   *   界面显示「Continue with Google」，可用 Pro 计划。
   * - `gateway` —— 走企业网关（`gateway.enabled: true`），
   *   界面显示「Your plan: Enterprise Gateway」，**Google 登录入口不出现**。
   *
   * 实测（真实 Antigravity 2.38.0）：`gateway.enabled: true` 时 LS 直接判
   * 企业网关认证，用户想用自己账号 + Pro 计划时界面里根本没有登录按钮。
   */
  antigravity_auth_mode: 'google' | 'gateway';
  targets: {
    antigravity: TargetOverride;
    antigravity_ide: TargetOverride;
    agy: TargetOverride;
  };
}

export interface SelfTestConfig {
  probe_urls: string[];
  blocked_regions: string[];
}

export interface ProxyConfig {
  log_level: LogLevel;
  dylib_log_enabled: boolean;
  proxy: ProxyEndpointConfig;
  fake_ip: FakeIpConfig;
  mitm: MitmConfig;
  launcher: LauncherConfig;
  self_test: SelfTestConfig;
}

export interface AppSettings {
  hide_tray_icon: boolean;
  keep_gateway_alive: boolean;
  theme: 'system' | 'light' | 'dark';
  poll_interval: number;
  log_level: LogLevel;
}

export const DEFAULT_PROXY_CONFIG: ProxyConfig = {
  log_level: 'warn',
  dylib_log_enabled: false,
  proxy: { host: '127.0.0.1', port: 7890, type: 'mixed' },
  fake_ip: { enabled: false, cidr: '198.18.0.0/15' },
  mitm: {
    model_routing_enabled: false,
    enabled: false,
    host: '127.0.0.1',
    port: 18081,
  },
  launcher: {
    no_proxy: 'localhost,127.0.0.1,::1',
    chromium_proxy: true,
    electron_no_updater: true,
    ide_http_proxy_setting: true,
    env_var_mode: false,
    node_preload_for_cli: false,
    antigravity_auth_mode: 'google',
    targets: {
      antigravity: { path: null },
      antigravity_ide: { path: null },
      agy: { path: null },
    },
  },
  self_test: {
    probe_urls: ['https://cloudcode-pa.googleapis.com', 'https://oauth2.googleapis.com/token'],
    blocked_regions: ['CN'],
  },
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  hide_tray_icon: false,
  keep_gateway_alive: true,
  theme: 'system',
  poll_interval: 5,
  log_level: 'info',
};

/**
 * 回环地址集合。Antigravity 的 UI、OAuth 回调与内部服务都在回环：
 * LS 自身监听 127.0.0.1:62891(gRPC)/62892(HTTP)，sidecar gateway :62897，
 * 模型目录 :3425。代理掉回环会导致白屏或自调用死锁。
 */
export const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1'] as const;

// ---------------------------------------------------------------------------
// 校验器（手写，不引额外依赖）
// ---------------------------------------------------------------------------

export class ValidationError extends Error {}

function fail(path: string, expected: string, got: unknown): never {
  throw new ValidationError(`${path} 期望 ${expected}，实际为 ${JSON.stringify(got)}`);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseProxyType(v: unknown, path = 'proxy.type'): ProxyType {
  if (typeof v !== 'string') fail(path, 'string', v);
  if (!(PROXY_TYPES as readonly string[]).includes(v)) fail(path, `one of ${PROXY_TYPES.join('|')}`, v);
  return v as ProxyType;
}

export function parseLogLevel(v: unknown, path = 'log_level'): LogLevel {
  if (typeof v !== 'string') fail(path, 'string', v);
  if (!(LOG_LEVELS as readonly string[]).includes(v)) fail(path, `one of ${LOG_LEVELS.join('|')}`, v);
  return v as LogLevel;
}

export function parsePort(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) fail(path, 'integer', v);
  if (v < 1 || v > 65535) fail(path, 'port in 1..65535', v);
  return v;
}

export function parseHost(v: unknown, path: string): string {
  if (typeof v !== 'string') fail(path, 'string', v);
  const t = v.trim();
  if (!t) fail(path, 'non-empty string', v);
  return t;
}

function parseStringArray(v: unknown, path: string): string[] {
  if (!Array.isArray(v)) fail(path, 'string[]', v);
  return v.map((item, i) => {
    if (typeof item !== 'string') fail(`${path}[${i}]`, 'string', item);
    return item.trim();
  }).filter(Boolean);
}

function parseBool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') fail(path, 'boolean', v);
  return v;
}

function parseAuthMode(v: unknown, path: string): 'google' | 'gateway' {
  if (v !== 'google' && v !== 'gateway') fail(path, "'google' | 'gateway'", v);
  return v;
}

/**
 * 把任意 JSON 值解析成完整的 ProxyConfig。
 * 缺失字段回落到默认值；类型错误直接抛 ValidationError（由调用方决定是报错还是回退）。
 */
export function parseProxyConfig(raw: unknown): ProxyConfig {
  if (!isRecord(raw)) fail('proxy_config', 'object', raw);
  const d = DEFAULT_PROXY_CONFIG;

  const proxyRaw = isRecord(raw.proxy) ? raw.proxy : {};
  const fakeRaw = isRecord(raw.fake_ip) ? raw.fake_ip : {};
  const mitmRaw = isRecord(raw.mitm) ? raw.mitm : {};
  const launcherRaw = isRecord(raw.launcher) ? raw.launcher : {};
  const targetsRaw = isRecord(launcherRaw.targets) ? launcherRaw.targets : {};
  const selfRaw = isRecord(raw.self_test) ? raw.self_test : {};

  const parseTarget = (id: 'antigravity' | 'antigravity_ide' | 'agy', v: unknown): TargetOverride => {
    const t = isRecord(v) ? v : {};
    const p = t.path;
    if (p === null || p === undefined) return { path: null };
    if (typeof p !== 'string') fail(`launcher.targets.${id}.path`, 'string|null', p);
    const trimmed = p.trim();
    return { path: trimmed ? trimmed : null };
  };

  return {
    log_level: raw.log_level === undefined ? d.log_level : parseLogLevel(raw.log_level),
    dylib_log_enabled:
      raw.dylib_log_enabled === undefined ? d.dylib_log_enabled : parseBool(raw.dylib_log_enabled, 'dylib_log_enabled'),
    proxy: {
      host: proxyRaw.host === undefined ? d.proxy.host : parseHost(proxyRaw.host, 'proxy.host'),
      port: proxyRaw.port === undefined ? d.proxy.port : parsePort(proxyRaw.port, 'proxy.port'),
      type: proxyRaw.type === undefined ? d.proxy.type : parseProxyType(proxyRaw.type),
    },
    fake_ip: {
      enabled: fakeRaw.enabled === undefined ? d.fake_ip.enabled : parseBool(fakeRaw.enabled, 'fake_ip.enabled'),
      cidr: fakeRaw.cidr === undefined ? d.fake_ip.cidr : parseHost(fakeRaw.cidr, 'fake_ip.cidr'),
    },
    mitm: {
      model_routing_enabled:
        mitmRaw.model_routing_enabled === undefined
          ? d.mitm.model_routing_enabled
          : parseBool(mitmRaw.model_routing_enabled, 'mitm.model_routing_enabled'),
      enabled: mitmRaw.enabled === undefined ? d.mitm.enabled : parseBool(mitmRaw.enabled, 'mitm.enabled'),
      host: mitmRaw.host === undefined ? d.mitm.host : parseHost(mitmRaw.host, 'mitm.host'),
      port: mitmRaw.port === undefined ? d.mitm.port : parsePort(mitmRaw.port, 'mitm.port'),
    },
    launcher: {
      no_proxy:
        launcherRaw.no_proxy === undefined ? d.launcher.no_proxy : parseHost(launcherRaw.no_proxy, 'launcher.no_proxy'),
      chromium_proxy:
        launcherRaw.chromium_proxy === undefined
          ? d.launcher.chromium_proxy
          : parseBool(launcherRaw.chromium_proxy, 'launcher.chromium_proxy'),
      electron_no_updater:
        launcherRaw.electron_no_updater === undefined
          ? d.launcher.electron_no_updater
          : parseBool(launcherRaw.electron_no_updater, 'launcher.electron_no_updater'),
      ide_http_proxy_setting:
        launcherRaw.ide_http_proxy_setting === undefined
          ? d.launcher.ide_http_proxy_setting
          : parseBool(launcherRaw.ide_http_proxy_setting, 'launcher.ide_http_proxy_setting'),
      env_var_mode:
        launcherRaw.env_var_mode === undefined
          ? d.launcher.env_var_mode
          : parseBool(launcherRaw.env_var_mode, 'launcher.env_var_mode'),
      node_preload_for_cli:
        launcherRaw.node_preload_for_cli === undefined
          ? d.launcher.node_preload_for_cli
          : parseBool(launcherRaw.node_preload_for_cli, 'launcher.node_preload_for_cli'),
      antigravity_auth_mode:
        launcherRaw.antigravity_auth_mode === undefined
          ? d.launcher.antigravity_auth_mode
          : parseAuthMode(launcherRaw.antigravity_auth_mode, 'launcher.antigravity_auth_mode'),
      targets: {
        antigravity: parseTarget('antigravity', targetsRaw.antigravity),
        antigravity_ide: parseTarget('antigravity_ide', targetsRaw.antigravity_ide),
        agy: parseTarget('agy', targetsRaw.agy),
      },
    },
    self_test: {
      probe_urls:
        selfRaw.probe_urls === undefined
          ? [...d.self_test.probe_urls]
          : parseStringArray(selfRaw.probe_urls, 'self_test.probe_urls'),
      blocked_regions:
        selfRaw.blocked_regions === undefined
          ? [...d.self_test.blocked_regions]
          : parseStringArray(selfRaw.blocked_regions, 'self_test.blocked_regions'),
    },
  };
}

export function parseAppSettings(raw: unknown): AppSettings {
  if (!isRecord(raw)) fail('settings', 'object', raw);
  const d = DEFAULT_APP_SETTINGS;
  const theme = raw.theme;
  if (theme !== undefined && theme !== 'system' && theme !== 'light' && theme !== 'dark') {
    fail('theme', 'system|light|dark', theme);
  }
  const poll = raw.poll_interval === undefined ? d.poll_interval : raw.poll_interval;
  if (typeof poll !== 'number' || !Number.isFinite(poll) || poll <= 0) fail('poll_interval', 'positive number', poll);

  return {
    hide_tray_icon: raw.hide_tray_icon === undefined ? d.hide_tray_icon : parseBool(raw.hide_tray_icon, 'hide_tray_icon'),
    keep_gateway_alive:
      raw.keep_gateway_alive === undefined ? d.keep_gateway_alive : parseBool(raw.keep_gateway_alive, 'keep_gateway_alive'),
    theme: theme ?? d.theme,
    poll_interval: poll,
    log_level: raw.log_level === undefined ? d.log_level : parseLogLevel(raw.log_level),
  };
}
