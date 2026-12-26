package config

import (
	"os"
	"path/filepath"
	"runtime"
)

// 跨平台路径解析。
//
// 上游 macOS 版把一切都写死在 ~/.config/antigravity/ 下（见 ProxyManager.swift
// 与 tools/mitm_proxy/main.go）。Windows 上这个目录名有两重问题：
//
//  1. os.UserHomeDir() 在 Windows 返回 %USERPROFILE%，拼出来的
//     %USERPROFILE%\.config\antigravity 与 macOS 版不是同一个位置，
//     两边配置无法互通；
//  2. 更要命的是 Antigravity 自己的数据目录在 Windows 上是
//     %APPDATA%\Antigravity，与本目录只差大小写 —— 若把配置写进
//     %APPDATA%\antigravity，Windows 路径不区分大小写，会直接落进
//     Antigravity 的数据目录里。
//
// 因此这里与 packages/shared/src/config/paths.ts 保持完全一致的解析规则：
//
//	Windows: %APPDATA%\antigravity-proxy-launcher
//	Linux:   $XDG_CONFIG_HOME/antigravity（回退 ~/.config/antigravity）
//
// 覆盖顺序：
//  1. ANTIGRAVITY_LAUNCHER_CONFIG_DIR（与 shared 包同名，测试与打包用）
//  2. 各文件自身的环境变量（PROXY_CONFIG / MODEL_ROUTING_CONFIG 等）
//  3. 上述平台默认目录

// ConfigDir 返回本项目配置根目录。
func ConfigDir() string {
	if dir := os.Getenv("ANTIGRAVITY_LAUNCHER_CONFIG_DIR"); dir != "" {
		return dir
	}
	if runtime.GOOS == "windows" {
		if appData := os.Getenv("APPDATA"); appData != "" {
			return filepath.Join(appData, "antigravity-proxy-launcher")
		}
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "AppData", "Roaming", "antigravity-proxy-launcher")
		}
		return filepath.Join(".", "antigravity-proxy-launcher")
	}
	if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
		return filepath.Join(xdg, "antigravity")
	}
	if home, err := os.UserHomeDir(); err == nil {
		return filepath.Join(home, ".config", "antigravity")
	}
	return filepath.Join(".", "antigravity")
}

// ProxyConfigPath 返回 proxy_config.json 的绝对路径。
func ProxyConfigPath() string {
	if p := os.Getenv("PROXY_CONFIG"); p != "" {
		return p
	}
	if p := os.Getenv("ANTIGRAVITY_CONFIG"); p != "" {
		return p
	}
	return filepath.Join(ConfigDir(), "proxy_config.json")
}

// ModelRoutingPath 返回 model_routing.json 的绝对路径。
func ModelRoutingPath() string {
	if p := os.Getenv("MODEL_ROUTING_CONFIG"); p != "" {
		return p
	}
	return filepath.Join(ConfigDir(), "model_routing.json")
}

// CAPath 返回 goproxy CA 证书（.pem）的绝对路径。
func CAPath() string {
	if p := os.Getenv("GOPROXY_CA_PATH"); p != "" {
		return p
	}
	return filepath.Join(ConfigDir(), "goproxy_ca.pem")
}

// LogPath 返回网关日志文件的绝对路径。
func LogPath() string {
	if p := os.Getenv("MITM_LOG_PATH"); p != "" {
		return p
	}
	return filepath.Join(ConfigDir(), "mitm_proxy.log")
}
