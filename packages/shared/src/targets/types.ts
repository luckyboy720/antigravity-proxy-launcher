/**
 * 目标应用描述。
 *
 * 替代上游 Swift 的 `TargetApp` 枚举，把「怎么找到它」「怎么启动它」
 * 「启动时要注入什么」拆成可跨平台描述的数据。
 */

export const TARGET_IDS = ['antigravity', 'antigravity_ide', 'agy'] as const;
export type TargetId = (typeof TARGET_IDS)[number];

export const TARGET_KINDS = ['electron_app', 'vscode_fork', 'cli'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export type PathSource = 'default' | 'registry' | 'user' | 'env';

export interface PathCandidate {
  path: string;
  source: PathSource;
}

export interface TargetDescriptor {
  id: TargetId;
  displayName: string;
  kind: TargetKind;
  /** 候选可执行文件路径，按优先级排列。 */
  execCandidates: PathCandidate[];
  /** 取版本号用的参数；GUI 应用留空。 */
  versionArgs: string[];
  /** 启动时额外注入的环境变量。 */
  extraEnv: Record<string, string>;
  /** 是否需要注入 Chromium 代理开关。 */
  wantsChromiumFlags: boolean;
  /** 是否需要写 IDE 的 settings.json（VS Code fork 的扩展宿主不认环境变量）。 */
  wantsIdeSettings: boolean;
  /**
   * 是否需要把代理写进 Antigravity 自己的 `~/.gemini/config/config.json`
   * 的 `gateway.proxy` 字段。
   *
   * Antigravity 的 Go 语言服务器用两套出网方式：gRPC 通道认环境变量，
   * 而 OAuth token 交换（oauth2.googleapis.com/token）走 jetski gateway
   * 包自建的 transport，**只读配置文件**，不读环境变量。不写这一项，
   * Google 登录必然失败在换 token 那一步。
   */
  wantsAntigravityConfig: boolean;
  /** 用于在进程列表里识别该目标的可执行文件名片段。 */
  processNameHints: string[];
}

export interface DetectedTarget {
  descriptor: TargetDescriptor;
  /** 命中的可执行文件路径；未找到则为 null。 */
  exePath: string | null;
  /** 安装目录（可执行文件所在的应用目录）。 */
  installDir: string | null;
  version: string | null;
  running: boolean;
  /** 命中的候选来源，便于 UI 说明「路径是从哪来的」。 */
  matchedSource: PathSource | null;
}
