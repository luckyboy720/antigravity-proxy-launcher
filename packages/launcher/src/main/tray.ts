import { Menu, Tray, app, nativeImage } from 'electron';
import { join } from 'node:path';

import { performLaunch, performSelfTest, performStop } from './actions.ts';
import { showMainWindow } from './window.ts';

/**
 * 系统托盘。
 *
 * 托盘是这个启动器的主入口 —— 关闭主窗口只隐藏到托盘，
 * 用户从这里一键「带代理启动 Antigravity」。
 *
 * 图标用代码逐像素生成 BGRA 位图，不依赖打包时的图标资源，
 * 这样 electron-builder 还没产出图标文件也能正常显示。
 */

let tray: Tray | null = null;

const ICON_SIZE = 32;

/**
 * 生成托盘图标：运行态为绿色实心圆 + 白色内点，停止态为灰色空心圆。
 *
 * nativeImage.createFromBitmap 期望的是 BGRA 顺序的原始像素。
 */
function trayIcon(running: boolean): Electron.NativeImage {
  const size = ICON_SIZE;
  const buffer = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  const radius = size / 2 - 1.5;

  const fill: [number, number, number] = running ? [47, 158, 68] : [134, 142, 150];
  const ring: [number, number, number] = running ? [27, 110, 48] : [73, 80, 87];
  const core: [number, number, number] = [255, 255, 255];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - center;
      const dy = y - center;
      const dist = Math.sqrt(dx * dx + dy * dy);

      let color: [number, number, number] | null = null;
      let alpha = 0;

      if (dist <= radius) {
        color = fill;
        alpha = 255;
        // 外圈描边
        if (dist > radius - 2.5) color = ring;
        // 中心白点表示「运行中」
        if (running && dist <= radius * 0.42) color = core;
      }

      const offset = (y * size + x) * 4;
      if (color) {
        buffer[offset] = color[2]; // B
        buffer[offset + 1] = color[1]; // G
        buffer[offset + 2] = color[0]; // R
        buffer[offset + 3] = alpha;
      }
    }
  }

  return nativeImage.createFromBitmap(buffer, { width: size, height: size });
}

/** 当前是否检测到 Antigravity 在运行（托盘图标与菜单文案据此变化）。 */
let targetRunning = false;

export function setTargetRunning(value: boolean): void {
  targetRunning = value;
}

export function createTray(): Tray {
  if (tray) return tray;

  const t = new Tray(trayIcon(false));
  t.setToolTip('Antigravity Proxy Launcher');
  t.on('click', () => showMainWindow());
  t.on('double-click', () => showMainWindow());
  tray = t;
  refreshTray();
  return t;
}

export function refreshTray(): void {
  if (!tray) return;

  tray.setImage(trayIcon(targetRunning));
  tray.setToolTip(
    targetRunning ? 'Antigravity Proxy Launcher — Antigravity 正在运行' : 'Antigravity Proxy Launcher',
  );

  const menu = Menu.buildFromTemplate([
    {
      label: '启动 Antigravity',
      enabled: !targetRunning,
      click: () => {
        void performLaunch('antigravity').then((r) => {
          if (!r.ok) console.error('[tray] 启动失败:', r.message);
        });
      },
    },
    {
      label: '停止 Antigravity',
      enabled: targetRunning,
      click: () => {
        void performStop('antigravity');
      },
    },
    { type: 'separator' },
    {
      label: '网络自检',
      click: () => {
        void performSelfTest().then((r) => {
          const line = r.ok
            ? `自检通过：出口 ${r.exitIp ?? '未知'} (${r.country ?? '-'})`
            : `自检失败：${r.steps.find((s) => !s.ok)?.detail ?? '未知原因'}`;
          showMainWindow();
          tray?.displayBalloon?.({
            title: 'Antigravity 代理自检',
            content: line,
          });
        });
      },
    },
    {
      label: '显示窗口',
      click: () => showMainWindow(),
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

export function destroyTray(): void {
  tray?.destroy();
  tray = null;
}
