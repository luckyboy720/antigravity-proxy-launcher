import { app } from 'electron';

import { registerIpc } from './ipc.ts';
import { createTray, destroyTray } from './tray.ts';
import { createMainWindow, setMainWindow, setQuitting, showMainWindow } from './window.ts';

/**
 * 应用入口。
 *
 * 托盘常驻：主窗口关闭只是隐藏，退出要走托盘菜单的「退出」。
 * 这是 macOS 版上游启动器的行为，Windows/Linux 上同样适用。
 */

// 单实例锁：重复启动时把已有实例的窗口唤到前台，而不是开出第二个窗口。
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  void app.whenReady().then(() => {
    registerIpc();

    const win = createMainWindow();
    setMainWindow(win);

    createTray();

    app.on('activate', () => {
      showMainWindow();
    });
  });

  // 关闭所有窗口时不退出 —— 应用继续在托盘驻留。
  app.on('window-all-closed', () => {
    // 故意留空：托盘应用常驻
  });

  app.on('before-quit', () => {
    setQuitting(true);
    destroyTray();
  });
}
