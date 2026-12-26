/**
 * 端到端 A/B 验证脚本。
 *
 * 目的：证明「通过启动器注入代理环境变量」确实让 Antigravity 的 Go 语言服务器
 * 走代理 —— 而不是仅凭静态分析下结论。
 *
 * 两条独立证据：
 *   1. 日志证据：基线出现直连公网 IP 的超时；实验不再出现。
 *   2. 网络证据（决定性）：直接观察 language_server.exe 的 TCP 连接 ——
 *      基线连向 Google 公网 IP；实验连向 127.0.0.1:7890（本地代理端口）。
 *
 * 流程：
 *   A. 基线：结束所有 Antigravity 进程，不带代理启动，采样日志与连接
 *   B. 实验：结束所有进程，带代理启动，采样日志与连接
 *
 * 用法：
 *   node packages/shared/test/ab-verify.ts [--wait 45] [--skip-baseline]
 */

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

import { detectTarget } from '../src/targets/detect.ts';
import { launchTarget } from '../src/launch/spawn.ts';
import { terminateTarget } from '../src/process/kill.ts';
import { listLogSources } from '../src/logs/sources.ts';
import { loadProxyConfig } from '../src/config/store.ts';
import { resolveEffectiveProxy } from '../src/proxy/endpoint.ts';

const execFileAsync = promisify(execFile);

const args = process.argv.slice(2);
const waitIndex = args.indexOf('--wait');
const waitSeconds = Number(waitIndex >= 0 ? args[waitIndex + 1] : 45);
const skipBaseline = args.includes('--skip-baseline');

const DIRECT_PUBLIC_IP = /dial tcp (?:[0-9]{1,3}\.){3}[0-9]{1,3}:443/;
const FAILURE_MARKERS = [
  'i/o timeout',
  'not logged into Antigravity',
  'error getting token source',
  'connection refused',
  'no such host',
];

interface Snapshot {
  label: string;
  directPublicIp: string[];
  failures: string[];
  success: string[];
  connections: string[];
  proxyConnections: number;
  publicConnections: number;
  lsPublicConnections: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function logPath(): string {
  const source = listLogSources().find((s) => s.id === 'language_server');
  if (!source) throw new Error('找不到 language_server 日志源');
  return source.path;
}

/**
 * 采样 Antigravity 相关进程当前的 TCP 连接。
 *
 * 这是最硬的证据：它直接回答「这个进程把包发到哪儿去了」。
 */
async function sampleConnections(): Promise<string[]> {
  const ps = `
$procs = @{}
Get-CimInstance Win32_Process |
  Where-Object { $_.Name -like '*ntigravity*' -or $_.Name -like '*language_server*' } |
  ForEach-Object { $procs[[int]$_.ProcessId] = $_.Name }
if ($procs.Count -eq 0) { return }
$ids = $procs.Keys
Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue |
  Where-Object { $ids -contains $_.OwningProcess } |
  ForEach-Object {
    $name = $procs[[int]$_.OwningProcess]
    "$name($($_.OwningProcess)) -> $($_.RemoteAddress):$($_.RemotePort)"
  }
`;
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    );
    return stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function isLoopback(addr: string): boolean {
  return /^(127\.|::1|0\.0\.0\.0)/.test(addr);
}

async function killAll(): Promise<void> {
  const detected = await detectTarget('antigravity');
  await terminateTarget({
    installDir: detected.installDir,
    nameHints: ['Antigravity'],
  });
  await sleep(4000);
}

async function run(label: string, withProxy: boolean): Promise<Snapshot> {
  console.log(`\n=== ${label} ===`);
  await killAll();

  const detected = await detectTarget('antigravity');
  if (!detected.exePath) throw new Error('未找到 Antigravity');

  const cfg = loadProxyConfig().value;
  const endpoint = withProxy ? resolveEffectiveProxy(cfg) : null;

  const result = await launchTarget({
    exePath: detected.exePath,
    endpoint,
    baseEnv: process.env,
    noProxyExtra: cfg.launcher.no_proxy,
    chromiumProxy: cfg.launcher.chromium_proxy,
    electronNoUpdater: cfg.launcher.electron_no_updater,
    wantsChromiumFlags: true,
  });

  console.log(`启动: ${result.spawnError ?? 'ok'} earlyExit=${JSON.stringify(result.earlyExit)}`);
  console.log('注入的环境变量:');
  for (const [k, v] of Object.entries(result.appliedEnv)) console.log(`  ${k}=${v}`);

  console.log(`等待 ${waitSeconds} 秒…`);
  await sleep(waitSeconds * 1000);

  // 日志：每次启动都会重建日志文件，所以直接读整份
  let lines: string[] = [];
  try {
    lines = readFileSync(logPath(), 'utf8').split(/\r?\n/);
  } catch {
    lines = [];
  }

  const connections = await sampleConnections();
  const proxyConnections = connections.filter((c) => /-> 127\.0\.0\.1:7890/.test(c)).length;
  const publicConnections = connections.filter((c) => {
    const m = c.match(/-> ([\d.]+):(\d+)$/);
    return m && !isLoopback(m[1] as string);
  }).length;
  const lsPublicConnections = connections.filter(
    (c) => /^language_server/.test(c) && /-> ([\d.]+):\d+$/.test(c) && !isLoopback(RegExp.$1),
  ).length;

  const snap: Snapshot = {
    label,
    directPublicIp: lines.filter((l) => DIRECT_PUBLIC_IP.test(l)),
    failures: lines.filter((l) =>
      FAILURE_MARKERS.some((m) => l.toLowerCase().includes(m.toLowerCase())),
    ),
    success: lines.filter(
      (l) => l.includes('Auth succeeded') || l.includes('Wrote hub discovery file'),
    ),
    connections,
    proxyConnections,
    publicConnections,
    lsPublicConnections,
  };

  console.log(`\n[日志] 共 ${lines.length} 行`);
  console.log(`  直连公网 IP 的超时行: ${snap.directPublicIp.length}`);
  console.log(`  失败标记行: ${snap.failures.length}`);
  console.log(`  成功标记行: ${snap.success.length}`);
  for (const line of snap.directPublicIp.slice(0, 5)) console.log(`    DIRECT ${line.slice(0, 240)}`);
  for (const line of snap.failures.slice(0, 5)) console.log(`    FAIL   ${line.slice(0, 240)}`);
  for (const line of snap.success.slice(0, 4)) console.log(`    PASS   ${line.slice(0, 240)}`);

  console.log(`\n[网络] 已建立的连接 ${connections.length} 条`);
  console.log(`  连向本地代理 127.0.0.1:7890: ${snap.proxyConnections} 条`);
  console.log(`  连向公网 IP: ${snap.publicConnections} 条`);
  console.log(`  其中 language_server 直连公网: ${snap.lsPublicConnections} 条  ← 决定性指标`);
  for (const c of connections.slice(0, 14)) console.log(`    ${c}`);

  return snap;
}

const baseline = skipBaseline ? null : await run('A. 基线（不带代理）', false);
const experiment = await run('B. 实验（带代理）', true);

console.log('\n================ 结论 ================');
if (baseline) {
  console.log(
    `基线：代理连接 ${baseline.proxyConnections} 条 / 公网连接 ${baseline.publicConnections} 条 / LS 直连公网 ${baseline.lsPublicConnections} 条`,
  );
}
console.log(
  `实验：代理连接 ${experiment.proxyConnections} 条 / 公网连接 ${experiment.publicConnections} 条 / LS 直连公网 ${experiment.lsPublicConnections} 条`,
);

// 基线证据有两类，任一即可：
//   1. 基线时 language_server 有「已建立」的公网连接（lsPublicConnections > 0）；
//   2. 基线日志出现直连公网 IP 的超时（directPublicIp > 0）—— 连接被墙没建成
//      ESTABLISHED，但 `dial tcp X:443: i/o timeout` 同样证明它确实在直连公网。
const baselineDirect = baseline !== null &&
  (baseline.lsPublicConnections > 0 || baseline.directPublicIp.length > 0);

const ok =
  experiment.proxyConnections > 0 &&
  experiment.lsPublicConnections === 0 &&
  (baseline === null || baselineDirect);

console.log(
  ok
    ? '\n✔ 通过：带代理启动后 language_server 的连接指向本地代理端口，不再直连公网 IP。'
    : '\n✘ 未通过：language_server 仍直连公网，或未观察到指向代理端口的连接。',
);

await killAll();
process.exit(ok ? 0 : 1);
