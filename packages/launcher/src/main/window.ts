import { BrowserWindow, nativeImage, shell } from 'electron';
import { join } from 'node:path';

let mainWindow: BrowserWindow | null = null;

/**
 * 应用图标。
 *
 * 开发态下 out/main/ 旁边没有图标资源，回退到源码目录的 build/icon.png；
 * 打包后 electron-builder 会把图标放进 resources 里。
 */
function appIcon(): Electron.NativeImage | undefined {
  for (const candidate of [
    join(__dirname, '../../build/icon.png'),
    join(__dirname, '../build/icon.png'),
    join(process.resourcesPath ?? '', 'icon.png'),
  ]) {
    try {
      const image = nativeImage.createFromPath(candidate);
      if (!image.isEmpty()) return image;
    } catch {
      /* 试下一个 */
    }
  }
  return undefined;
}

export function createMainWindow(): BrowserWindow {
  const icon = appIcon();
  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 880,
    minHeight: 600,
    show: false,
    title: 'Antigravity Proxy Launcher',
    autoHideMenuBar: true,
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // 渲染进程完全沙箱化，只通过 preload 暴露的具名通道访问主进程
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.on('ready-to-show', () => win.show());

  // 关闭窗口时隐藏到托盘，而不是退出 —— 这是托盘应用的标准行为
  win.on('close', (event) => {
    if (!appIsQuitting) {
      event.preventDefault();
      win.hide();
    }
  });

  // 外部链接用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  void win.loadFile(join(__dirname, '../renderer/index.html'));
  return win;
}

let appIsQuitting = false;

export function setQuitting(value: boolean): void {
  appIsQuitting = value;
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

export function setMainWindow(win: BrowserWindow | null): void {
  mainWindow = win;
}

export function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
