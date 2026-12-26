#!/usr/bin/env bash
#
# 在 Linux 上构建 AppImage 与 deb 包。
#
# 这两个目标无法在 Windows 上完成：
#   - AppImage：electron-builder 需要创建符号链接
#   - deb：需要 ruby 的 fpm 工具
# tar.gz 可以在任意平台构建。
#
# 用法：
#   ./build/build-linux.sh
#
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> 检查依赖"
command -v node >/dev/null || { echo "需要 node"; exit 1; }
command -v npm  >/dev/null || { echo "需要 npm"; exit 1; }

# deb 目标需要 fpm
if ! command -v fpm >/dev/null; then
  echo "提示：未找到 fpm，将跳过 deb 目标。"
  echo "  安装方式: gem install fpm"
  TARGETS="AppImage tar.gz"
else
  TARGETS="AppImage deb tar.gz"
fi

echo "==> 安装依赖"
npm install

echo "==> 构建渲染进程与主进程"
npx electron-vite build

echo "==> 打包 Linux 产物: $TARGETS"
npx electron-builder --linux $TARGETS --x64 --publish never

echo
echo "完成，产物位于 ../../release/"
ls -la ../../release/ || true
