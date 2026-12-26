//go:build windows

package main

import "os"

// Windows 没有 SIGHUP。
//
// Go 的 os/signal 在 Windows 上只有 os.Interrupt 可用：runtime 的
// sigenable / sigignore / signame 全是空实现（runtime/signal_windows.go），
// 所以 signal.Notify(ch, syscall.SIGHUP) 永远不会收到任何东西，
// signal.Ignore(syscall.SIGHUP) 也不会真的忽略什么 —— 因为根本没有这个信号。
//
// 结论：Windows 上热重载只能靠配置文件监听（见 reload.go 的 watchRoutingFile），
// 这里保留空实现是为了让 main.go / reload.go 在两个平台上写法一致。
func notifyReloadSignal(ch chan os.Signal) {
}

func ignoreReloadSignal() {
}
