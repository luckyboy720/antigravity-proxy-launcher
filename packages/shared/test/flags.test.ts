import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildChromiumFlags, CHROMIUM_BYPASS_LIST, ideSettingsPatch, parseExtraArgs } from '../src/launch/flags.ts';
import type { ProxyEndpoint } from '../src/proxy/endpoint.ts';

const endpoint: ProxyEndpoint = { host: '127.0.0.1', port: 7890, type: 'mixed' };

describe('buildChromiumFlags', () => {
  it('注入 --proxy-server 与 --proxy-bypass-list', () => {
    const args = buildChromiumFlags({ endpoint, chromiumProxy: true });
    assert.deepEqual(args, [
      '--proxy-server=http://127.0.0.1:7890',
      `--proxy-bypass-list=${CHROMIUM_BYPASS_LIST}`,
    ]);
  });

  it('--proxy-server 不带凭据（Chromium 无法通过它做认证）', () => {
    const withAuth: ProxyEndpoint = { host: '1.2.3.4', port: 8080, type: 'http', user: 'u', pass: 'p' };
    const args = buildChromiumFlags({ endpoint: withAuth, chromiumProxy: true });
    const proxyArg = args.find((a) => a.startsWith('--proxy-server='));
    assert.equal(proxyArg, '--proxy-server=http://1.2.3.4:8080');
    assert.ok(!proxyArg?.includes('u:p'));
  });

  it('绕过列表含回环', () => {
    assert.equal(CHROMIUM_BYPASS_LIST, 'localhost;127.0.0.1;[::1]');
  });

  it('chromiumProxy 为 false 时不注入任何代理开关', () => {
    const args = buildChromiumFlags({ endpoint, chromiumProxy: false });
    assert.deepEqual(args, []);
  });

  it('endpoint 为 null 时不注入代理开关', () => {
    const args = buildChromiumFlags({ endpoint: null, chromiumProxy: true });
    assert.deepEqual(args, []);
  });

  it('用户自定义参数放在最后，可以覆盖默认开关', () => {
    const args = buildChromiumFlags({
      endpoint,
      chromiumProxy: true,
      extraArgs: ['--proxy-server=http://other:1080'],
    });
    assert.equal(args[args.length - 1], '--proxy-server=http://other:1080');
  });
});

describe('parseExtraArgs', () => {
  it('空格分隔', () => {
    assert.deepEqual(parseExtraArgs('--a --b'), ['--a', '--b']);
  });

  it('引号包裹的值保持完整', () => {
    assert.deepEqual(parseExtraArgs('--flag "hello world"'), ['--flag', 'hello world']);
  });

  it('空输入返回空数组', () => {
    assert.deepEqual(parseExtraArgs(''), []);
    assert.deepEqual(parseExtraArgs(null), []);
    assert.deepEqual(parseExtraArgs(undefined), []);
  });
});

describe('ideSettingsPatch', () => {
  it('生成 http.proxy 与 http.proxySupport=override', () => {
    const patch = ideSettingsPatch(endpoint);
    assert.equal(patch['http.proxy'], 'http://127.0.0.1:7890');
    assert.equal(patch['http.proxySupport'], 'override');
  });

  it('endpoint 为 null 时清空 http.proxy', () => {
    assert.equal(ideSettingsPatch(null)['http.proxy'], '');
  });
});
