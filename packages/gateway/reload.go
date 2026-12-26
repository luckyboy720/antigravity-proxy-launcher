package main

import (
	"log"
	"os"
	"sync/atomic"
	"time"

	"github.com/agl-launcher/gateway/config"
	"github.com/agl-launcher/gateway/provider"
)

// 路由配置热重载。
//
// 上游 macOS 版靠 SIGHUP：Launcher 保存 model_routing.json 后发信号给网关。
// Windows 没有 SIGHUP —— Go 的 os/signal 在 Windows 上只有 os.Interrupt 可用
// （runtime 的 sigenable/sigignore 都是空实现，syscall.SIGHUP 永远不会被投递），
// 所以本项目在 Windows 上必须另找触发方式。
//
// 采用**文件监听**作为跨平台的主触发方式：网关轮询 model_routing.json 的
// 修改时间与大小，变了就重载。Unix 上仍额外保留 SIGHUP（与上游兼容，
// 手工 `kill -HUP` 仍可用）；Windows 上只有文件监听这条路。
//
// 轮询间隔 1 秒，对热重载这种低频操作完全够用，且不打断正在进行的 SSE 流
// （与上游 SIGHUP 行为一致）。

// routingFileWatchInterval 是轮询 model_routing.json 的间隔。
const routingFileWatchInterval = time.Second

// watchRoutingReload 监听路由配置变更并热重载。
// 这样 Launcher 保存路由规则时不必重启网关，正在进行的 SSE 流不会被切断。
func watchRoutingReload(pr *provider.Registry, ptr *atomic.Pointer[config.RoutingConfig]) {
	for range reloadRequests() {
		if err := applyRoutingConfig(pr, ptr); err != nil {
			log.Printf("[MITM] routing reload failed: %v (keeping previous routing)", err)
			continue
		}
		log.Println("[MITM] routing config hot-reloaded (no restart)")
	}
}

// reloadRequests 合并两条触发源：配置文件变化 + SIGHUP。
func reloadRequests() <-chan struct{} {
	out := make(chan struct{}, 1)

	fire := func() {
		select {
		case out <- struct{}{}:
		default:
		}
	}

	go func() {
		for range watchRoutingFile() {
			fire()
		}
	}()

	// SIGHUP 在 Windows 上永远不会触发（见 signals_windows.go），注册它只是无害的。
	// 保留是为了与上游 macOS 版的运维方式（kill -HUP）保持一致。
	sigCh := make(chan os.Signal, 1)
	notifyReloadSignal(sigCh)
	go func() {
		for range sigCh {
			fire()
		}
	}()

	return out
}

// watchRoutingFile 返回一个通道：model_routing.json 的修改时间或大小变化时收到通知。
func watchRoutingFile() <-chan struct{} {
	ch := make(chan struct{}, 1)
	path := config.ModelRoutingPath()

	go func() {
		var lastMod time.Time
		var lastSize int64
		var seen bool

		for {
			if info, err := os.Stat(path); err == nil {
				mod := info.ModTime()
				size := info.Size()
				if seen && (mod != lastMod || size != lastSize) {
					select {
					case ch <- struct{}{}:
					default:
					}
				}
				lastMod = mod
				lastSize = size
				seen = true
			}

			time.Sleep(routingFileWatchInterval)
		}
	}()

	return ch
}
