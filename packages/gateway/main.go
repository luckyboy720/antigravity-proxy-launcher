package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/agl-launcher/gateway/config"
	"github.com/agl-launcher/gateway/handler"
	"github.com/agl-launcher/gateway/provider"
	"github.com/agl-launcher/gateway/translator"
	"github.com/elazarl/goproxy"
	"github.com/joho/godotenv"
)

// defaultMitmHosts lists domains that should be MITM-intercepted for model routing.
// These can be overridden via the mitm_hosts field in proxy_config.json.
var defaultMitmHosts = []string{
	"api.openai.com",
	"api.anthropic.com",
	"generativelanguage.googleapis.com",
	"cloudcode-pa.googleapis.com",
}

// mitmHosts is loaded from proxy_config.json at startup, falling back to defaults.
var mitmHosts []string

func loadMitmHosts() {
	mitmHosts = defaultMitmHosts
	hosts := config.LoadMitmHosts()
	if len(hosts) > 0 {
		mitmHosts = hosts
		log.Printf("[MITM] Loaded %d custom MITM hosts from config", len(hosts))
	}
}

// shouldMitm returns true if the host (host:port or bare host) should be MITM'd.
func shouldMitm(host string) bool {
	// Strip port if present
	h := host
	if colonIdx := strings.LastIndex(host, ":"); colonIdx != -1 {
		h = host[:colonIdx]
	}
	for _, mh := range mitmHosts {
		if h == mh || strings.HasSuffix(h, "."+mh) || strings.Contains(h, mh) {
			return true
		}
	}
	return false
}

// conditionalMitm returns a goproxy FuncHttpsHandler that only MITMs
// hosts in the mitmHosts list, tunneling everything else transparently.
func conditionalMitm() goproxy.FuncHttpsHandler {
	var (
		mu         sync.Mutex
		connectMap = make(map[string]uint64)
	)
	return func(host string, ctx *goproxy.ProxyCtx) (*goproxy.ConnectAction, string) {
		if shouldMitm(host) {
			mu.Lock()
			connectMap[host]++
			count := connectMap[host]
			mu.Unlock()

			if count == 1 || count%50 == 0 {
				log.Printf("[CONNECT] MITM intercept: %s (total: %d)", host, count)
			} else if os.Getenv("MITM_DEBUG") == "true" {
				log.Printf("[CONNECT] MITM intercept: %s (total: %d)", host, count)
			}
			return goproxy.MitmConnect, host
		}
		log.Printf("[CONNECT] Tunnel passthrough: %s", host)
		return goproxy.OkConnect, host
	}
}

func main() {
	// Ensure data dir exists (may be needed before logging writes)
	_ = os.MkdirAll(config.ConfigDir(), 0755)

	// Setup logging with rotation: max 10 MB, keep one backup
	logFile := openLogFile(config.LogPath())
	if logFile != nil {
		log.SetOutput(io.MultiWriter(logFile, os.Stderr))
	} else {
		log.SetOutput(os.Stderr)
		log.Println("[Warning] Log file unavailable, logging to stderr only")
	}
	log.Println("=== MITM Proxy Starting ===")

	// Load MITM hosts from config (with defaults)
	loadMitmHosts()

	_ = godotenv.Load()

	// Export goproxy CA certificate.
	//
	// 必须无条件导出：用户要安装这个 CA 才能让 Antigravity 信任网关签发的
	// 证书，而这个动作发生在「打开 MITM 开关、启动网关、装 CA」这条链路上，
	// 与网关当前跑在透传模式还是路由模式无关。
	goproxyCA := config.CAPath()
	if err := os.MkdirAll(filepath.Dir(goproxyCA), 0755); err != nil {
		log.Printf("[MITM] Cannot create CA directory: %v", err)
	}
	if err := os.WriteFile(goproxyCA, goproxy.CA_CERT, 0644); err != nil {
		log.Printf("[MITM] Cannot export CA certificate: %v", err)
	} else {
		log.Printf("[MITM] CA certificate exported to %s", goproxyCA)
	}

	// Load proxy_config.json to check model_routing_enabled
	if !config.IsModelRoutingEnabled() {
		log.Println("[MITM] model_routing_enabled is false, running in passthrough mode only")
		runPassthroughOnly()
		return
	}

	// Initialize registries
	providerRegistry := provider.NewRegistry()
	translatorRegistry := translator.NewRegistry()
	handlerRegistry := handler.NewRegistry()

	// Register provider factories
	provider.RegisterOpenAIProvider(providerRegistry)

	// Register translators
	translator.RegisterAnthropicToOpenAI(translatorRegistry)
	translator.RegisterGeminiToOpenAI(translatorRegistry)
	translator.RegisterOpenAIToOpenAI(translatorRegistry)

	// Load configuration
	modelRouting := config.LoadModelRouting()
	if len(modelRouting.Providers) == 0 {
		log.Println("[MITM] No routing config found, running in passthrough mode")
		runPassthroughOnly()
		return
	}

	// Create providers from config
	providerConfigs := modelRouting.ToProviderConfigs()
	providerRegistry.LoadProvidersFromConfig(providerConfigs)

	// Sync provider model lists (including models auto-fetched at startup via
	// options.auto_models) back into the routing config so direct model matching
	// and the /v1/models listing reflect runtime-fetched models.
	for i := range modelRouting.Providers {
		p := &modelRouting.Providers[i]
		if !p.Enabled {
			continue
		}
		if inst, err := providerRegistry.GetProvider(p.ID); err == nil {
			p.Models = inst.SupportedModels()
		}
	}

	// Create routing config for handlers.
	// 用 atomic.Pointer 持有：SIGHUP 热重载时整份替换，请求侧无需重启进程即可读到新规则。
	routingConfig := modelRouting.ToHandlerRoutingConfig()
	var routingPtr atomic.Pointer[config.RoutingConfig]
	routingPtr.Store(&routingConfig)

	// Register handlers
	handlerRegistry.Register(handler.NewAnthropicHandler(providerRegistry, translatorRegistry, &routingPtr))
	handlerRegistry.Register(handler.NewGeminiHandler(providerRegistry, translatorRegistry, &routingPtr))
	handlerRegistry.Register(handler.NewOpenAIHandler(providerRegistry, translatorRegistry, &routingPtr))

	// SIGHUP = 热重载模型路由配置（Launcher 保存路由规则时发这个信号）。
	go watchRoutingReload(providerRegistry, &routingPtr)

	// Create proxy server
	proxy := goproxy.NewProxyHttpServer()
	proxy.Verbose = false
	// goproxy defaults its own Logger to log.New(os.Stderr, ...), which bypasses
	// log.SetOutput above: every WARN (e.g. "Cannot write response from mitm'd
	// client: unexpected EOF", i.e. a stream the upstream truncated mid-flight)
	// used to reach only stderr and never ~/.config/antigravity/mitm_proxy.log.
	proxy.Logger = log.Default()

	configureOutbound(proxy)

	// Handle CONNECT requests — only MITM AI API domains, tunnel everything else
	proxy.OnRequest().HandleConnect(conditionalMitm())

	// Log response errors
	proxy.OnResponse().DoFunc(func(resp *http.Response, ctx *goproxy.ProxyCtx) *http.Response {
		if resp != nil && resp.StatusCode >= 400 {
			log.Printf("[RESP-ERR] %s %s → %d", ctx.Req.Method, ctx.Req.URL.String(), resp.StatusCode)
		}
		return resp
	})

	// Main request handler
	proxy.OnRequest().DoFunc(
		func(r *http.Request, ctx *goproxy.ProxyCtx) (*http.Request, *http.Response) {
			if r.URL == nil {
				return r, nil
			}
			if strings.Contains(r.URL.Path, "/models") {
				log.Printf("[goproxy] non-CONNECT request hit the proxy chain: %s %s (host=%q)", r.Method, r.URL.Path, r.URL.Host)
			}

			// Find matching handler
			h := handlerRegistry.FindHandler(r)
			if h != nil {
				return h.Handle(r, ctx)
			}

			// No handler matched, pass through
			return r, nil
		})

	// 必须注册在上面的业务 handler 之后：goproxy 命中 handler 就停止遍历，
	// 所以这里只会看到「真正交给 goproxy 转发」的请求，正好是需要归因的那批。
	installUpstreamObservation(proxy, upstreamResponseHeaderTimeout)

	// Read port from env or default
	port := os.Getenv("MITM_PROXY_PORT")
	if port == "" {
		port = "18081"
	}

	// 监听地址：默认只绑回环。
	//
	// 上游 macOS 版固定绑 0.0.0.0 —— 那台机器上跑着 launchd 托管的常驻网关，
	// 监听全网卡是为了让同一局域网里的其它设备（手机上的 Claude Code 等）
	// 也能把它当模型网关用。
	//
	// 但在本项目里网关是「启动器按需拉起的本地组件」，绑 0.0.0.0 等于
	// 在用户不知情的情况下把一个能解密任意 HTTPS 流量的 MITM 代理
	// 暴露到整个局域网 —— 这是明显的安全问题。
	// 故默认 127.0.0.1，需要跨机访问时用 MITM_BIND_ADDR 显式打开。
	bindAddr := os.Getenv("MITM_BIND_ADDR")
	if bindAddr == "" {
		bindAddr = "127.0.0.1"
	}

	// Wrap proxy for both CONNECT and direct POST
	// Wrap proxy for both CONNECT (forward proxy) and direct POST (reverse proxy).
	// The proxyWrapper enables external clients (e.g. Claude Code pointing
	// ANTHROPIC_BASE_URL / OpenAI base URL at this host:port) to use model routing.
	proxyWrapper := &proxyWrapper{
		goproxy:          proxy,
		handlerRegistry:  handlerRegistry,
		providerRegistry: providerRegistry,
	}

	// Create server with timeouts
	// WriteTimeout=0 for SSE streams (AI responses can exceed 5 minutes).
	// Per-request timeouts are handled by context.WithTimeout in handlers.
	server := &http.Server{
		Addr:         bindAddr + ":" + port,
		Handler:      proxyWrapper,
		ReadTimeout:  60 * time.Second,
		WriteTimeout: 0, // SSE streams have no fixed duration
		IdleTimeout:  120 * time.Second,
	}

	// Graceful shutdown goroutine
	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
		sig := <-sigCh
		log.Printf("[MITM] Received signal %v, shutting down gracefully...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		server.Shutdown(ctx)
	}()

	listener, err := net.Listen("tcp4", bindAddr+":"+port)
	if err != nil {
		log.Fatalf("[MITM] Failed to listen on %s:%s: %v", bindAddr, port, err)
	}
	log.Println("=================================================")
	log.Printf("Antigravity MITM Gateway is running on %s:%s (IPv4)", bindAddr, port)
	log.Println("Intercepting Anthropic, Google & OpenAI API requests...")
	log.Println("=================================================")

	if err := server.Serve(listener); err != http.ErrServerClosed {
		log.Fatalf("[MITM] Server error: %v", err)
	}
	log.Println("[MITM] Server shut down gracefully")
}

// configureOutbound wires the gateway's outbound transport from the resolved
// upstream proxy. Both the model-routing and passthrough modes use it, so a
// SOCKS5/HTTP mismatch behaves the same way (and is logged the same way).
func configureOutbound(proxy *goproxy.ProxyHttpServer) {
	upstream := config.LoadUpstreamProxy()
	transport, err := newUpstreamTransport(upstream.Type, upstream.Address())
	if err != nil {
		log.Printf("[Warning] Failed to create %s upstream transport for %s: %v, using direct connection",
			upstream.Type, upstream.Address(), err)
		return
	}

	// provider / handler 走 http.DefaultTransport：这些请求我们自己发起，
	// 可以直接套一层 RoundTripper 观测（goproxy 的 Tr 字段是具体类型，包不了）。
	http.DefaultTransport = newObservingTransport(transport, upstreamResponseHeaderTimeout)
	proxy.Tr = transport

	// goproxy tunnels non-MITM CONNECT traffic itself; http.Transport.Proxy is
	// not consulted there, so HTTP(S) upstreams also need a CONNECT dialer.
	if upstream.Type == "http" || upstream.Type == "https" {
		proxy.ConnectDial = newHTTPConnectDialer(upstream.Type, upstream.Address())
	}

	log.Printf("[MITM] Outbound connections routed through %s: %s (dial=%v tls=%v header=%v)",
		strings.ToUpper(upstream.Type), upstream.Address(),
		socks5DialTimeout, upstreamTLSHandshakeTimeout, upstreamResponseHeaderTimeout)
}

// runPassthroughOnly runs the proxy without model routing
// watchRoutingReload 监听 SIGHUP 并热重载模型路由配置。
// 这样 Launcher 保存路由规则时不必重启网关，正在进行的 SSE 流不会被切断。
// applyRoutingConfig 读取磁盘上的路由配置并原子替换 provider 集合与路由规则。
// 任一步失败都保留旧配置，避免把正在服务的网关打成半死状态。
func applyRoutingConfig(pr *provider.Registry, ptr *atomic.Pointer[config.RoutingConfig]) error {
	modelRouting := config.LoadModelRouting()
	if len(modelRouting.Providers) == 0 {
		return fmt.Errorf("routing config is empty")
	}

	pr.ReplaceProvidersFromConfig(modelRouting.ToProviderConfigs())

	for i := range modelRouting.Providers {
		p := &modelRouting.Providers[i]
		if !p.Enabled {
			continue
		}
		if inst, err := pr.GetProvider(p.ID); err == nil {
			p.Models = inst.SupportedModels()
		}
	}

	rc := modelRouting.ToHandlerRoutingConfig()
	ptr.Store(&rc)
	return nil
}

func runPassthroughOnly() {
	proxy := goproxy.NewProxyHttpServer()
	proxy.Verbose = false
	proxy.Logger = log.Default()

	configureOutbound(proxy)

	// Passthrough mode: tunnel all CONNECT requests without interception
	proxy.OnRequest().HandleConnect(goproxy.FuncHttpsHandler(func(host string, ctx *goproxy.ProxyCtx) (*goproxy.ConnectAction, string) {
		return goproxy.OkConnect, host
	}))

	port := os.Getenv("MITM_PROXY_PORT")
	if port == "" {
		port = "18081"
	}

	bindAddr := os.Getenv("MITM_BIND_ADDR")
	if bindAddr == "" {
		bindAddr = "127.0.0.1"
	}

	server := &http.Server{
		Addr:         bindAddr + ":" + port,
		Handler:      proxy,
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 0,
		IdleTimeout:  120 * time.Second,
	}

	// 透传模式下没有路由配置可重载，SIGHUP 必须显式忽略：
	// Unix 默认行为是终止进程，而 Launcher 保存路由规则时会发 SIGHUP，
	// 那会把正在透传的网关直接杀掉。
	ignoreReloadSignal()

	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
		<-sigCh
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		server.Shutdown(ctx)
	}()

	listener, err := net.Listen("tcp4", bindAddr+":"+port)
	if err != nil {
		log.Fatalf("[MITM] Failed to listen (passthrough) on %s:%s: %v", bindAddr, port, err)
	}
	log.Println("=================================================")
	log.Printf("Antigravity MITM Gateway (passthrough) is running on %s:%s (IPv4)", bindAddr, port)
	log.Println("=================================================")

	if err := server.Serve(listener); err != http.ErrServerClosed {
		log.Fatalf("[MITM] Server error: %v", err)
	}
}

// openLogFile opens a log file with rotation: if the file exceeds 10 MB,
// it is renamed to .1 (overwriting any previous backup) and a new file is created.
// proxyWrapper handles both forward proxy (CONNECT) and reverse proxy
// (direct POST from external clients, e.g. Claude Code with ANTHROPIC_BASE_URL
// or OpenAI base URL pointing here). This is what enables external access.
type proxyWrapper struct {
	goproxy          *goproxy.ProxyHttpServer
	handlerRegistry  *handler.Registry
	providerRegistry *provider.Registry
}

func (w *proxyWrapper) ServeHTTP(rw http.ResponseWriter, r *http.Request) {
	// Handle direct reverse-proxy API calls (non-CONNECT)
	if r.Method != "CONNECT" {
		// 1. Return OpenAI-compatible model list for GET /v1/models or GET /models
		if r.Method == "GET" && (r.URL.Path == "/v1/models" || r.URL.Path == "/models") {
			w.handleModelsList(rw, r)
			return
		}

		// 2. Set Host hint based on request path if not already set
		path := r.URL.Path
		if strings.Contains(path, "messages") {
			r.URL.Host = "api.anthropic.com"
			r.URL.Scheme = "https"
		} else if strings.Contains(path, "generateContent") || strings.Contains(path, "v1beta") {
			r.URL.Host = "generativelanguage.googleapis.com"
			r.URL.Scheme = "https"
		} else {
			// Default to OpenAI (e.g. /v1/chat/completions or /chat/completions)
			r.URL.Host = "api.openai.com"
			r.URL.Scheme = "https"
		}

		h := w.handlerRegistry.FindHandler(r)
		if h != nil {
			log.Printf("[ReverseProxy] Direct API call: %s %s -> %s", r.Method, r.URL.Path, h.Name())
			r.Header.Set(handler.ExternalAPIHeader, "1")
			ctx := &goproxy.ProxyCtx{Req: r}
			_, resp := h.Handle(r, ctx)
			if resp != nil {
				for k, v := range resp.Header {
					rw.Header()[k] = v
				}
				rw.WriteHeader(resp.StatusCode)
				if resp.Body != nil {
					streamCopyWithFlush(rw, resp.Body)
					resp.Body.Close()
				}
				return
			}
			rw.WriteHeader(http.StatusBadGateway)
			rw.Header().Set("Content-Type", "application/json")
			rw.Write([]byte(`{"error": {"message": "No route matched for model mapping"}}`))
			return
		}
		log.Printf("[ReverseProxy] No handler for: %s %s", r.Method, r.URL.Path)
		rw.WriteHeader(http.StatusNotFound)
		rw.Header().Set("Content-Type", "application/json")
		rw.Write([]byte(`{"error": {"message": "No handler found for path"}}`))
		return
	}

	// Default: use goproxy for forward proxy (CONNECT) requests
	w.goproxy.ServeHTTP(rw, r)
}

// streamCopyWithFlush 把上游响应体逐块转发给客户端，并在每块之后 Flush。
//
// 直接 io.Copy 会把 SSE 事件堆在 net/http 的 4KB 缓冲里，直到攒满或 handler
// 返回才发出去：客户端于是收不到增量输出，表现为"卡一会儿再整段吐出来"，
// 短回答甚至会在结束瞬间一次到达。流式接口必须显式 Flush。
func streamCopyWithFlush(rw http.ResponseWriter, body io.Reader) {
	flusher, canFlush := rw.(http.Flusher)
	buf := make([]byte, 32*1024)
	for {
		n, readErr := body.Read(buf)
		if n > 0 {
			if _, writeErr := rw.Write(buf[:n]); writeErr != nil {
				return
			}
			if canFlush {
				flusher.Flush()
			}
		}
		if readErr != nil {
			return
		}
	}
}

func (w *proxyWrapper) handleModelsList(rw http.ResponseWriter, r *http.Request) {
	modelRouting := config.LoadModelRouting()
	modelSet := make(map[string]bool)

	// Collect models from enabled providers (e.g. CodeBuddy). Prefer the live
	// provider instance so models auto-fetched at startup (options.auto_models)
	// are reflected here too.
	for _, p := range modelRouting.Providers {
		if p.Enabled {
			models := p.Models
			if inst, err := w.providerRegistry.GetProvider(p.ID); err == nil {
				models = inst.SupportedModels()
			}
			for _, m := range models {
				modelSet[m] = true
			}
		}
	}
	// Collect source models from enabled routing rules
	for _, rule := range modelRouting.Rules {
		if rule.Enabled && rule.SourceModelPattern != "" {
			modelSet[rule.SourceModelPattern] = true
		}
	}

	// Antigravity 的语言服务器用 `?format=antigravity` 拉目录，
	// 期望的是 Google 目录格式（models 是 map），不是 OpenAI 的 data 数组。
	// 用错格式客户端会直接报 "unable to parse remote catalog JSON format"。
	// Antigravity 的模型发现分两层，各要一种格式：
	//
	//   Tier 2 —— 读配置里 models.listSource 指向的 URL，要 Google 目录格式
	//              （顶层 models 是数组，元素带 name/displayName 等）。
	//              用 `?format=antigravity` 显式索取。
	//   Tier 3 —— 读网关 base URL 下的 /v1/models，要 OpenAI 格式
	//              （顶层 data 数组）。
	//
	// 实测（真实 Antigravity 2.38.0）：Tier 3 只要 /v1/models 返回 OpenAI 格式
	// 就能解析出模型条目；此时 Tier 2 失败不影响，客户端会自动 fallback。
	if r.URL.Query().Get("format") == "antigravity" {
		w.writeAntigravityCatalog(rw, modelSet)
		return
	}

	type ModelItem struct {
		ID      string `json:"id"`
		Object  string `json:"object"`
		Created int64  `json:"created"`
		OwnedBy string `json:"owned_by"`
	}
	type ModelsResponse struct {
		Object string      `json:"object"`
		Data   []ModelItem `json:"data"`
	}

	var items []ModelItem
	now := time.Now().Unix()
	for m := range modelSet {
		items = append(items, ModelItem{
			ID:      m,
			Object:  "model",
			Created: now,
			OwnedBy: "antigravity",
		})
	}

	rw.Header().Set("Content-Type", "application/json")
	rw.WriteHeader(http.StatusOK)
	json.NewEncoder(rw).Encode(ModelsResponse{
		Object: "list",
		Data:   items,
	})
}

// writeAntigravityCatalog 输出 Antigravity 语言服务器能解析的模型目录。
//
// 客户端（language_server）把 `models[<id>]` 与 `agentModelSorts[].groups[].modelIds`
// 一起用：模型列表渲染成选择器，分组决定分区标题。
// 少任何一边，客户端都会报 "unable to parse remote catalog JSON format"
// 或把模型判为 "not found in available models"。
//
// 关键：客户端用 protobuf JSON（protojson）解析这个响应。
// protojson 把 int64 / uint64 编码成**字符串**，写成数字会直接解析失败
// （客户端报 "unable to parse remote catalog JSON format"）。
// 所以 MaxTokens / MaxOutputTokens 必须是 string 类型。
func (w *proxyWrapper) writeAntigravityCatalog(rw http.ResponseWriter, modelSet map[string]bool) {
	models := make(map[string]antigravityModelDetails, len(modelSet))
	ids := make([]string, 0, len(modelSet))
	for id := range modelSet {
		models[id] = antigravityModelDetails{
			DisplayName:     id,
			MaxTokens:       strconv.FormatInt(antigravityDefaultMaxTokens, 10),
			MaxOutputTokens: strconv.FormatInt(antigravityDefaultMaxOutputTokens, 10),
		}
		ids = append(ids, id)
	}
	sort.Strings(ids)

	catalog := antigravityCatalog{
		Models: models,
		AgentModelSorts: []antigravityModelSort{{
			DisplayName: "Models",
			Groups: []antigravityModelSortGroup{{
				DisplayName: "Models",
				ModelIDs:    ids,
			}},
		}},
	}

	rw.Header().Set("Content-Type", "application/json")
	rw.WriteHeader(http.StatusOK)
	enc := json.NewEncoder(rw)
	if err := enc.Encode(catalog); err != nil {
		log.Printf("[ReverseProxy] failed to write antigravity catalog: %v", err)
	}
	log.Printf("[ReverseProxy] antigravity catalog written: %d models", len(models))
}

// Antigravity 目录里的默认窗口值。
//
// 客户端不做探测，完全依赖目录里的 maxTokens / maxOutputTokens 做上下文预算，
// 缺字段会让 agent 侧的计算退化成 0。所以这里给一组保守但可用的默认值。
const (
	antigravityDefaultMaxTokens       int64 = 1048576
	antigravityDefaultMaxOutputTokens int64 = 65536
)

// antigravityModelDetails 是目录里每个模型的详情。
//
// 字段名与上游 Google 目录一致（camelCase），数值字段用 string ——
// protojson 对 int64 就是这么编码的。
type antigravityModelDetails struct {
	DisplayName     string `json:"displayName"`
	MaxTokens       string `json:"maxTokens"`
	MaxOutputTokens string `json:"maxOutputTokens"`
}

// antigravityModelSortGroup 是 agentModelSorts 里的一组模型。
type antigravityModelSortGroup struct {
	DisplayName string   `json:"displayName"`
	ModelIDs    []string `json:"modelIds"`
}

// antigravityModelSort 是 agentModelSorts 里的一项。
type antigravityModelSort struct {
	DisplayName string                      `json:"displayName"`
	Groups      []antigravityModelSortGroup `json:"groups"`
}

// antigravityCatalog 是 Antigravity 语言服务器期望的模型目录结构。
type antigravityCatalog struct {
	Models          map[string]antigravityModelDetails `json:"models"`
	AgentModelSorts []antigravityModelSort             `json:"agentModelSorts"`
}

func openLogFile(path string) *os.File {
	const maxSize = 10 * 1024 * 1024

	if info, err := os.Stat(path); err == nil && info.Size() > maxSize {
		backup := path + ".1"
		os.Remove(backup)
		os.Rename(path, backup)
	}

	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		log.Printf("[Warning] Cannot open log file %s: %v", path, err)
		return nil
	}
	return f
}
