import { contextBridge, ipcRenderer } from 'electron';

/**
 * Preload —— 渲染进程唯一的主进程通道。
 *
 * 渲染进程 `contextIsolation: true` + `nodeIntegration: false` + `sandbox: true`，
 * 拿不到 Node API，只能通过这里暴露的具名函数与主进程通信。
 *
 * 不暴露通用的 `invoke(channel, ...)` —— 那样等于把任意 IPC 通道开放给页面。
 * 这里逐个列出允许的通道。
 */

const api = {
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    set: (payload: { proxy?: unknown; settings?: unknown }) => ipcRenderer.invoke('config:set', payload),
    paths: () => ipcRenderer.invoke('config:paths'),
  },
  targets: {
    detect: () => ipcRenderer.invoke('targets:detect'),
    pick: (id: string) => ipcRenderer.invoke('targets:pick', { id }),
  },
  selftest: {
    run: () => ipcRenderer.invoke('selftest:run'),
  },
  routing: {
    get: () => ipcRenderer.invoke('routing:get'),
    set: (routing: unknown) => ipcRenderer.invoke('routing:set', { routing }),
  },
  gateway: {
    status: () => ipcRenderer.invoke('gateway:status'),
    start: () => ipcRenderer.invoke('gateway:start'),
    stop: () => ipcRenderer.invoke('gateway:stop'),
  },
  ca: {
    status: () => ipcRenderer.invoke('ca:status'),
    install: () => ipcRenderer.invoke('ca:install'),
    uninstall: () => ipcRenderer.invoke('ca:uninstall'),
  },
  app: {
    launch: (id: string, noProxy?: boolean) => ipcRenderer.invoke('app:launch', { id, noProxy }),
    stop: (id: string) => ipcRenderer.invoke('app:stop', { id }),
    status: () => ipcRenderer.invoke('app:status'),
  },
  logs: {
    list: () => ipcRenderer.invoke('logs:list'),
    read: (source: string, filter?: string | null, failuresOnly?: boolean) =>
      ipcRenderer.invoke('logs:read', { source, filter, failuresOnly }),
    summary: () => ipcRenderer.invoke('logs:summary'),
  },
  diagnostics: {
    collect: () => ipcRenderer.invoke('diagnostics:collect'),
  },
  shell: {
    openPath: (path: string) => ipcRenderer.invoke('shell:openPath', { path }),
    showWindow: () => ipcRenderer.invoke('shell:showWindow'),
  },
} as const;

export type LauncherApi = typeof api;

contextBridge.exposeInMainWorld('agl', api);
