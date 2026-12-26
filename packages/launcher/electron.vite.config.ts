import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';

/**
 * electron-vite 构建配置。
 *
 * 三段式：main / preload / renderer。
 *
 * - main 与 preload 编译为 CommonJS（launcher 包的 package.json 里 type 设为 commonjs），
 *   这样 `__dirname` 可用，preload 在 sandbox 下也能正常加载。
 * - renderer 是普通网页，渲染进程用 contextIsolation + contextBridge 与主进程通信。
 *
 * `@agl/shared` 通过 alias 指向源码，编译时被打进产物，
 * 不作为运行时依赖 —— 因此它放在 devDependencies 里。
 */
const sharedEntry = resolve(__dirname, '../shared/src/index.ts');

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/index.ts') },
      },
    },
    resolve: {
      alias: {
        '@agl/shared': sharedEntry,
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
      },
    },
    resolve: {
      alias: {
        '@agl/shared': sharedEntry,
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      alias: {
        '@agl/shared': sharedEntry,
      },
    },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
  },
});
