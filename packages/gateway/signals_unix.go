//go:build !windows

package main

import (
	"os"
	"os/signal"
	"syscall"
)

// notifyReloadSignal 注册 SIGHUP 热重载触发器。
//
// 只有 Unix 才有真正的 SIGHUP 语义：默认动作是终止进程，所以必须显式
// Notify 才有热重载；Windows 上 SIGHUP 永远不会被投递（见 signals_windows.go）。
func notifyReloadSignal(ch chan os.Signal) {
	signal.Notify(ch, syscall.SIGHUP)
}

// ignoreReloadSignal 让 SIGHUP 变成「什么也不做」。
//
// 透传模式下没有路由配置可重载，但 Launcher 保存路由规则时仍可能发 SIGHUP：
// Unix 默认行为是终止进程，那会把正在透传的网关直接杀掉。
func ignoreReloadSignal() {
	signal.Ignore(syscall.SIGHUP)
}
