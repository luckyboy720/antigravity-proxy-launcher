import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';

/**
 * Antigravity 语言服务器（Go 进程）自己的配置文件读写。
 *
 * ## 为什么必须改这个文件
 *
 * Antigravity 的 Go 语言服务器有两种出网方式，互不相通：
 *
 * 1. **gRPC 通道**（play.googleapis.com 等）：用 Go 标准库
 *    `http.ProxyFromEnvironment`，认 `HTTP_PROXY` / `HTTPS_PROXY` 环境变量。
 *    启动器注入环境变量后这条路就通了。
 *
 * 2. **OAuth token 交换**（oauth2.googleapis.com/token）：走
 *    `google3/third_party/jetski/gateway` 包的 `AuthProvider.GetHTTPClient`，
 *    其 transport 由 `gateway.LoadProxyURL` 构建 —— **只读配置文件里的
 *    `gateway.proxy`，不读环境变量**。
 *
 * 实测（真实 Antigravity 2.38.0，Windows）：只注入环境变量时，
 * token 交换会直连 oauth2.googleapis.com 并超时，界面报
 * `Sign-in failed while exchanging authorization code.`；
 * 在 `~/.gemini/config/config.json` 的 `gateway` 段写入 `proxy` 后，
 * 同一流程 `code_exchanged` 成功、`has_token=true`。
 *
 * ## 为什么不能覆盖整个文件
 *
 * `~/.gemini/config/config.json` 里还有 plugins / sidecars / userSettings
 * 等 Antigravity 自己写的段，直接覆盖会把用户的插件配置清掉。
 * 所以这里只做**字段级合并**：只改 `gateway.proxy`，其余原样保留。
 */

/** Antigravity 语言服务器真正读取的配置文件路径。 */
export function antigravityConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const geminiDir = env.GEMINI_DIR?.trim();
  const base = geminiDir ? geminiDir : join(homedir(), '.gemini');
  return join(base, 'config', 'config.json');
}

/**
 * Antigravity 的两种认证模式，由 `gateway.enabled` 决定：
 *
 * - `enabled: true`  → **企业网关模式**。界面显示
 *   「Your plan: Enterprise Gateway / Authenticated via Enterprise Gateway」，
 *   Google 登录入口根本不出现，拿不到 Pro 配额。
 * - `enabled: false` → **Google 个人账号模式**。界面出现
 *   「Continue with Google」，走 OAuth 登录自己的账号。
 *
 * 用户想用自己的 Google 账号 + Pro 计划时，必须是后者。
 */
export type AntigravityAuthMode = 'gateway' | 'google';

/**
 * 把代理 URL 写进 Antigravity 配置的 `gateway.proxy`。
 *
 * @param proxyUrl 代理 URL；传 null / 空串表示清除该字段。
 * @returns 是否真的改动了文件。
 */
export async function applyAntigravityProxy(
  proxyUrl: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return patchAntigravityConfig((gateway) => {
    if (proxyUrl?.trim()) gateway.proxy = proxyUrl.trim();
    else delete gateway.proxy;
  }, env);
}

/**
 * 设置 Antigravity 的认证模式（写 `gateway.enabled`）。
 */
export async function applyAntigravityAuthMode(
  mode: AntigravityAuthMode,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return patchAntigravityConfig((gateway) => {
    gateway.enabled = mode === 'gateway';
  }, env);
}

/**
 * 读出当前的认证模式。
 */
export async function readAntigravityAuthMode(
  env: NodeJS.ProcessEnv = process.env,
): Promise<AntigravityAuthMode> {
  try {
    const raw = await readFile(antigravityConfigPath(env), 'utf8');
    const config = JSON.parse(raw) as Record<string, unknown>;
    const gateway = config.gateway as Record<string, unknown> | undefined;
    return gateway?.enabled === true ? 'gateway' : 'google';
  } catch {
    return 'google';
  }
}

/**
 * 读改写 Antigravity 配置的 `gateway` 段。
 *
 * 只动 `gateway` 这一个段，其余（plugins / sidecars / userSettings / models …）
 * 原样保留 —— Antigravity 自己也在写这个文件，整体覆盖会清掉用户的配置。
 */
async function patchAntigravityConfig(
  mutate: (gateway: Record<string, unknown>) => void,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const file = antigravityConfigPath(env);

  let raw = '';
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    // 文件不存在：没有 gateway 段要改，直接放弃。
    return false;
  }

  let config: Record<string, unknown>;
  try {
    config = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // 配置坏了就不动它，避免覆盖用户数据。
    return false;
  }

  const gateway = (config.gateway ?? {}) as Record<string, unknown>;
  const before = JSON.stringify(gateway);

  mutate(gateway);

  if (JSON.stringify(gateway) === before) return false;

  config.gateway = gateway;

  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  return true;
}

/** 读出当前生效的 `gateway.proxy`。 */
export async function readAntigravityProxy(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  try {
    const raw = await readFile(antigravityConfigPath(env), 'utf8');
    const config = JSON.parse(raw) as Record<string, unknown>;
    const gateway = config.gateway as Record<string, unknown> | undefined;
    const p = gateway?.proxy;
    return typeof p === 'string' && p.trim() ? p.trim() : null;
  } catch {
    return null;
  }
}
