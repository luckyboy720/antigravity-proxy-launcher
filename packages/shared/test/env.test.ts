import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildChildEnv, buildNoProxy, buildUserScopeEnv, PROXY_ENV_KEYS } from '../src/launch/env.ts';
import type { ProxyEndpoint } from '../src/proxy/endpoint.ts';

const httpEndpoint: ProxyEndpoint = { host: '127.0.0.1', port: 7890, type: 'mixed' };
const socksEndpoint: ProxyEndpoint = { host: '127.0.0.1', port: 7890, type: 'socks5' };
const plainHttpEndpoint: ProxyEndpoint = { host: '10.0.0.1', port: 8080, type: 'http' };

describe('buildNoProxy', () => {
  it('回环条目恒在首位', () => {
    const result = buildNoProxy('example.com, 10.0.0.0/8');
    const parts = result.split(',');
    assert.deepEqual(parts.slice(0, 3), ['localhost', '127.0.0.1', '::1']);
    assert.ok(result.includes('example.com'));
    assert.ok(result.includes('10.0.0.0/8'));
  });

  it('去重：用户列表里的回环不会重复出现', () => {
    const result = buildNoProxy('localhost,127.0.0.1,example.com');
    const parts = result.split(',');
    assert.equal(parts.filter((p) => p === 'localhost').length, 1);
    assert.equal(parts.filter((p) => p === '127.0.0.1').length, 1);
    assert.equal(parts.filter((p) => p === '::1').length, 1);
  });

  it('空输入也能保证回环存在', () => {
    assert.equal(buildNoProxy(null), 'localhost,127.0.0.1,::1');
    assert.equal(buildNoProxy(''), 'localhost,127.0.0.1,::1');
    assert.equal(buildNoProxy('   '), 'localhost,127.0.0.1,::1');
  });
});

describe('buildChildEnv', () => {
  it('剥离继承来的代理变量，避免用户级设置抢先', () => {
    const base: NodeJS.ProcessEnv = {
      HTTP_PROXY: 'http://stale:1',
      http_proxy: 'http://stale:1',
      ALL_PROXY: 'socks5://stale:1',
      all_proxy: 'socks5://stale:1',
      PATH: '/usr/bin',
    };
    const env = buildChildEnv({ base, endpoint: httpEndpoint });
    assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:7890');
    assert.equal(env.PATH, '/usr/bin');
  });

  it('大小写两份都写入（Go 只认大写，Node 生态习惯小写）', () => {
    const env = buildChildEnv({ base: {}, endpoint: httpEndpoint });
    assert.equal(env.HTTP_PROXY, env.http_proxy);
    assert.equal(env.HTTPS_PROXY, env.https_proxy);
    assert.equal(env.NO_PROXY, env.no_proxy);
  });

  it('混合端口同时写 HTTP 与 SOCKS5', () => {
    const env = buildChildEnv({ base: {}, endpoint: httpEndpoint });
    assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:7890');
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7890');
    assert.equal(env.ALL_PROXY, 'socks5://127.0.0.1:7890');
    assert.equal(env.all_proxy, 'socks5://127.0.0.1:7890');
  });

  it('纯 http 端点不写 ALL_PROXY（否则某些库优先用 ALL_PROXY 然后失败）', () => {
    const env = buildChildEnv({ base: {}, endpoint: plainHttpEndpoint });
    assert.equal(env.HTTP_PROXY, 'http://10.0.0.1:8080');
    assert.equal(env.ALL_PROXY, undefined);
    assert.equal(env.all_proxy, undefined);
  });

  it('纯 socks5 端点的 HTTP 变量仍用 http 形式（Go 的 net/http 只认 http/https URL）', () => {
    const env = buildChildEnv({ base: {}, endpoint: socksEndpoint });
    assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:7890');
    assert.equal(env.ALL_PROXY, 'socks5://127.0.0.1:7890');
  });

  it('endpoint 为 null 时完全不带代理变量', () => {
    const env = buildChildEnv({ base: { HTTP_PROXY: 'http://stale:1' }, endpoint: null });
    for (const key of PROXY_ENV_KEYS) {
      assert.equal(env[key], undefined, `${key} 应被剥离`);
    }
  });

  it('NO_PROXY 恒含回环', () => {
    const env = buildChildEnv({ base: {}, endpoint: httpEndpoint, noProxyExtra: 'example.com' });
    assert.ok(env.NO_PROXY?.startsWith('localhost,127.0.0.1,::1'));
    assert.ok(env.NO_PROXY?.includes('example.com'));
  });

  it('凭据只进环境变量 URL', () => {
    const withAuth: ProxyEndpoint = { host: '1.2.3.4', port: 8080, type: 'http', user: 'u', pass: 'p@ss' };
    const env = buildChildEnv({ base: {}, endpoint: withAuth });
    assert.equal(env.HTTP_PROXY, 'http://u:p%40ss@1.2.3.4:8080');
  });

  it('ELECTRON_NO_UPDATER 按需设置', () => {
    const on = buildChildEnv({ base: {}, endpoint: null, electronNoUpdater: true });
    assert.equal(on.ELECTRON_NO_UPDATER, '1');
    const off = buildChildEnv({ base: {}, endpoint: null, electronNoUpdater: false });
    assert.equal(off.ELECTRON_NO_UPDATER, undefined);
  });

  it('extraEnv 最后叠加，可覆盖前面设置的值', () => {
    const env = buildChildEnv({
      base: {},
      endpoint: httpEndpoint,
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' },
    });
    assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
  });

  it('不修改传入的 base 对象', () => {
    const base: NodeJS.ProcessEnv = { HTTP_PROXY: 'http://stale:1' };
    buildChildEnv({ base, endpoint: httpEndpoint });
    assert.equal(base.HTTP_PROXY, 'http://stale:1');
  });

  it('caEnv 注入 SSL_CERT_FILE', () => {
    const env = buildChildEnv({
      base: {},
      endpoint: httpEndpoint,
      caEnv: { SSL_CERT_FILE: '/tmp/combined.pem' },
    });
    assert.equal(env.SSL_CERT_FILE, '/tmp/combined.pem');
  });

  it('继承来的 SSL_CERT_FILE 被剥离后由 caEnv 覆盖（替换语义，不能留旧的）', () => {
    const env = buildChildEnv({
      base: { SSL_CERT_FILE: '/old/stale.pem' },
      endpoint: httpEndpoint,
      caEnv: { SSL_CERT_FILE: '/tmp/combined.pem' },
    });
    assert.equal(env.SSL_CERT_FILE, '/tmp/combined.pem');
  });

  it('没有 caEnv 时继承来的 SSL_CERT_FILE 保持原样', () => {
    const env = buildChildEnv({ base: { SSL_CERT_FILE: '/old/stale.pem' }, endpoint: httpEndpoint });
    assert.equal(env.SSL_CERT_FILE, '/old/stale.pem');
  });
});

describe('buildUserScopeEnv', () => {
  it('endpoint 为 null 时返回空对象', () => {
    assert.deepEqual(buildUserScopeEnv(null), {});
  });

  it('包含全部代理变量与回环 NO_PROXY', () => {
    const vars = buildUserScopeEnv(httpEndpoint, 'example.com');
    assert.equal(vars.HTTPS_PROXY, 'http://127.0.0.1:7890');
    assert.equal(vars.ALL_PROXY, 'socks5://127.0.0.1:7890');
    assert.ok(vars.NO_PROXY?.startsWith('localhost,127.0.0.1,::1'));
  });
});
