import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DEFAULT_PROXY_CONFIG, parseProxyConfig, parseAppSettings } from '../src/config/schema.ts';
import {
  bareHostPort,
  httpProxyUrl,
  resolveEffectiveProxy,
  socksProxyUrl,
  supportsHttp,
  supportsSocks5,
} from '../src/proxy/endpoint.ts';
import type { ProxyConfig } from '../src/config/schema.ts';

function configWith(overrides: Partial<ProxyConfig>): ProxyConfig {
  return { ...structuredClone(DEFAULT_PROXY_CONFIG), ...overrides };
}

describe('resolveEffectiveProxy', () => {
  it('mitm 未启用时用用户配置的上游代理', () => {
    const endpoint = resolveEffectiveProxy(configWith({}));
    assert.equal(endpoint.host, '127.0.0.1');
    assert.equal(endpoint.port, 7890);
    assert.equal(endpoint.type, 'mixed');
  });

  it('mitm 启用时切到本地网关 18081（Phase 2 的一键切换点）', () => {
    const cfg = configWith({
      mitm: { model_routing_enabled: true, enabled: true, host: '127.0.0.1', port: 18081 },
    });
    const endpoint = resolveEffectiveProxy(cfg);
    assert.equal(endpoint.port, 18081);
    assert.equal(endpoint.type, 'http');
  });

  it('mitm 启用时忽略用户配置的上游代理', () => {
    const cfg = configWith({
      proxy: { host: '10.9.9.9', port: 1234, type: 'socks5' },
      mitm: { model_routing_enabled: false, enabled: true, host: '127.0.0.1', port: 18081 },
    });
    const endpoint = resolveEffectiveProxy(cfg);
    assert.equal(endpoint.host, '127.0.0.1');
    assert.equal(endpoint.port, 18081);
  });
});

describe('proxy URL 构造', () => {
  it('bareHostPort 不含凭据', () => {
    const endpoint = { host: '1.2.3.4', port: 8080, type: 'http' as const, user: 'u', pass: 'p' };
    assert.equal(bareHostPort(endpoint), '1.2.3.4:8080');
  });

  it('httpProxyUrl 带编码后的凭据', () => {
    const endpoint = { host: '1.2.3.4', port: 8080, type: 'http' as const, user: 'u@x', pass: 'p:1' };
    assert.equal(httpProxyUrl(endpoint), 'http://u%40x:p%3A1@1.2.3.4:8080');
  });

  it('socksProxyUrl 使用 socks5 协议', () => {
    const endpoint = { host: '1.2.3.4', port: 7890, type: 'mixed' as const };
    assert.equal(socksProxyUrl(endpoint), 'socks5://1.2.3.4:7890');
  });
});

describe('协议支持判定', () => {
  it('mixed 两种都支持', () => {
    const endpoint = { host: 'h', port: 1, type: 'mixed' as const };
    assert.equal(supportsHttp(endpoint), true);
    assert.equal(supportsSocks5(endpoint), true);
  });

  it('http 不支持 socks5', () => {
    const endpoint = { host: 'h', port: 1, type: 'http' as const };
    assert.equal(supportsHttp(endpoint), true);
    assert.equal(supportsSocks5(endpoint), false);
  });

  it('socks5 不支持 http', () => {
    const endpoint = { host: 'h', port: 1, type: 'socks5' as const };
    assert.equal(supportsHttp(endpoint), false);
    assert.equal(supportsSocks5(endpoint), true);
  });
});

describe('parseProxyConfig', () => {
  it('缺失字段回落到默认值', () => {
    const cfg = parseProxyConfig({});
    assert.equal(cfg.log_level, 'warn');
    assert.equal(cfg.dylib_log_enabled, false);
    assert.equal(cfg.fake_ip.enabled, false);
    assert.equal(cfg.mitm.enabled, false);
    assert.equal(cfg.mitm.port, 18081);
    assert.equal(cfg.launcher.chromium_proxy, true);
  });

  it('保留上游的 key（dylib / fake_ip 不因平台无关而删除）', () => {
    const cfg = parseProxyConfig({
      log_level: 'debug',
      dylib_log_enabled: true,
      proxy: { host: '1.2.3.4', port: 1080, type: 'socks5' },
      fake_ip: { enabled: true, cidr: '198.18.0.0/15' },
    });
    assert.equal(cfg.log_level, 'debug');
    assert.equal(cfg.dylib_log_enabled, true);
    assert.equal(cfg.proxy.type, 'socks5');
    assert.equal(cfg.fake_ip.enabled, true);
  });

  it('接受 mitm 扩展段', () => {
    const cfg = parseProxyConfig({
      mitm: { model_routing_enabled: true, enabled: true, host: '127.0.0.1', port: 18081 },
    });
    assert.equal(cfg.mitm.enabled, true);
    assert.equal(cfg.mitm.model_routing_enabled, true);
  });

  it('类型错误时抛出 ValidationError', () => {
    assert.throws(() => parseProxyConfig({ proxy: { port: 'not-a-number' } }), /期望 integer/);
    assert.throws(() => parseProxyConfig({ proxy: { type: 'ftp' } }), /期望 one of/);
    assert.throws(() => parseProxyConfig({ log_level: 'verbose' }), /期望 one of/);
  });

  it('端口越界时报错', () => {
    assert.throws(() => parseProxyConfig({ proxy: { port: 70000 } }), /port in 1\.\.65535/);
  });

  it('目标的 path 覆盖允许为 null', () => {
    const cfg = parseProxyConfig({
      launcher: { targets: { antigravity: { path: null }, antigravity_ide: { path: 'D:\\x\\y.exe' } } },
    });
    assert.equal(cfg.launcher.targets.antigravity.path, null);
    assert.equal(cfg.launcher.targets.antigravity_ide.path, 'D:\\x\\y.exe');
  });
});

describe('parseAppSettings', () => {
  it('缺失字段回落默认值', () => {
    const s = parseAppSettings({});
    assert.equal(s.theme, 'system');
    assert.equal(s.poll_interval, 5);
    assert.equal(s.keep_gateway_alive, true);
  });

  it('拒绝非法 theme 与 poll_interval', () => {
    assert.throws(() => parseAppSettings({ theme: 'neon' }), /system\|light\|dark/);
    assert.throws(() => parseAppSettings({ poll_interval: -1 }), /positive number/);
  });
});
