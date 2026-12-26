import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildCombinedCaBundle,
  countPemCertificates,
  findLinuxSystemCaBundle,
  resolveChildCaEnv,
  NSS_CA_NICKNAME,
} from '../src/gateway/ca.ts';
import { GatewayManager } from '../src/gateway/manager.ts';
import { gatewayEnv, gatewayPaths, type GatewayPaths } from '../src/gateway/process.ts';
import { DEFAULT_PROXY_CONFIG } from '../src/config/schema.ts';
import type { ProxyConfig } from '../src/config/schema.ts';

function tempEnv(): { env: NodeJS.ProcessEnv; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'agl-gateway-'));
  return { env: { ANTIGRAVITY_LAUNCHER_CONFIG_DIR: dir }, dir };
}

function configWith(partial: Partial<ProxyConfig['mitm']>): ProxyConfig {
  const cfg = structuredClone(DEFAULT_PROXY_CONFIG);
  cfg.mitm = { ...cfg.mitm, ...partial };
  return cfg;
}

describe('countPemCertificates', () => {
  it('统计 CERTIFICATE 块数量', () => {
    const pem = '-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----\n';
    assert.equal(countPemCertificates(pem), 1);
    assert.equal(countPemCertificates(pem + pem), 2);
    assert.equal(countPemCertificates('nothing'), 0);
  });
});

describe('buildCombinedCaBundle', () => {
  it('CA 文件不存在时返回 null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agl-ca-'));
    assert.equal(buildCombinedCaBundle(join(dir, 'nope.pem'), join(dir, 'out.pem')), null);
  });

  it('CA 文件里没有证书时返回 null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agl-ca-'));
    const ca = join(dir, 'ca.pem');
    writeFileSync(ca, 'not a pem', 'utf8');
    assert.equal(buildCombinedCaBundle(ca, join(dir, 'out.pem')), null);
  });

  it('合成包同时包含系统根证书与 MITM CA', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agl-ca-'));
    const ca = join(dir, 'ca.pem');
    const out = join(dir, 'combined.pem');
    writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nMITM\n-----END CERTIFICATE-----\n', 'utf8');

    const bundle = buildCombinedCaBundle(ca, out);
    assert.ok(bundle, '应能生成合并包');
    const content = readFileSync(bundle, 'utf8');
    assert.ok(content.includes('MITM'), '合并包必须含 MITM CA');
    assert.ok(countPemCertificates(content) > 1, '合并包必须含系统根证书');
  });
});

describe('resolveChildCaEnv', () => {
  it('Windows 上不注入任何环境变量（装进用户 Root 库即可）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agl-ca-'));
    assert.deepEqual(resolveChildCaEnv(join(dir, 'ca.pem'), join(dir, 'out.pem'), 'win32'), {});
  });

  it('Linux 上注入 SSL_CERT_FILE', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agl-ca-'));
    const ca = join(dir, 'ca.pem');
    writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nMITM\n-----END CERTIFICATE-----\n', 'utf8');

    const env = resolveChildCaEnv(ca, join(dir, 'combined.pem'), 'linux');
    assert.ok(env.SSL_CERT_FILE, 'Linux 必须注入 SSL_CERT_FILE');
  });

  it('CA 文件缺失时不注入（避免指向残包废掉所有 HTTPS）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agl-ca-'));
    assert.deepEqual(resolveChildCaEnv(join(dir, 'nope.pem'), join(dir, 'out.pem'), 'linux'), {});
  });
});

describe('findLinuxSystemCaBundle', () => {
  it('找不到时返回 null（Windows 上本就没有）', () => {
    if (process.platform === 'linux') return;
    assert.equal(findLinuxSystemCaBundle(), null);
  });
});

describe('NSS_CA_NICKNAME', () => {
  it('是非空字符串（Linux 上 NSS 数据库里的证书名）', () => {
    assert.equal(typeof NSS_CA_NICKNAME, 'string');
    assert.ok(NSS_CA_NICKNAME.length > 0);
  });
});

describe('gatewayEnv', () => {
  it('上游代理取自 config.proxy，而不是 MITM 网关自身', () => {
    const cfg = configWith({ enabled: true, host: '127.0.0.1', port: 18081 });
    cfg.proxy = { host: '127.0.0.1', port: 7890, type: 'mixed' };

    const paths = gatewayPaths('/tmp/agl-gateway-test');
    const env = gatewayEnv(cfg, paths, {});

    // 网关自己出网时不能再指向自己 —— 那是死循环。
    assert.equal(env.UPSTREAM_PROXY, 'socks5://127.0.0.1:7890');
    assert.ok(!String(env.UPSTREAM_PROXY).includes('18081'));
  });

  it('http 类型的上游用 http 协议头', () => {
    const cfg = configWith({ enabled: false });
    cfg.proxy = { host: '10.0.0.1', port: 8080, type: 'http' };

    const paths = gatewayPaths('/tmp/agl-gateway-test');
    const env = gatewayEnv(cfg, paths, {});
    assert.equal(env.UPSTREAM_PROXY, 'http://10.0.0.1:8080');
  });

  it('显式传入各配置文件的路径与端口', () => {
    const cfg = configWith({ enabled: true, port: 19090 });
    const paths = gatewayPaths('/tmp/agl-gateway-test');
    const env = gatewayEnv(cfg, paths, {});

    assert.equal(env.MITM_PROXY_PORT, '19090');
    assert.equal(env.MODEL_ROUTING_CONFIG, paths.modelRouting);
    assert.equal(env.PROXY_CONFIG, paths.proxyConfig);
    assert.equal(env.GOPROXY_CA_PATH, paths.caCert);
    assert.equal(env.MITM_LOG_PATH, paths.log);
  });
});

describe('gatewayPaths', () => {
  it('二进制按 os-arch 分子目录，与 build-gateway.mjs 的产物布局一致', () => {
    const paths = gatewayPaths(join('/base', 'dist'));
    const osDir = process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'darwin';
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    assert.equal(paths.binary, join('/base', 'dist', `${osDir}-${arch}`, process.platform === 'win32' ? 'mitm-gateway.exe' : 'mitm-gateway'));
  });

  it('配置目录下的文件名固定', () => {
    const paths: GatewayPaths = gatewayPaths(join('/base', 'dist'));
    assert.ok(paths.caCert.endsWith('goproxy_ca.pem'));
    assert.ok(paths.log.endsWith('mitm_proxy.log'));
    assert.ok(paths.modelRouting.endsWith('model_routing.json'));
    assert.ok(paths.proxyConfig.endsWith('proxy_config.json'));
    assert.ok(paths.caBundle.endsWith('combined_ca.pem'));
  });

  it('配置目录可被环境变量覆盖', () => {
    const { env, dir } = tempEnv();
    const previous = process.env.ANTIGRAVITY_LAUNCHER_CONFIG_DIR;
    process.env.ANTIGRAVITY_LAUNCHER_CONFIG_DIR = dir;
    try {
      const paths = gatewayPaths(join('/base', 'dist'));
      assert.ok(paths.caCert.startsWith(dir));
      assert.ok(paths.modelRouting.startsWith(dir));
    } finally {
      if (previous === undefined) delete process.env.ANTIGRAVITY_LAUNCHER_CONFIG_DIR;
      else process.env.ANTIGRAVITY_LAUNCHER_CONFIG_DIR = previous;
    }
    assert.ok(env.ANTIGRAVITY_LAUNCHER_CONFIG_DIR);
  });
});

describe('GatewayManager', () => {
  it('二进制不存在时 ensureRunning 明确报错而不是静默失败', async () => {
    const manager = new GatewayManager(join(tmpdir(), 'agl-no-such-dist'));
    const cfg = configWith({ enabled: true, port: 18097 });
    const r = await manager.ensureRunning(cfg);
    assert.equal(r.ok, false);
    assert.ok(!r.ok && r.message.includes('找不到网关二进制'));
  });

  it('端口没在监听时 status.running 为 false', async () => {
    const manager = new GatewayManager(join(tmpdir(), 'agl-no-such-dist'));
    const cfg = configWith({ enabled: true, port: 18096 });
    const s = await manager.status(cfg);
    assert.equal(s.running, false);
    assert.equal(s.pid, null);
    assert.equal(s.binaryExists, false);
  });

  it('stop 在没有自己启动的进程时不误杀', async () => {
    const manager = new GatewayManager(join(tmpdir(), 'agl-no-such-dist'));
    const cfg = configWith({ enabled: true, port: 18095 });
    const r = await manager.stop(cfg);
    assert.equal(r.stopped, false);
    assert.ok(r.message.includes('没有在运行'));
  });
});
