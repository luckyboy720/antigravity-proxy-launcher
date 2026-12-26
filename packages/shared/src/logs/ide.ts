import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { applyEdits, modify, parse as parseJsonc } from 'jsonc-parser';

import { ideUserSettingsPath } from '../config/paths.ts';
import { ideSettingsPatch } from '../launch/flags.ts';
import type { ProxyEndpoint } from '../proxy/endpoint.ts';

/**
 * Antigravity IDE（VS Code fork）的 settings.json 读写。
 *
 * VS Code 默认忽略环境里的代理变量，扩展宿主必须显式配 http.proxy，
 * 且 http.proxySupport 必须是 "override" 才会覆盖默认行为。
 *
 * 用 jsonc-parser 做修改，以保留用户文件里的注释与格式。
 */

export interface IdeSettingsResult {
  ok: boolean;
  path: string;
  /** 是否实际改动了文件。 */
  changed: boolean;
  detail: string;
}

/**
 * 把代理设置写进 IDE 的 settings.json。
 * endpoint 为 null 时清空 http.proxy。
 */
export function applyIdeProxySettings(
  endpoint: ProxyEndpoint | null,
  env: NodeJS.ProcessEnv = process.env,
): IdeSettingsResult {
  const path = ideUserSettingsPath(env);
  const patch = ideSettingsPatch(endpoint);

  let text = '';
  if (existsSync(path)) {
    try {
      text = readFileSync(path, 'utf8');
    } catch (err) {
      return {
        ok: false,
        path,
        changed: false,
        detail: `读取失败: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const existing = parseJsonc(text) as Record<string, unknown> | undefined;

  // 已经一致就不写，避免无谓地改动文件
  let unchanged = true;
  for (const [key, value] of Object.entries(patch)) {
    if (existing?.[key] !== value) {
      unchanged = false;
      break;
    }
  }
  if (unchanged && existsSync(path)) {
    return { ok: true, path, changed: false, detail: '设置已是最新' };
  }

  let next = text;
  for (const [key, value] of Object.entries(patch)) {
    next = applyEdits(next, modify(next, [key], value, {
      formattingOptions: { insertSpaces: true, tabSize: 2 },
    }));
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, next, 'utf8');
  } catch (err) {
    return {
      ok: false,
      path,
      changed: false,
      detail: `写入失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return {
    ok: true,
    path,
    changed: true,
    detail: endpoint
      ? `已写入 http.proxy = http://${endpoint.host}:${endpoint.port}`
      : '已清空 http.proxy',
  };
}

/** 读取 IDE 当前的代理设置。 */
export function readIdeProxySettings(
  env: NodeJS.ProcessEnv = process.env,
): { path: string; httpProxy: string | null; proxySupport: string | null } {
  const path = ideUserSettingsPath(env);
  if (!existsSync(path)) return { path, httpProxy: null, proxySupport: null };
  try {
    const obj = parseJsonc(readFileSync(path, 'utf8')) as Record<string, unknown> | undefined;
    return {
      path,
      httpProxy: typeof obj?.['http.proxy'] === 'string' ? (obj['http.proxy'] as string) : null,
      proxySupport:
        typeof obj?.['http.proxySupport'] === 'string' ? (obj['http.proxySupport'] as string) : null,
    };
  } catch {
    return { path, httpProxy: null, proxySupport: null };
  }
}
