import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { antigravityCliLogDir, antigravityDataRoot } from '../config/paths.ts';

/**
 * 日志来源。
 *
 * 三个来源都要看：
 * - 桌面版语言服务器日志：%APPDATA%\Antigravity\logs\language_server.log
 * - 桌面版主进程日志：%APPDATA%\Antigravity\logs\main.log
 * - CLI 日志：~/.gemini/antigravity/log/cli-*.log
 *
 * 历史上真实的失败标记（"You are not logged into Antigravity"）出现在 CLI 日志里，
 * 桌面版日志里反而没有 —— 所以两个都要扫。
 */

export type LogSourceId = 'language_server' | 'main' | 'cli';

export interface LogSource {
  id: LogSourceId;
  displayName: string;
  path: string;
  exists: boolean;
  size: number;
  modifiedAt: string | null;
}

export interface LogLine {
  source: LogSourceId;
  lineNumber: number;
  text: string;
  severity: 'error' | 'warn' | 'info';
}

/**
 * 失败标记。用于自检与日志页高亮。
 *
 * 注意不要匹配裸的 `ERROR` —— 语言服务器每行都带 `ERROR: logging before google.Init:`
 * 前缀，那是 glog 的初始化产物，不是真的错误。
 */
export const FAILURE_MARKERS = [
  'i/o timeout',
  'not logged into Antigravity',
  'error getting token source',
  'connection refused',
  'no such host',
  'certificate signed by unknown authority',
  'x509:',
  'unsupported protocol scheme',
] as const;

/** 成功标记。 */
export const SUCCESS_MARKERS = [
  'Auth succeeded',
  'Wrote hub discovery file',
  'refreshing features and managers',
] as const;

export function listLogSources(env: NodeJS.ProcessEnv = process.env): LogSource[] {
  const dataRoot = antigravityDataRoot(env);
  const logsDir = join(dataRoot, 'logs');

  const sources: LogSource[] = [
    {
      id: 'language_server',
      displayName: '语言服务器日志',
      path: join(logsDir, 'language_server.log'),
      exists: false,
      size: 0,
      modifiedAt: null,
    },
    {
      id: 'main',
      displayName: '主进程日志',
      path: join(logsDir, 'main.log'),
      exists: false,
      size: 0,
      modifiedAt: null,
    },
  ];

  for (const s of sources) {
    if (existsSync(s.path)) {
      try {
        const st = statSync(s.path);
        s.exists = true;
        s.size = st.size;
        s.modifiedAt = st.mtime.toISOString();
      } catch {
        /* ignore */
      }
    }
  }

  // CLI 日志取最新一个
  const cliDir = antigravityCliLogDir(env);
  const cliPath = newestCliLog(cliDir);
  sources.push({
    id: 'cli',
    displayName: 'CLI 日志（最新）',
    path: cliPath ?? join(cliDir, '(无)'),
    exists: cliPath !== null,
    size: cliPath ? safeSize(cliPath) : 0,
    modifiedAt: cliPath ? safeMtime(cliPath) : null,
  });


  return sources;
}

function newestCliLog(dir: string): string | null {
  try {
    const files = readdirSync(dir).filter((f) => f.startsWith('cli-') && f.endsWith('.log'));
    if (!files.length) return null;
    let best: string | undefined = files[0];
    let bestTime = -1;
    for (const f of files) {
      const t = safeMtimeMs(join(dir, f));
      if (t > bestTime) {
        bestTime = t;
        best = f;
      }
    }
    return best ? join(dir, best) : null;
  } catch {
    return null;
  }
}

function safeMtimeMs(p: string): number {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return -1;
  }
}

function safeSize(p: string): number {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}

function safeMtime(p: string): string | null {
  try {
    return statSync(p).mtime.toISOString();
  } catch {
    return null;
  }
}

export interface ReadLogOptions {
  /** 最多返回的行数（从文件末尾往前取）。 */
  maxLines?: number;
  /** 只保留含该关键词的行（不区分大小写）。 */
  filter?: string | null;
  /** 只保留命中失败标记的行。 */
  failuresOnly?: boolean;
}

export interface LogSummary {
  source: LogSourceId;
  path: string;
  totalLines: number;
  failureHits: number;
  successHits: number;
  /** 命中的失败标记名。 */
  matchedMarkers: string[];
  lines: LogLine[];
}

/** 读取并分析日志。 */
export function readLog(source: LogSource, options: ReadLogOptions = {}): LogSummary {
  const maxLines = options.maxLines ?? 500;
  const text = readFileSafe(source.path);
  if (text === null) {
    return {
      source: source.id,
      path: source.path,
      totalLines: 0,
      failureHits: 0,
      successHits: 0,
      matchedMarkers: [],
      lines: [],
    };
  }

  const allLines = text.split(/\r?\n/);
  const totalLines = allLines.length;

  let failureHits = 0;
  let successHits = 0;
  const matched = new Set<string>();

  const all = allLines.map((text2, i) => ({ text: text2, lineNumber: i + 1 }));

  for (const line of all) {
    const lower = line.text.toLowerCase();
    for (const marker of FAILURE_MARKERS) {
      if (lower.includes(marker.toLowerCase())) {
        failureHits += 1;
        matched.add(marker);
        break;
      }
    }
    for (const marker of SUCCESS_MARKERS) {
      if (line.text.includes(marker)) {
        successHits += 1;
        break;
      }
    }
  }

  let selected = all;
  if (options.failuresOnly) {
    selected = all.filter((l) => FAILURE_MARKERS.some((m) => l.text.toLowerCase().includes(m.toLowerCase())));
  } else if (options.filter) {
    const needle = options.filter.toLowerCase();
    selected = all.filter((l) => l.text.toLowerCase().includes(needle));
  }

  const lines = selected.slice(-maxLines).map((l) => ({
    source: source.id,
    lineNumber: l.lineNumber,
    text: l.text,
    severity: classify(l.text),
  }));

  return {
    source: source.id,
    path: source.path,
    totalLines,
    failureHits,
    successHits,
    matchedMarkers: [...matched],
    lines,
  };
}

function classify(text: string): 'error' | 'warn' | 'info' {
  const lower = text.toLowerCase();
  if (FAILURE_MARKERS.some((m) => lower.includes(m.toLowerCase()))) return 'error';
  if (lower.includes('warn')) return 'warn';
  return 'info';
}

function readFileSafe(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** 汇总所有来源的关键计数，供「运行状态」页展示。 */
export interface LogHealth {
  source: LogSourceId;
  path: string;
  exists: boolean;
  failureHits: number;
  successHits: number;
  matchedMarkers: string[];
  modifiedAt: string | null;
}

export function summarizeLogs(env: NodeJS.ProcessEnv = process.env): LogHealth[] {
  return listLogSources(env).map((s) => {
    const summary = readLog(s, { maxLines: 0 });
    return {
      source: s.id,
      path: s.path,
      exists: s.exists,
      failureHits: summary.failureHits,
      successHits: summary.successHits,
      matchedMarkers: summary.matchedMarkers,
      modifiedAt: s.modifiedAt,
    };
  });
}
