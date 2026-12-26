import { bareHostPort } from '../proxy/endpoint.ts';
import type { ProxyEndpoint } from '../proxy/endpoint.ts';

/**
 * Chromium / Electron 命令行开关。
 *
 * `--proxy-server` 不带凭据 —— Chromium 无法通过它做代理认证。
 * 需要认证时凭据只写进环境变量（见 env.ts）。
 */

/**
 * Chromium 的回环绕过列表，格式与 `--proxy-bypass-list` 一致（分号分隔）。
 *
 * 注意 IPv6 必须写成 `[::1]` —— Chromium 的 bypass 语法要求 IP 字面量用方括号包裹，
 * 写成裸 `::1` 会被当成普通字符串而匹配不到。
 * 这与 NO_PROXY 的写法不同（NO_PROXY 用裸 `::1`）。
 */
export const CHROMIUM_BYPASS_LIST = 'localhost;127.0.0.1;[::1]';

export interface BuildFlagsOptions {
  endpoint: ProxyEndpoint | null;
  /** 是否注入 --proxy-server。 */
  chromiumProxy: boolean;
  /**
   * 是否忽略 TLS 校验错误。
   *
   * Antigravity 的 Electron 主进程要加载语言服务器的自签名 HTTPS 地址
   * （`https://127.0.0.1:<port>/#t=...`）。Chromium 只认 Windows 证书库，
   * 不认 Go 的 `SSL_CERT_FILE`，所以只要 CA 没装进系统证书库，
   * hub 窗口就加载不出来（表现为「启动了但没有界面」）。
   *
   * 装 CA 到系统证书库需要人工点「安全警告」确认框，无人值守做不到，
   * 所以这里默认加 `--ignore-certificate-errors`：
   * 它只影响这个进程的 TLS 校验，且 MITM CA 本来就是自己签的。
   */
  ignoreCertificateErrors?: boolean;
  /** 用户追加的自定义参数（放在最后，可以覆盖前面的开关）。 */
  extraArgs?: string[];
}

/**
 * 构造启动参数。
 *
 * 代理开关在前，用户自定义参数在后 —— Chromium 中后出现的同名开关生效，
 * 所以用户可以有意覆盖默认行为。
 */
export function buildChromiumFlags(options: BuildFlagsOptions): string[] {
  const args: string[] = [];

  if (options.endpoint && options.chromiumProxy) {
    args.push(`--proxy-server=http://${bareHostPort(options.endpoint)}`);
    args.push(`--proxy-bypass-list=${CHROMIUM_BYPASS_LIST}`);
  }

  if (options.ignoreCertificateErrors) {
    args.push('--ignore-certificate-errors');
  }

  if (options.extraArgs?.length) args.push(...options.extraArgs);
  return args;
}

/**
 * 解析用户输入的自定义参数字符串。
 * 支持空格分隔与引号包裹。
 */
export function parseExtraArgs(input: string | undefined | null): string[] {
  if (!input) return [];
  const trimmed = input.trim();
  if (!trimmed) return [];

  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(trimmed)) !== null) {
    const value = m[1] ?? m[2] ?? m[3];
    if (value) out.push(value);
  }
  return out;
}

/**
 * Antigravity IDE（VS Code fork）的 settings.json 片段。
 *
 * VS Code 默认忽略环境里的代理变量，扩展宿主必须显式配 http.proxy，
 * 且 http.proxySupport 必须是 "override" 才会覆盖默认行为。
 */
export const IDE_SETTINGS = {
  'http.proxy': '',
  'http.proxySupport': 'override',
} as const;

/** 生成 IDE 的 settings.json 覆盖片段。 */
export function ideSettingsPatch(endpoint: ProxyEndpoint | null): Record<string, string> {
  return {
    'http.proxy': endpoint ? `http://${bareHostPort(endpoint)}` : '',
    'http.proxySupport': 'override',
  };
}
