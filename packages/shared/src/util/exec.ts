/**
 * 执行外部命令的薄封装。
 *
 * 刻意不抛异常：调用方通常需要区分「命令不存在」与「命令返回非零」，
 * 并把原始输出展示给用户（诊断页的一键复制报告依赖这个）。
 */

import { execFile } from 'node:child_process';

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
  /** 命令无法启动时为 true（ENOENT / EACCES 等）。 */
  spawnError: boolean;
}

/**
 * 运行一个命令并收集输出。
 *
 * @param file 可执行文件路径或名字
 * @param args 参数数组（不经 shell，避免转义问题）
 * @param timeoutMs 超时毫秒数
 */
export function runCommand(
  file: string,
  args: string[],
  timeoutMs = 15000,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ code: 0, stdout: String(stdout), stderr: String(stderr), spawnError: false });
          return;
        }
        const code =
          typeof (err as { code?: unknown }).code === 'number'
            ? ((err as { code: number }).code as number)
            : 1;
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? err.message ?? ''),
          spawnError: (err as { code?: unknown }).code === 'ENOENT',
        });
      },
    );
  });
}
