import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import {
  antigravityConfigPath,
  applyAntigravityAuthMode,
  applyAntigravityProxy,
  readAntigravityAuthMode,
  readAntigravityProxy,
} from '../src/launch/agConfig.ts';

const dirs: string[] = [];

async function makeConfig(content: unknown): Promise<NodeJS.ProcessEnv> {
  const dir = await mkdtemp(join(tmpdir(), 'agcfg-'));
  dirs.push(dir);
  await mkdir(join(dir, 'config'), { recursive: true });
  const body = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  await writeFile(join(dir, 'config', 'config.json'), body, 'utf8');
  return { GEMINI_DIR: dir };
}

after(async () => {
  const { rm } = await import('node:fs/promises');
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

describe('antigravityConfigPath', () => {
  it('用 GEMINI_DIR 覆盖时拼出 config/config.json', () => {
    const p = antigravityConfigPath({ GEMINI_DIR: 'D:\\g' });
    assert.equal(p, join('D:\\g', 'config', 'config.json'));
  });

  it('没有 GEMINI_DIR 时回退到 ~/.gemini', () => {
    const p = antigravityConfigPath({});
    assert.ok(p.endsWith(join('.gemini', 'config', 'config.json')));
  });
});

describe('applyAntigravityProxy', () => {
  it('写入 gateway.proxy 并保留其它段', async () => {
    const env = await makeConfig({
      plugins: { swarm: { enabled: true } },
      userSettings: { remoteControlHostname: 'host' },
    });

    const changed = await applyAntigravityProxy('http://127.0.0.1:7890', env);
    assert.equal(changed, true);

    const parsed = JSON.parse(await readFile(antigravityConfigPath(env), 'utf8'));
    assert.equal(parsed.gateway.proxy, 'http://127.0.0.1:7890');
    assert.deepEqual(parsed.plugins, { swarm: { enabled: true } });
    assert.deepEqual(parsed.userSettings, { remoteControlHostname: 'host' });
  });

  it('已有 gateway 段时只改 proxy，不动 url/wireProtocol', async () => {
    const env = await makeConfig({
      gateway: { url: 'http://127.0.0.1:3425', wireProtocol: 'openai' },
    });

    await applyAntigravityProxy('http://127.0.0.1:7890', env);
    const parsed = JSON.parse(await readFile(antigravityConfigPath(env), 'utf8'));
    assert.equal(parsed.gateway.proxy, 'http://127.0.0.1:7890');
    assert.equal(parsed.gateway.url, 'http://127.0.0.1:3425');
    assert.equal(parsed.gateway.wireProtocol, 'openai');
  });

  it('值没变时不动文件', async () => {
    const env = await makeConfig({ gateway: { proxy: 'http://127.0.0.1:7890' } });
    const changed = await applyAntigravityProxy('http://127.0.0.1:7890', env);
    assert.equal(changed, false);
  });

  it('传 null 时删除 proxy 字段', async () => {
    const env = await makeConfig({ gateway: { proxy: 'http://127.0.0.1:7890', url: 'u' } });
    const changed = await applyAntigravityProxy(null, env);
    assert.equal(changed, true);
    const parsed = JSON.parse(await readFile(antigravityConfigPath(env), 'utf8'));
    assert.equal('proxy' in parsed.gateway, false);
    assert.equal(parsed.gateway.url, 'u');
  });

  it('配置文件不存在时安全返回', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agcfg-empty-'));
    dirs.push(dir);
    const changed = await applyAntigravityProxy('http://127.0.0.1:7890', { GEMINI_DIR: dir });
    assert.equal(changed, false);
  });

  it('配置不是合法 JSON 时不动它', async () => {
    const env = await makeConfig('{ not json');
    const changed = await applyAntigravityProxy('http://127.0.0.1:7890', env);
    assert.equal(changed, false);
    const raw = await readFile(antigravityConfigPath(env), 'utf8');
    assert.equal(raw, '{ not json');
  });
});

describe('readAntigravityProxy', () => {
  it('读出当前值', async () => {
    const env = await makeConfig({ gateway: { proxy: 'http://127.0.0.1:7890' } });
    assert.equal(await readAntigravityProxy(env), 'http://127.0.0.1:7890');
  });

  it('没有 gateway 段时返回 null', async () => {
    const env = await makeConfig({ plugins: {} });
    assert.equal(await readAntigravityProxy(env), null);
  });
});

describe('applyAntigravityAuthMode', () => {
  it('切到 google 模式会关掉 gateway.enabled', async () => {
    const env = await makeConfig({ gateway: { enabled: true, url: 'http://127.0.0.1:3425' } });

    const changed = await applyAntigravityAuthMode('google', env);
    assert.equal(changed, true);

    const parsed = JSON.parse(await readFile(antigravityConfigPath(env), 'utf8'));
    assert.equal(parsed.gateway.enabled, false);
    // 其它字段不动
    assert.equal(parsed.gateway.url, 'http://127.0.0.1:3425');
  });

  it('切到 gateway 模式会打开 gateway.enabled', async () => {
    const env = await makeConfig({ gateway: { enabled: false } });

    const changed = await applyAntigravityAuthMode('gateway', env);
    assert.equal(changed, true);

    const parsed = JSON.parse(await readFile(antigravityConfigPath(env), 'utf8'));
    assert.equal(parsed.gateway.enabled, true);
  });

  it('已经是目标模式时不动文件', async () => {
    const env = await makeConfig({ gateway: { enabled: false } });
    const changed = await applyAntigravityAuthMode('google', env);
    assert.equal(changed, false);
  });

  it('与 proxy 写入互不影响', async () => {
    const env = await makeConfig({ gateway: { enabled: true } });

    await applyAntigravityProxy('http://127.0.0.1:7890', env);
    await applyAntigravityAuthMode('google', env);

    const parsed = JSON.parse(await readFile(antigravityConfigPath(env), 'utf8'));
    assert.equal(parsed.gateway.proxy, 'http://127.0.0.1:7890');
    assert.equal(parsed.gateway.enabled, false);
  });

  it('文件不存在时安全返回', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agcfg-mode-'));
    dirs.push(dir);
    const changed = await applyAntigravityAuthMode('google', { GEMINI_DIR: dir });
    assert.equal(changed, false);
  });
});

describe('readAntigravityAuthMode', () => {
  it('enabled 为 true 时是 gateway 模式', async () => {
    const env = await makeConfig({ gateway: { enabled: true } });
    assert.equal(await readAntigravityAuthMode(env), 'gateway');
  });

  it('enabled 为 false 或缺失时是 google 模式', async () => {
    const env = await makeConfig({ gateway: { enabled: false } });
    assert.equal(await readAntigravityAuthMode(env), 'google');

    const env2 = await makeConfig({ plugins: {} });
    assert.equal(await readAntigravityAuthMode(env2), 'google');
  });
});
