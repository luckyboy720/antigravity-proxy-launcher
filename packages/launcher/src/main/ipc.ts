import { dialog, ipcMain, shell } from 'electron';
import { join } from 'node:path';

import {
  antigravityCliLogDir,
  antigravityDataRoot,
  configRoot,
  detectAllTargets,
  detectTarget,
  ideUserSettingsPath,
  launcherLogPath,
  listLogSources,
  listTargetProcesses,
  loadAppSettings,
  loadModelRouting,
  loadProxyConfig,
  proxyConfigPath,
  readIdeProxySettings,
  readLog,
  resolveEffectiveProxy,
  saveAppSettings,
  saveModelRouting,
  saveProxyConfig,
  settingsPath,
  summarizeLogs,
} from '@agl/shared';
import type { AppSettings, ProxyConfig, TargetId } from '@agl/shared';

import { isRunning, performLaunch, performSelfTest, performStop } from './actions.ts';
import { caStatus, ensureGatewayRunning, gatewayStatus, installCa, stopGatewayProcess, uninstallCa } from './gateway.ts';
import { getRunning, running } from './state.ts';
import { refreshTray, setTargetRunning } from './tray.ts';
import { showMainWindow } from './window.ts';

/**
 * IPC 层 —— 渲染进程与主进程之间的全部通道。
 *
 * 关键约束：`packages/shared` 不依赖 electron，所有业务逻辑都在 shared 里，
 * 主进程只做「把 shared 的结果转给渲染进程」这一层薄封装。
 * 这样 shared 可以直接用 `node --test` 跑测试。
 */

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`${field} 必须是字符串`);
  return value;
}

function optionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error('路径必须是字符串或 null');
  return value;
}

export function registerIpc(): void {
  // ---- 配置 ----
  ipcMain.handle('config:get', () => {
    const proxy = loadProxyConfig();
    const settings = loadAppSettings();
    return {
      proxy: proxy.value,
      settings: settings.value,
      recovered: proxy.recovered || settings.recovered,
      backupPath: proxy.backupPath ?? settings.backupPath ?? null,
    };
  });

  ipcMain.handle('config:set', (_e, payload: { proxy?: unknown; settings?: unknown }) => {
    if (payload?.proxy !== undefined) {
      const current = loadProxyConfig().value;
      // 渲染进程提交的是完整对象，这里只接受已知的顶层键
      const merged = { ...current, ...(payload.proxy as Partial<ProxyConfig>) };
      saveProxyConfig(merged);
    }
    if (payload?.settings !== undefined) {
      const current = loadAppSettings().value;
      saveAppSettings({ ...current, ...(payload.settings as Partial<AppSettings>) });
    }
    return { ok: true };
  });

  ipcMain.handle('config:paths', () => {
    const env = process.env;
    return {
      configRoot: configRoot(env),
      proxyConfig: proxyConfigPath(env),
      settings: settingsPath(env),
      launcherLog: launcherLogPath(env),
      ideSettings: ideUserSettingsPath(env),
      antigravityData: antigravityDataRoot(env),
      cliLogDir: antigravityCliLogDir(env),
      logsDir: join(antigravityDataRoot(env), 'logs'),
    };
  });

  // ---- 模型路由配置（model_routing.json）----
  ipcMain.handle('routing:get', () => {
    const r = loadModelRouting();
    return {
      routing: r.value,
      recovered: r.recovered,
      backupPath: r.backupPath ?? null,
      missing: r.missing,
    };
  });

  ipcMain.handle('routing:set', (_e, payload: { routing?: unknown }) => {
    const current = loadModelRouting().value;
    const merged = { ...current, ...(payload?.routing as object) };
    saveModelRouting(merged);
    return { ok: true };
  });

  // ---- 目标检测 ----
  ipcMain.handle('targets:detect', async () => {
    const cfg = loadProxyConfig().value;
    const detected = await detectAllTargets({
      userPaths: {
        antigravity: cfg.launcher.targets.antigravity.path,
        antigravity_ide: cfg.launcher.targets.antigravity_ide.path,
        agy: cfg.launcher.targets.agy.path,
      },
    });

    for (const t of detected) {
      const rec = getRunning(t.descriptor.id);
      if (rec?.pid) {
        t.running = true;
      } else if (t.installDir) {
        const procs = await listTargetProcesses({ installDir: t.installDir });
        t.running = procs.length > 0;
      }
    }

    await syncTrayState();
    return detected;
  });

  ipcMain.handle('targets:pick', async (_e, payload: { id: unknown }) => {
    const id = requireString(payload?.id, 'id') as TargetId;
    const result = await dialog.showOpenDialog({
      title: '选择 Antigravity 可执行文件',
      properties: ['openFile'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false };

    const cfg = loadProxyConfig().value;
    cfg.launcher.targets[id] = { path: result.filePaths[0] };
    saveProxyConfig(cfg);
    const detected = await detectTarget(id, { userPath: result.filePaths[0] });
    return { ok: true, detected };
  });

  // ---- 连通性自检 ----
  ipcMain.handle('selftest:run', async () => performSelfTest());

  // ---- MITM 网关 ----
  ipcMain.handle('gateway:status', async () => gatewayStatus());

  ipcMain.handle('gateway:start', async () => {
    const r = await ensureGatewayRunning();
    return { ok: r.ok, message: r.message };
  });

  ipcMain.handle('gateway:stop', async () => {
    const r = await stopGatewayProcess();
    return { ok: r.ok, message: r.message };
  });

  // ---- CA 信任 ----
  ipcMain.handle('ca:status', async () => caStatus());

  ipcMain.handle('ca:install', async () => installCa());

  ipcMain.handle('ca:uninstall', async () => uninstallCa());

  // ---- 启动 / 停止 ----
  ipcMain.handle('app:launch', async (_e, payload: { id: unknown; noProxy?: unknown }) => {
    const id = requireString(payload?.id, 'id') as TargetId;
    const noProxy = payload?.noProxy === true;
    const result = await performLaunch(id, noProxy);
    await syncTrayState();
    return result;
  });

  ipcMain.handle('app:stop', async (_e, payload: { id: unknown }) => {
    const id = requireString(payload?.id, 'id') as TargetId;
    const report = await performStop(id);
    await syncTrayState();
    return { ok: true, report };
  });

  ipcMain.handle('app:status', async () => {
    const out: Record<string, { running: boolean; pid: number | null; processes: number }> = {};
    for (const id of ['antigravity', 'antigravity_ide', 'agy'] as TargetId[]) {
      out[id] = await isRunning(id);
    }
    await syncTrayState();
    return out;
  });

  // ---- 日志 ----
  ipcMain.handle('logs:list', () => listLogSources());

  ipcMain.handle('logs:read', (_e, payload: { source?: unknown; filter?: unknown; failuresOnly?: unknown }) => {
    const sourceId = requireString(payload?.source, 'source');
    const sources = listLogSources();
    const source = sources.find((s) => s.id === sourceId);
    if (!source) return { ok: false, message: `未知日志来源: ${sourceId}` };

    const summary = readLog(source, {
      maxLines: 1000,
      filter: typeof payload?.filter === 'string' && payload.filter ? payload.filter : null,
      failuresOnly: payload?.failuresOnly === true,
    });
    return { ok: true, summary };
  });

  ipcMain.handle('logs:summary', () => summarizeLogs());

  // ---- 诊断 ----
  ipcMain.handle('diagnostics:collect', async () => {
    const cfg = loadProxyConfig();
    const settings = loadAppSettings();
    const routing = loadModelRouting();
    const detected = await detectAllTargets({
      userPaths: {
        antigravity: cfg.value.launcher.targets.antigravity.path,
        antigravity_ide: cfg.value.launcher.targets.antigravity_ide.path,
        agy: cfg.value.launcher.targets.agy.path,
      },
    });
    const endpoint = resolveEffectiveProxy(cfg.value);
    const ide = readIdeProxySettings();
    const gw = await gatewayStatus();
    const ca = await caStatus();

    const lines = [
      '===== Antigravity Proxy Launcher 诊断报告 =====',
      `生成时间: ${new Date().toISOString()}`,
      '',
      '--- 平台 ---',
      `OS: ${process.platform} ${process.arch}`,
      `Node: ${process.versions.node}`,
      `Electron: ${process.versions.electron ?? 'n/a'}`,
      '',
      '--- 代理配置 ---',
      `生效端点: ${endpoint.type}://${endpoint.host}:${endpoint.port}`,
      `NO_PROXY: ${cfg.value.launcher.no_proxy}`,
      `Chromium 代理开关: ${cfg.value.launcher.chromium_proxy}`,
      `Electron 禁用更新: ${cfg.value.launcher.electron_no_updater}`,
      `IDE 写入 http.proxy: ${cfg.value.launcher.ide_http_proxy_setting}`,
      `用户级环境变量模式: ${cfg.value.launcher.env_var_mode}`,
      '',
      '--- MITM 网关 ---',
      `MITM 总开关: ${cfg.value.mitm.enabled}`,
      `模型路由开关: ${cfg.value.mitm.model_routing_enabled}`,
      `网关运行中: ${gw.running}${gw.pid ? ` (pid ${gw.pid})` : ''}`,
      `监听端口: ${gw.port}`,
      `二进制: ${gw.binary}${gw.binaryExists ? '' : ' (不存在)'}`,
      `CA 证书: ${gw.caCert}`,
      `CA 信任状态: ${ca.installed ? '已安装' : '未安装'} — ${ca.detail}`,
      `网关日志: ${gw.log}`,
      '',
      '--- 模型路由配置 ---',
      `model_routing.json: ${routing.missing ? '(不存在，使用默认值)' : '已加载'}`,
      `provider 数: ${routing.value.providers.length}（启用 ${routing.value.providers.filter((p) => p.enabled).length}）`,
      `路由规则数: ${routing.value.routing_rules.length}（启用 ${routing.value.routing_rules.filter((r) => r.enabled).length}）`,
      '',
      '--- 目标应用 ---',
      ...detected.map(
        (t) =>
          `${t.descriptor.displayName}: ${t.exePath ?? '(未安装)'} [${t.version ?? '未知版本'}] 来源=${t.matchedSource ?? '-'}`,
      ),
      '',
      '--- IDE 设置 ---',
      `路径: ${ide.path}`,
      `http.proxy: ${ide.httpProxy ?? '(未设置)'}`,
      `http.proxySupport: ${ide.proxySupport ?? '(未设置)'}`,
      '',
      '--- 日志健康度 ---',
      ...summarizeLogs().map(
        (h) => `${h.source}: 失败标记=${h.failureHits} 成功标记=${h.successHits} 命中=${h.matchedMarkers.join(',') || '-'}`,
      ),
      '',
      '--- 配置文件 ---',
      `proxy_config.json: ${cfg.missing ? '(不存在，使用默认值)' : '已加载'}`,
      `settings.json: ${settings.missing ? '(不存在，使用默认值)' : '已加载'}`,
    ];

    return { text: lines.join('\n') };
  });

  ipcMain.handle('shell:openPath', (_e, payload: { path?: unknown }) => {
    const p = requireString(payload?.path, 'path');
    shell.openPath(p);
    return { ok: true };
  });

  ipcMain.handle('shell:showWindow', () => {
    showMainWindow();
    return { ok: true };
  });
}

/** 托盘图标反映 Antigravity 的运行态。 */
async function syncTrayState(): Promise<void> {
  const status = await isRunning('antigravity');
  setTargetRunning(status.running);
  refreshTray();
}

export { running, optionalString };
