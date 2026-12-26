/**
 * 渲染进程。
 *
 * 沙箱化运行：没有 Node API，只能用 `window.agl`（preload 暴露的具名通道）。
 * 所有业务逻辑在主进程与 shared 包里，这里只负责展示与交互。
 */

interface LauncherApi {
  config: {
    get(): Promise<{
      proxy: ProxyConfig;
      settings: AppSettings;
      recovered: boolean;
      backupPath: string | null;
    }>;
    set(payload: { proxy?: unknown; settings?: unknown }): Promise<{ ok: boolean }>;
    paths(): Promise<ConfigPaths>;
  };
  targets: {
    detect(): Promise<DetectedTarget[]>;
    pick(id: string): Promise<{ ok: boolean; detected?: DetectedTarget }>;
  };
  selftest: {
    run(): Promise<SelfTestResult>;
  };
  routing: {
    get(): Promise<{
      routing: ModelRoutingConfig;
      recovered: boolean;
      backupPath: string | null;
      missing: boolean;
    }>;
    set(routing: unknown): Promise<{ ok: boolean }>;
  };
  gateway: {
    status(): Promise<GatewayStatus>;
    start(): Promise<{ ok: boolean; message: string }>;
    stop(): Promise<{ ok: boolean; message: string }>;
  };
  ca: {
    status(): Promise<{ installed: boolean; detail: string }>;
    install(): Promise<{ ok: boolean; message: string; actions: string[] }>;
    uninstall(): Promise<{ ok: boolean; message: string; actions: string[] }>;
  };
  app: {
    launch(id: string, noProxy?: boolean): Promise<LaunchOutcome>;
    stop(id: string): Promise<{ ok: boolean }>;
    status(): Promise<Record<string, { running: boolean; pid: number | null; processes: number }>>;
  };
  logs: {
    list(): Promise<LogSource[]>;
    read(
      source: string,
      filter?: string | null,
      failuresOnly?: boolean,
    ): Promise<{ ok: boolean; summary?: LogSummary; message?: string }>;
    summary(): Promise<LogHealth[]>;
  };
  diagnostics: {
    collect(): Promise<{ text: string }>;
  };
  shell: {
    openPath(path: string): Promise<{ ok: boolean }>;
    showWindow(): Promise<{ ok: boolean }>;
  };
}

interface ProxyEndpointConfig {
  host: string;
  port: number;
  type: 'http' | 'socks5' | 'mixed';
}

interface ProxyConfig {
  log_level: string;
  dylib_log_enabled: boolean;
  proxy: ProxyEndpointConfig;
  fake_ip: { enabled: boolean; cidr: string };
  mitm: { model_routing_enabled: boolean; enabled: boolean; host: string; port: number };
  launcher: {
    no_proxy: string;
    chromium_proxy: boolean;
    electron_no_updater: boolean;
    ide_http_proxy_setting: boolean;
    env_var_mode: boolean;
    node_preload_for_cli: boolean;
    antigravity_auth_mode: 'google' | 'gateway';
    targets: Record<string, { path: string | null }>;
  };
  self_test: { probe_urls: string[]; blocked_regions: string[] };
}

interface AppSettings {
  hide_tray_icon: boolean;
  keep_gateway_alive: boolean;
  theme: string;
  poll_interval: number;
  log_level: string;
}

interface DetectedTarget {
  descriptor: { id: string; displayName: string; kind: string };
  exePath: string | null;
  installDir: string | null;
  version: string | null;
  running: boolean;
  matchedSource: string | null;
}

interface ProbeStep {
  name: string;
  ok: boolean;
  detail: string;
  latencyMs?: number;
}

interface SelfTestResult {
  ok: boolean;
  detectedType: string;
  exitIp?: string;
  country?: string;
  blocked?: boolean;
  steps: ProbeStep[];
  warning: string | null;
  endpoint: { host: string; port: number; type: string };
}

interface LaunchOutcome {
  ok: boolean;
  reason?: string;
  message?: string;
  pid?: number;
}

interface LogSource {
  id: string;
  displayName: string;
  path: string;
  exists: boolean;
  size: number;
  modifiedAt: string | null;
}

interface LogLine {
  source: string;
  lineNumber: number;
  text: string;
  severity: 'error' | 'warn' | 'info';
}

interface LogSummary {
  source: string;
  path: string;
  totalLines: number;
  failureHits: number;
  successHits: number;
  matchedMarkers: string[];
  lines: LogLine[];
}

interface LogHealth {
  source: string;
  path: string;
  exists: boolean;
  failureHits: number;
  successHits: number;
  matchedMarkers: string[];
  modifiedAt: string | null;
}

interface ConfigPaths {
  configRoot: string;
  proxyConfig: string;
  settings: string;
  launcherLog: string;
  ideSettings: string;
  antigravityData: string;
  cliLogDir: string;
  logsDir: string;
}

interface RoutingProvider {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
  api_endpoint: string;
  api_key: string;
  models: string[];
  options: Record<string, string>;
}

interface RoutingRule {
  id?: string;
  source_model_pattern: string;
  source_display_name?: string;
  source_type?: string;
  target_provider_id?: string;
  target_model?: string;
  enabled: boolean;
  priority?: number;
  options?: Record<string, string>;
}

interface LLMRouterRule {
  id?: string;
  keywords: string[];
  match_mode: string;
  target_provider_id: string;
  target_model: string;
  enabled: boolean;
}

interface LLMRouterConfig {
  enabled: boolean;
  default_model: string;
  default_provider_id: string;
  rules: LLMRouterRule[];
}

interface ModelRoutingConfig {
  version: string;
  providers: RoutingProvider[];
  routing_rules: RoutingRule[];
  llm_router?: LLMRouterConfig;
}

interface GatewayStatus {
  running: boolean;
  port: number;
  pid: number | null;
  binaryExists: boolean;
  binary: string;
  caCert: string;
  log: string;
  modelRouting: string;
}

const api = (window as unknown as { agl: LauncherApi }).agl;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少元素 #${id}`);
  return el as T;
};

// ---------------------------------------------------------------------------
// 标签页
// ---------------------------------------------------------------------------

for (const tab of document.querySelectorAll<HTMLButtonElement>('.tab')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('.tab')) t.classList.remove('is-active');
    for (const p of document.querySelectorAll('.panel')) p.classList.remove('is-active');
    tab.classList.add('is-active');
    const panel = document.getElementById(`panel-${tab.dataset.tab}`);
    panel?.classList.add('is-active');
  });
}

// ---------------------------------------------------------------------------
// 运行状态
// ---------------------------------------------------------------------------

const TARGET_LABELS: Record<string, string> = {
  antigravity: 'Antigravity 桌面版',
  antigravity_ide: 'Antigravity IDE',
  agy: 'Antigravity CLI (agy)',
};

function renderTargets(targets: DetectedTarget[]): void {
  const container = $('targets');
  container.innerHTML = '';

  for (const t of targets) {
    const card = document.createElement('div');
    card.className = 'target-card';

    const statusText = t.exePath ? (t.running ? '运行中' : '已安装') : '未找到';
    const statusClass = t.exePath ? (t.running ? 'is-running' : '') : 'is-missing';

    const head = document.createElement('div');
    head.className = 'target-head';
    const name = document.createElement('span');
    name.className = 'target-name';
    name.textContent = TARGET_LABELS[t.descriptor.id] ?? t.descriptor.displayName;
    const badge = document.createElement('span');
    badge.className = `badge ${statusClass}`;
    badge.textContent = statusText;
    head.append(name, badge);

    const kv = document.createElement('div');
    kv.className = 'kv-list';
    kv.append(
      kvRow('安装路径', t.exePath ?? '（未找到，可在下方手动指定）'),
      kvRow('版本', t.version ?? '未知'),
      kvRow('路径来源', sourceLabel(t.matchedSource)),
    );

    const actions = document.createElement('div');
    actions.className = 'target-actions';

    const launchBtn = button('启动', 'btn btn-primary', async () => {
      setBusy(launchBtn, true);
      const r = await api.app.launch(t.descriptor.id);
      setBusy(launchBtn, false);
      if (!r.ok) alert(r.message ?? '启动失败');
      await refreshStatus();
    });
    actions.append(launchBtn);

    const launchNoProxyBtn = button('不带代理启动（基线）', 'btn', async () => {
      setBusy(launchNoProxyBtn, true);
      const r = await api.app.launch(t.descriptor.id, true);
      setBusy(launchNoProxyBtn, false);
      if (!r.ok) alert(r.message ?? '启动失败');
      await refreshStatus();
    });
    actions.append(launchNoProxyBtn);

    const stopBtn = button('停止', 'btn btn-danger', async () => {
      setBusy(stopBtn, true);
      await api.app.stop(t.descriptor.id);
      setBusy(stopBtn, false);
      await refreshStatus();
    });
    actions.append(stopBtn);

    const pickBtn = button('指定路径…', 'btn', async () => {
      const r = await api.targets.pick(t.descriptor.id);
      if (r.ok) await refreshStatus();
    });
    actions.append(pickBtn);

    card.append(head, kv, actions);
    container.append(card);
  }
}

function sourceLabel(source: string | null): string {
  switch (source) {
    case 'registry':
      return 'Windows 注册表';
    case 'user':
      return '用户手动指定';
    case 'env':
      return '环境变量';
    case 'default':
      return '默认安装路径';
    default:
      return '未确定';
  }
}

function kvRow(key: string, value: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'kv';
  const k = document.createElement('span');
  k.className = 'kv-k';
  k.textContent = key;
  const v = document.createElement('span');
  v.className = 'kv-v';
  v.textContent = value;
  row.append(k, v);
  return row;
}

function button(label: string, className: string, onClick: () => void | Promise<void>): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener('click', () => void onClick());
  return btn;
}

function setBusy(btn: HTMLButtonElement, busy: boolean): void {
  btn.disabled = busy;
}

function renderLogHealth(health: LogHealth[]): void {
  const container = $('log-health');
  container.innerHTML = '';
  for (const h of health) {
    const row = document.createElement('div');
    row.className = 'kv';
    const k = document.createElement('span');
    k.className = 'kv-k';
    k.textContent = h.source;
    const v = document.createElement('span');
    v.className = 'kv-v';
    v.textContent = h.exists
      ? `失败标记 ${h.failureHits} · 成功标记 ${h.successHits}${h.matchedMarkers.length ? `（${h.matchedMarkers.join(', ')}）` : ''}`
      : '（日志文件不存在）';
    row.append(k, v);
    container.append(row);
  }
}

async function refreshStatus(): Promise<void> {
  const [targets, health] = await Promise.all([api.targets.detect(), api.logs.summary()]);
  renderTargets(targets);
  renderLogHealth(health);

  const desktop = targets.find((t) => t.descriptor.id === 'antigravity');
  const statusEl = $('header-status');
  if (!desktop?.exePath) {
    statusEl.textContent = '未检测到 Antigravity';
    statusEl.className = 'header-status is-err';
  } else if (desktop.running) {
    statusEl.textContent = 'Antigravity 运行中';
    statusEl.className = 'header-status is-ok';
  } else {
    statusEl.textContent = 'Antigravity 已就绪';
    statusEl.className = 'header-status';
  }
}

$('btn-refresh-status').addEventListener('click', () => void refreshStatus());

// ---------------------------------------------------------------------------
// 网络自检
// ---------------------------------------------------------------------------

function renderSelfTest(result: SelfTestResult): void {
  const box = $('selftest-result');
  box.innerHTML = '';
  box.classList.add('is-shown');

  const summary = document.createElement('div');
  summary.className = 'kv';
  const k = document.createElement('span');
  k.className = 'kv-k';
  k.textContent = '结论';
  const v = document.createElement('span');
  v.className = 'kv-v';
  v.textContent = result.ok
    ? `连通正常 — 出口 ${result.exitIp ?? '未知'}${result.country ? ` (${result.country})` : ''}`
    : '连通失败';
  summary.append(k, v);
  box.append(summary);

  for (const step of result.steps) {
    const row = document.createElement('div');
    row.className = `step ${step.ok ? 'is-ok' : 'is-bad'}`;
    const mark = document.createElement('span');
    mark.className = 'step-mark';
    mark.textContent = step.ok ? '✔' : '✘';
    const name = document.createElement('span');
    name.textContent = `${step.name} — ${step.detail}`;
    row.append(mark, name);
    if (step.latencyMs !== undefined) {
      const lat = document.createElement('span');
      lat.className = 'step-latency';
      lat.textContent = `${step.latencyMs}ms`;
      row.append(lat);
    }
    box.append(row);
  }

  if (result.warning) {
    const warn = document.createElement('div');
    warn.className = 'step is-bad';
    warn.textContent = `⚠ ${result.warning}`;
    box.append(warn);
  }
}

async function runSelfTest(): Promise<void> {
  const box = $('selftest-result');
  box.classList.add('is-shown');
  box.textContent = '检测中…';
  const result = await api.selftest.run();
  renderSelfTest(result);
}

$('btn-selftest').addEventListener('click', () => void runSelfTest());
$('btn-selftest-2').addEventListener('click', () => void runSelfTest());

// ---------------------------------------------------------------------------
// 代理设置
// ---------------------------------------------------------------------------

function fillProxyForm(cfg: ProxyConfig): void {
  $<HTMLInputElement>('cfg-host').value = cfg.proxy.host;
  $<HTMLInputElement>('cfg-port').value = String(cfg.proxy.port);
  $<HTMLSelectElement>('cfg-type').value = cfg.proxy.type;
  $<HTMLInputElement>('cfg-no-proxy').value = cfg.launcher.no_proxy;
  $<HTMLInputElement>('cfg-chromium').checked = cfg.launcher.chromium_proxy;
  $<HTMLInputElement>('cfg-no-updater').checked = cfg.launcher.electron_no_updater;
  $<HTMLInputElement>('cfg-ide-settings').checked = cfg.launcher.ide_http_proxy_setting;
  $<HTMLInputElement>('cfg-env-mode').checked = cfg.launcher.env_var_mode;
  $<HTMLSelectElement>('cfg-auth-mode').value = cfg.launcher.antigravity_auth_mode;
  $<HTMLInputElement>('cfg-mitm-enabled').checked = cfg.mitm.enabled;
  $<HTMLInputElement>('cfg-mitm-routing').checked = cfg.mitm.model_routing_enabled;
  $<HTMLInputElement>('cfg-mitm-host').value = cfg.mitm.host;
  $<HTMLInputElement>('cfg-mitm-port').value = String(cfg.mitm.port);
}

async function loadConfig(): Promise<void> {
  const { proxy, recovered, backupPath } = await api.config.get();
  fillProxyForm(proxy);
  if (recovered) {
    const hint = $('footer-hint');
    hint.textContent = `配置文件损坏已备份到 ${backupPath ?? '未知路径'}，当前使用默认值。`;
  }
}

$('btn-save-proxy').addEventListener('click', async () => {
  const { proxy } = await api.config.get();
  const next: ProxyConfig = {
    ...proxy,
    proxy: {
      host: $<HTMLInputElement>('cfg-host').value.trim(),
      port: Number($<HTMLInputElement>('cfg-port').value),
      type: $<HTMLSelectElement>('cfg-type').value as ProxyConfig['proxy']['type'],
    },
    launcher: {
      ...proxy.launcher,
      no_proxy: $<HTMLInputElement>('cfg-no-proxy').value.trim(),
      chromium_proxy: $<HTMLInputElement>('cfg-chromium').checked,
      electron_no_updater: $<HTMLInputElement>('cfg-no-updater').checked,
      ide_http_proxy_setting: $<HTMLInputElement>('cfg-ide-settings').checked,
      env_var_mode: $<HTMLInputElement>('cfg-env-mode').checked,
      antigravity_auth_mode: $<HTMLSelectElement>('cfg-auth-mode').value as
        ProxyConfig['launcher']['antigravity_auth_mode'],
    },
  };
  await api.config.set({ proxy: next });
  const hint = $('footer-hint');
  hint.textContent = '配置已保存。';
});

// ---------------------------------------------------------------------------
// 模型路由（MITM）
// ---------------------------------------------------------------------------

/**
 * 路由配置的内存副本。
 *
 * 渲染进程直接编辑这个对象，保存时整份写回 model_routing.json。
 * 不做逐字段校验 —— 主进程侧的 parseModelRouting 会校验，失败会报错。
 */
let routingConfig: ModelRoutingConfig = { version: '1.0', providers: [], routing_rules: [] };

function routingHint(text: string): void {
  const box = $('routing-result');
  box.classList.add('is-shown');
  box.textContent = text;
}

async function refreshGatewayStatus(): Promise<void> {
  const box = $('gateway-status');
  box.innerHTML = '';
  try {
    const s = await api.gateway.status();
    box.append(
      kvRow('运行状态', s.running ? `运行中${s.pid ? `（pid ${s.pid}）` : ''}` : '未运行'),
      kvRow('监听端口', String(s.port)),
      kvRow('二进制', s.binaryExists ? s.binary : `${s.binary}（不存在，请先构建网关）`),
      kvRow('CA 证书', s.caCert),
      kvRow('网关日志', s.log),
    );
  } catch (err) {
    box.append(kvRow('状态', `读取失败：${(err as Error).message}`));
  }
}

async function refreshCaStatus(): Promise<void> {
  const box = $('ca-status');
  box.innerHTML = '';
  try {
    const s = await api.ca.status();
    box.append(kvRow('信任状态', s.installed ? '已安装' : '未安装'), kvRow('说明', s.detail));
  } catch (err) {
    box.append(kvRow('状态', `读取失败：${(err as Error).message}`));
  }
}

function renderProviders(): void {
  const container = $('provider-list');
  container.innerHTML = '';

  if (routingConfig.providers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = '还没有服务商。添加后填入 API Key 并启用，模型路由才有可用目标。';
    container.append(empty);
    return;
  }

  routingConfig.providers.forEach((p, index) => {
    const card = document.createElement('div');
    card.className = 'route-card';

    const head = document.createElement('div');
    head.className = 'target-head';

    const enabled = document.createElement('label');
    enabled.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = p.enabled;
    cb.addEventListener('change', () => {
      p.enabled = cb.checked;
    });
    const enabledText = document.createElement('span');
    enabledText.textContent = '启用';
    enabled.append(cb, enabledText);

    const del = button('删除', 'btn btn-danger', () => {
      routingConfig.providers.splice(index, 1);
      renderProviders();
    });

    head.append(enabled, del);
    card.append(head);

    const grid = document.createElement('div');
    grid.className = 'form-grid';

    grid.append(
      textField('ID', p.id, (v) => {
        p.id = v;
      }),
      textField('名称', p.name, (v) => {
        p.name = v;
      }),
      textField('API 端点', p.api_endpoint, (v) => {
        p.api_endpoint = v;
      }),
      passwordField('API Key', p.api_key, (v) => {
        p.api_key = v;
      }),
      textField('模型列表（逗号分隔）', p.models.join(', '), (v) => {
        p.models = v
          .split(',')
          .map((m) => m.trim())
          .filter(Boolean);
      }),
    );

    card.append(grid);
    container.append(card);
  });
}

function renderRules(): void {
  const container = $('rule-list');
  container.innerHTML = '';

  if (routingConfig.routing_rules.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = '还没有路由规则。规则把「源模型」映射到「目标服务商 + 目标模型」。';
    container.append(empty);
    return;
  }

  routingConfig.routing_rules.forEach((r, index) => {
    const card = document.createElement('div');
    card.className = 'route-card';

    const head = document.createElement('div');
    head.className = 'target-head';

    const enabled = document.createElement('label');
    enabled.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = r.enabled;
    cb.addEventListener('change', () => {
      r.enabled = cb.checked;
    });
    const enabledText = document.createElement('span');
    enabledText.textContent = '启用';
    enabled.append(cb, enabledText);

    const del = button('删除', 'btn btn-danger', () => {
      routingConfig.routing_rules.splice(index, 1);
      renderRules();
    });

    head.append(enabled, del);
    card.append(head);

    const grid = document.createElement('div');
    grid.className = 'form-grid';

    grid.append(
      textField('源模型（精确或子串匹配）', r.source_model_pattern, (v) => {
        r.source_model_pattern = v;
      }),
      selectField(
        '源类型',
        ['（不限）', 'google', 'anthropic', 'openai'],
        r.source_type ?? '',
        (v) => {
          r.source_type = v;
        },
      ),
      selectField(
        '目标服务商',
        ['', ...routingConfig.providers.map((p) => p.id)],
        r.target_provider_id ?? '',
        (v) => {
          r.target_provider_id = v;
        },
      ),
      textField('目标模型', r.target_model ?? '', (v) => {
        r.target_model = v;
      }),
    );

    card.append(grid);
    container.append(card);
  });
}

function textField(label: string, value: string, onChange: (v: string) => void): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  const input = document.createElement('input');
  input.type = 'text';
  input.spellcheck = false;
  input.value = value;
  input.addEventListener('input', () => onChange(input.value));
  wrap.append(span, input);
  return wrap;
}

function passwordField(label: string, value: string, onChange: (v: string) => void): HTMLElement {
  const wrap = textField(label, value, onChange);
  const input = wrap.querySelector('input');
  if (input) input.type = 'password';
  return wrap;
}

function selectField(
  label: string,
  options: string[],
  value: string,
  onChange: (v: string) => void,
): HTMLElement {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const span = document.createElement('span');
  span.textContent = label;
  const select = document.createElement('select');
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = opt;
    o.textContent = opt || '（无）';
    select.append(o);
  }
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  wrap.append(span, select);
  return wrap;
}

async function loadRouting(): Promise<void> {
  const res = await api.routing.get();
  routingConfig = res.routing;
  renderProviders();
  renderRules();
  renderLLMRouter();
  if (res.recovered) {
    routingHint(`路由配置损坏已备份到 ${res.backupPath ?? '未知路径'}，当前使用默认值。`);
  }
}

function renderLLMRouter(): void {
  const container = $('llm-rule-list');
  container.innerHTML = '';

  const router = routingConfig.llm_router;
  $<HTMLInputElement>('cfg-llm-router-enabled').checked = router?.enabled ?? false;
  $<HTMLInputElement>('cfg-llm-router-provider').value = router?.default_provider_id ?? '';
  $<HTMLInputElement>('cfg-llm-router-model').value = router?.default_model ?? '';

  if (!router || router.rules.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = '还没有关键词规则。命中关键词的请求会转到指定的服务商与模型。';
    container.append(empty);
    return;
  }

  router.rules.forEach((r, index) => {
    const card = document.createElement('div');
    card.className = 'route-card';

    const head = document.createElement('div');
    head.className = 'target-head';

    const enabled = document.createElement('label');
    enabled.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = r.enabled;
    cb.addEventListener('change', () => {
      r.enabled = cb.checked;
    });
    const enabledText = document.createElement('span');
    enabledText.textContent = '启用';
    enabled.append(cb, enabledText);

    const del = button('删除', 'btn btn-danger', () => {
      router.rules.splice(index, 1);
      renderLLMRouter();
    });

    head.append(enabled, del);
    card.append(head);

    const grid = document.createElement('div');
    grid.className = 'form-grid';

    grid.append(
      textField('关键词（逗号分隔）', r.keywords.join(', '), (v) => {
        r.keywords = v
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean);
      }),
      selectField(
        '匹配方式',
        ['any', 'all'],
        r.match_mode || 'any',
        (v) => {
          r.match_mode = v;
        },
      ),
      selectField(
        '目标服务商',
        ['', ...routingConfig.providers.map((p) => p.id)],
        r.target_provider_id,
        (v) => {
          r.target_provider_id = v;
        },
      ),
      textField('目标模型', r.target_model, (v) => {
        r.target_model = v;
      }),
    );

    card.append(grid);
    container.append(card);
  });
}

$('btn-llm-rule-add').addEventListener('click', () => {
  const router: LLMRouterConfig = routingConfig.llm_router ?? {
    enabled: false,
    default_model: '',
    default_provider_id: '',
    rules: [],
  };
  routingConfig.llm_router = router;
  router.rules.push({
    keywords: [],
    match_mode: 'any',
    target_provider_id: '',
    target_model: '',
    enabled: true,
  });
  renderLLMRouter();
});

$('btn-provider-add').addEventListener('click', () => {
  routingConfig.providers.push({
    id: `provider-${routingConfig.providers.length + 1}`,
    name: '新服务商',
    type: 'openai',
    enabled: false,
    api_endpoint: '',
    api_key: '',
    models: [],
    options: {},
  });
  renderProviders();
});

$('btn-rule-add').addEventListener('click', () => {
  routingConfig.routing_rules.push({
    source_model_pattern: '',
    target_provider_id: '',
    target_model: '',
    enabled: true,
  });
  renderRules();
});

$('btn-save-routing').addEventListener('click', async () => {
  const { proxy } = await api.config.get();
  await api.config.set({
    proxy: {
      ...proxy,
      mitm: {
        ...proxy.mitm,
        enabled: $<HTMLInputElement>('cfg-mitm-enabled').checked,
        model_routing_enabled: $<HTMLInputElement>('cfg-mitm-routing').checked,
        host: $<HTMLInputElement>('cfg-mitm-host').value.trim() || '127.0.0.1',
        port: Number($<HTMLInputElement>('cfg-mitm-port').value) || 18081,
      },
    },
  });

  // 关键词路由的开关与默认值是 UI 层的字段，要写回 llm_router 段。
  const router: LLMRouterConfig = routingConfig.llm_router ?? {
    enabled: false,
    default_model: '',
    default_provider_id: '',
    rules: [],
  };
  router.enabled = $<HTMLInputElement>('cfg-llm-router-enabled').checked;
  router.default_provider_id = $<HTMLInputElement>('cfg-llm-router-provider').value.trim();
  router.default_model = $<HTMLInputElement>('cfg-llm-router-model').value.trim();
  routingConfig.llm_router = router;

  await api.routing.set(routingConfig);
  routingHint('路由配置已保存。网关会自动热重载，无需重启 Antigravity。');
});

$('btn-gateway-start').addEventListener('click', async () => {
  const r = await api.gateway.start();
  routingHint(r.message);
  await refreshGatewayStatus();
});

$('btn-gateway-stop').addEventListener('click', async () => {
  const r = await api.gateway.stop();
  routingHint(r.message);
  await refreshGatewayStatus();
});

$('btn-gateway-refresh').addEventListener('click', () => void refreshGatewayStatus());

$('btn-ca-install').addEventListener('click', async () => {
  const r = await api.ca.install();
  routingHint(r.message);
  await refreshCaStatus();
});

$('btn-ca-uninstall').addEventListener('click', async () => {
  const r = await api.ca.uninstall();
  routingHint(r.message);
  await refreshCaStatus();
});

// ---------------------------------------------------------------------------
// 日志
// ---------------------------------------------------------------------------

async function loadLogSources(): Promise<LogSource[]> {
  const sources = await api.logs.list();
  const select = $<HTMLSelectElement>('log-source');
  select.innerHTML = '';
  for (const s of sources) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = `${s.displayName}${s.exists ? '' : '（不存在）'}`;
    select.append(opt);
  }
  return sources;
}

async function readLog(): Promise<void> {
  const source = $<HTMLSelectElement>('log-source').value;
  const filter = $<HTMLInputElement>('log-filter').value.trim();
  const failuresOnly = $<HTMLInputElement>('log-failures-only').checked;

  const out = $('log-output');
  out.textContent = '读取中…';
  const r = await api.logs.read(source, filter || null, failuresOnly);
  if (!r.ok || !r.summary) {
    out.textContent = r.message ?? '读取失败';
    return;
  }
  const s = r.summary;
  const header = [
    `来源: ${s.source}`,
    `路径: ${s.path}`,
    `总行数: ${s.totalLines} · 失败标记: ${s.failureHits} · 成功标记: ${s.successHits}`,
    `命中标记: ${s.matchedMarkers.join(', ') || '（无）'}`,
    '',
    '─'.repeat(60),
  ].join('\n');

  out.innerHTML = '';
  out.textContent = header;
  for (const line of s.lines) {
    const span = document.createElement('span');
    span.className = `line-${line.severity}`;
    span.textContent = `${line.lineNumber}: ${line.text}\n`;
    out.append(span);
  }
}

$('btn-read-log').addEventListener('click', () => void readLog());

$('btn-open-log-dir').addEventListener('click', async () => {
  const paths = await api.config.paths();
  await api.shell.openPath(paths.logsDir);
});

// ---------------------------------------------------------------------------
// 系统诊断
// ---------------------------------------------------------------------------

$('btn-collect').addEventListener('click', async () => {
  const out = $('diag-output');
  out.textContent = '收集中…';
  const { text } = await api.diagnostics.collect();
  out.textContent = text;
});

$('btn-copy-diag').addEventListener('click', async () => {
  const text = $('diag-output').textContent ?? '';
  if (!text) return;
  await navigator.clipboard.writeText(text);
  const hint = $('footer-hint');
  hint.textContent = '诊断报告已复制到剪贴板。';
});

$('btn-open-config-dir').addEventListener('click', async () => {
  const paths = await api.config.paths();
  await api.shell.openPath(paths.configRoot);
});

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

void (async () => {
  await loadConfig();
  await loadLogSources();
  await loadRouting();
  await refreshStatus();
  await refreshGatewayStatus();
  await refreshCaStatus();
  // 每 5 秒刷新一次运行状态
  window.setInterval(() => void refreshStatus(), 5000);
})();
