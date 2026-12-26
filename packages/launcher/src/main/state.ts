import type { TargetId } from '@agl/shared';

/**
 * 启动器自己记录的运行态。
 *
 * 单独放在一个模块里，避免 ipc.ts 与 tray.ts 互相 import 形成循环依赖。
 */
export interface RunningRecord {
  pid?: number | undefined;
  installDir: string | null;
  nameHints: string[];
}

export const running = new Map<TargetId, RunningRecord>();

export function setRunning(id: TargetId, record: RunningRecord): void {
  running.set(id, record);
}

export function clearRunning(id: TargetId): void {
  running.delete(id);
}

export function getRunning(id: TargetId): RunningRecord | undefined {
  return running.get(id);
}

/** 是否存在已记录的运行实例（不含从系统进程扫描到的孤儿）。 */
export function hasRunningRecord(id: TargetId): boolean {
  return running.has(id);
}
