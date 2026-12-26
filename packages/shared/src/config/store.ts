import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_PROXY_CONFIG,
  parseAppSettings,
  parseProxyConfig,
  ValidationError,
} from './schema.ts';
import type { AppSettings, ProxyConfig } from './schema.ts';
import { DEFAULT_MODEL_ROUTING, parseModelRouting, RoutingValidationError } from './routing.ts';
import type { ModelRoutingConfig } from './routing.ts';
import { modelRoutingPath, proxyConfigPath, settingsPath } from './paths.ts';

/**
 * 配置读写。
 *
 * 写入策略是 read-modify-write：保留文件里我们不认识的键。
 * 这样同一份 proxy_config.json 可以被 macOS 版与本项目共同使用，
 * 不会被任一方静默丢弃对方的字段。
 */

export interface StoreOptions {
  env?: NodeJS.ProcessEnv;
  /** 配置文件损坏时是否回退默认值（默认 true）。 */
  recoverCorrupted?: boolean;
}

export interface LoadOutcome<T> {
  value: T;
  /** 配置文件损坏并已回退默认值时为 true。 */
  recovered: boolean;
  /** 损坏文件的备份路径（若有）。 */
  backupPath?: string;
  /** 文件不存在时为 true。 */
  missing: boolean;
}

function ensureDir(filePath: string): void {
  const dir = dirname(filePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function readJson(filePath: string): { parsed: unknown; missing: boolean } {
  if (!existsSync(filePath)) return { parsed: undefined, missing: true };
  const text = readFileSync(filePath, 'utf8');
  if (!text.trim()) return { parsed: undefined, missing: true };
  return { parsed: JSON.parse(text), missing: false };
}

function backupCorrupted(filePath: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = `${filePath}.corrupted.${stamp}`;
  try {
    renameSync(filePath, backup);
  } catch {
    /* 备份失败不阻断流程 */
  }
  return backup;
}

export function loadProxyConfig(options: StoreOptions = {}): LoadOutcome<ProxyConfig> {
  const env = options.env ?? process.env;
  const recover = options.recoverCorrupted ?? true;
  const file = proxyConfigPath(env);

  let parsed: unknown;
  let missing = false;
  try {
    const r = readJson(file);
    parsed = r.parsed;
    missing = r.missing;
  } catch (err) {
    if (!recover) throw err;
    const backupPath = backupCorrupted(file);
    const value = structuredClone(DEFAULT_PROXY_CONFIG);
    writeJson(file, value);
    return { value, recovered: true, backupPath, missing: false };
  }

  if (parsed === undefined) {
    return { value: structuredClone(DEFAULT_PROXY_CONFIG), recovered: false, missing: true };
  }

  try {
    return { value: parseProxyConfig(parsed), recovered: false, missing };
  } catch (err) {
    if (!recover) throw err;
    const backupPath = backupCorrupted(file);
    const value = structuredClone(DEFAULT_PROXY_CONFIG);
    writeJson(file, value);
    return { value, recovered: true, backupPath, missing: false };
  }
}

export function saveProxyConfig(config: ProxyConfig, options: StoreOptions = {}): void {
  const env = options.env ?? process.env;
  const file = proxyConfigPath(env);
  const existing = readRawObject(file);
  const merged = mergePreservingUnknownKeys(existing, config);
  writeJson(file, merged);
}

export function loadAppSettings(options: StoreOptions = {}): LoadOutcome<AppSettings> {
  const env = options.env ?? process.env;
  const recover = options.recoverCorrupted ?? true;
  const file = settingsPath(env);

  let parsed: unknown;
  let missing = false;
  try {
    const r = readJson(file);
    parsed = r.parsed;
    missing = r.missing;
  } catch (err) {
    if (!recover) throw err;
    const backupPath = backupCorrupted(file);
    const value = structuredClone(DEFAULT_APP_SETTINGS);
    writeJson(file, value);
    return { value, recovered: true, backupPath, missing: false };
  }

  if (parsed === undefined) {
    return { value: structuredClone(DEFAULT_APP_SETTINGS), recovered: false, missing: true };
  }

  try {
    return { value: parseAppSettings(parsed), recovered: false, missing };
  } catch (err) {
    if (!recover) throw err;
    const backupPath = backupCorrupted(file);
    const value = structuredClone(DEFAULT_APP_SETTINGS);
    writeJson(file, value);
    return { value, recovered: true, backupPath, missing: false };
  }
}

export function saveAppSettings(settings: AppSettings, options: StoreOptions = {}): void {
  const env = options.env ?? process.env;
  const file = settingsPath(env);
  const existing = readRawObject(file);
  const merged = mergePreservingUnknownKeys(existing, settings);
  writeJson(file, merged);
}

/**
 * 读取 model_routing.json。
 *
 * 语义与上游 macOS 版 `ModelRoutingService` 一致：
 *  - 文件不存在 → 返回默认配置（**不**写盘，由调用方决定何时落盘）；
 *  - 文件损坏 → 备份后回退默认配置。
 */
export function loadModelRouting(options: StoreOptions = {}): LoadOutcome<ModelRoutingConfig> {
  const env = options.env ?? process.env;
  const recover = options.recoverCorrupted ?? true;
  const file = modelRoutingPath(env);

  let parsed: unknown;
  let missing = false;
  try {
    const r = readJson(file);
    parsed = r.parsed;
    missing = r.missing;
  } catch (err) {
    if (!recover) throw err;
    const backupPath = backupCorrupted(file);
    const value = structuredClone(DEFAULT_MODEL_ROUTING);
    writeJson(file, value);
    return { value, recovered: true, backupPath, missing: false };
  }

  if (parsed === undefined) {
    return { value: structuredClone(DEFAULT_MODEL_ROUTING), recovered: false, missing: true };
  }

  try {
    return { value: parseModelRouting(parsed), recovered: false, missing };
  } catch (err) {
    if (!recover) throw err;
    const backupPath = backupCorrupted(file);
    const value = structuredClone(DEFAULT_MODEL_ROUTING);
    writeJson(file, value);
    return { value, recovered: true, backupPath, missing: false };
  }
}

/**
 * 写回 model_routing.json。
 *
 * 与 proxy_config.json 同样的策略：保留文件里我们不认识的键
 * （上游 macOS 版会写自己的 UI 字段，不能因为本项目不认识就抹掉）。
 */
export function saveModelRouting(config: ModelRoutingConfig, options: StoreOptions = {}): void {
  const env = options.env ?? process.env;
  const file = modelRoutingPath(env);
  const existing = readRawObject(file);
  const merged = mergePreservingUnknownKeys(existing, config);
  writeJson(file, merged);
}

function readRawObject(file: string): Record<string, unknown> {
  try {
    const r = readJson(file);
    return typeof r.parsed === 'object' && r.parsed !== null && !Array.isArray(r.parsed)
      ? (r.parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * 以 known 为准更新 existing，但保留 existing 里 known 未覆盖的顶层键。
 * 只做一层深合并：嵌套对象（proxy/mitm/launcher 等）整体覆盖，
 * 因为这些对象的字段由 schema 完整定义。
 */
function mergePreservingUnknownKeys(existing: Record<string, unknown>, known: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { ...existing };
  const knownObj = known as Record<string, unknown>;
  for (const key of Object.keys(knownObj)) {
    out[key] = knownObj[key];
  }
  return out;
}

function writeJson(file: string, value: unknown): void {
  ensureDir(file);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * 诊断用的配置快照：把配置、路径、环境变量、平台信息汇总成可复制文本。
 */
export function collectConfigSnapshot(env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const proxy = loadProxyConfig({ env });
  const settings = loadAppSettings({ env });
  return {
    configRoot: proxyConfigPath(env).replace(/[^\\/]+$/, ''),
    proxyConfigPath: proxyConfigPath(env),
    settingsPath: settingsPath(env),
    proxy: proxy.value,
    settings: settings.value,
    proxyRecovered: proxy.recovered,
    settingsRecovered: settings.recovered,
  };
}

export { ValidationError };

/** 供诊断使用的辅助：列出配置目录下所有文件。 */
export function listConfigFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const dir = proxyConfigPath(env).replace(/[^\\/]+$/, '');
  try {
    return readdirSync(dir).map((f) => join(dir, f));
  } catch {
    return [];
  }
}
