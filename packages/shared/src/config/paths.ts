import { homedir, platform } from 'node:os';
import { join } from 'node:path';

/**
 * 配置根目录解析。
 *
 * ⚠️ Windows 上必须用与 Antigravity 数据目录**不同**的名字：
 * Windows 路径不区分大小写，`%APPDATA%\antigravity` 与 Antigravity 自己的
 * `%APPDATA%\Antigravity` 其实是同一个目录 —— 我们的 `settings.json`
 * 会直接落进 Antigravity 的数据目录里。
 *
 * 因此：
 *   - Windows: %APPDATA%\antigravity-proxy-launcher\
 *   - Linux:   $XDG_CONFIG_HOME/antigravity\（回退 ~/.config/antigravity\）
 *     Linux 上配置目录（XDG_CONFIG_HOME）与数据目录（XDG_DATA_HOME）本来就不同，
 *     所以沿用上游 macOS 版的 `antigravity` 名字不会冲突，还能与 macOS 版互通配置。
 *
 * `ANTIGRAVITY_LAUNCHER_CONFIG_DIR` 可覆盖整个根目录，测试用。
 */
export function configRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.ANTIGRAVITY_LAUNCHER_CONFIG_DIR;
  if (override && override.trim()) return override.trim();

  if (platform() === 'win32') {
    const appData = env.APPDATA;
    if (appData && appData.trim()) return join(appData.trim(), 'antigravity-proxy-launcher');
    return join(homedir(), 'AppData', 'Roaming', 'antigravity-proxy-launcher');
  }

  const xdg = env.XDG_CONFIG_HOME;
  if (xdg && xdg.trim()) return join(xdg.trim(), 'antigravity');
  return join(homedir(), '.config', 'antigravity');
}

/** 上游 macOS 版使用的配置文件名，保持一致以便共享同一份配置。 */
export const CONFIG_FILES = {
  proxy: 'proxy_config.json',
  settings: 'settings.json',
  modelRouting: 'model_routing.json',
} as const;

export function proxyConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configRoot(env), CONFIG_FILES.proxy);
}

export function settingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configRoot(env), CONFIG_FILES.settings);
}

export function modelRoutingPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configRoot(env), CONFIG_FILES.modelRouting);
}

/** 网关导出的 goproxy CA（安装信任用）。 */
export function gatewayCaCertPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configRoot(env), 'goproxy_ca.pem');
}

/**
 * Linux 上注入给 Go 子进程的「系统根证书 + MITM CA」合并包。
 *
 * Windows 上不需要它 —— 装了用户 Root 库后 Go 与 Chromium 都认。
 */
export function combinedCaBundlePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configRoot(env), 'combined_ca.pem');
}

export function launcherLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configRoot(env), 'launcher.log');
}

/**
 * Antigravity 自身的数据与日志目录（与配置目录无关，Windows 上是 %APPDATA%\Antigravity）。
 * 日志查看功能依赖这些路径。
 */
export function antigravityDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (platform() === 'win32') {
    const appData = env.APPDATA;
    if (appData && appData.trim()) return join(appData.trim(), 'Antigravity');
    return join(homedir(), 'AppData', 'Roaming', 'Antigravity');
  }
  const xdg = env.XDG_DATA_HOME;
  if (xdg && xdg.trim()) return join(xdg.trim(), 'Antigravity');
  return join(homedir(), '.local', 'share', 'Antigravity');
}

/** Antigravity CLI（agy）的日志目录：~/.gemini/antigravity/log。 */
export function antigravityCliLogDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(homedir(), '.gemini', 'antigravity', 'log');
}

/** Antigravity IDE（VS Code fork）的用户设置目录。 */
export function ideUserSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  if (platform() === 'win32') {
    const appData = env.APPDATA;
    if (appData && appData.trim()) return join(appData.trim(), 'Antigravity IDE', 'User', 'settings.json');
    return join(homedir(), 'AppData', 'Roaming', 'Antigravity IDE', 'User', 'settings.json');
  }
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg && xdg.trim()) return join(xdg.trim(), 'Antigravity IDE', 'User', 'settings.json');
  return join(homedir(), '.config', 'Antigravity IDE', 'User', 'settings.json');
}
