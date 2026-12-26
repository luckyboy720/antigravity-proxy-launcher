/**
 * 真实环境下的自检脚本（不属于单元测试）。
 *
 * 用法：node packages/shared/test/live-probe.ts [host] [port] [type]
 * 默认针对本机的 FlClash 127.0.0.1:7890。
 */
import { runSelfTest } from '../src/proxy/probe.ts';
import type { ProxyEndpoint } from '../src/proxy/endpoint.ts';

const host = process.argv[2] ?? '127.0.0.1';
const port = Number(process.argv[3] ?? '7890');
const type = (process.argv[4] ?? 'mixed') as ProxyEndpoint['type'];

const endpoint: ProxyEndpoint = { host, port, type };

console.log(`探测代理 ${host}:${port} (类型 ${type})\n`);

const result = await runSelfTest(endpoint, {
  probeUrls: ['https://cloudcode-pa.googleapis.com', 'https://oauth2.googleapis.com/token'],
  blockedRegions: ['CN'],
});

for (const step of result.steps) {
  const mark = step.ok ? '✔' : '✖';
  console.log(`${mark} ${step.name.padEnd(24)} ${step.detail}${step.latencyMs !== undefined ? `  (${step.latencyMs}ms)` : ''}`);
}

console.log(`\n探测到的协议: ${result.detectedType}`);
console.log(`出口 IP: ${result.exitIp ?? '未知'}`);
console.log(`出口地区: ${result.country ?? '未知'}`);
console.log(`整体结论: ${result.ok ? '通过' : '未通过'}`);
