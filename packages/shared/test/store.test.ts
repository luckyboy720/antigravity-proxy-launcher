import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { loadProxyConfig, saveProxyConfig, loadAppSettings, saveAppSettings } from '../src/config/store.ts';
import { DEFAULT_PROXY_CONFIG } from '../src/config/schema.ts';

function tempEnv(): { env: NodeJS.ProcessEnv; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'agl-store-'));
  return { env: { ANTIGRAVITY_LAUNCHER_CONFIG_DIR: dir }, dir };
}

describe('配置存储', () => {
  it('文件不存在时返回默认值并标记 missing', () => {
    const { env } = tempEnv();
    const out = loadProxyConfig({ env });
    assert.equal(out.missing, true);
    assert.equal(out.recovered, false);
    assert.equal(out.value.proxy.port, DEFAULT_PROXY_CONFIG.proxy.port);
  });

  it('保存后能读回，且保留未知键', () => {
    const { env, dir } = tempEnv();
    const file = join(dir, 'proxy_config.json');

    // 模拟 macOS 版写下的、我们不认识的字段
    writeFileSync(file, JSON.stringify({ some_future_field: 'keep-me', proxy: { host: '9.9.9.9', port: 1080 } }), 'utf8');

    const loaded = loadProxyConfig({ env });
    assert.equal(loaded.value.proxy.host, '9.9.9.9');

    loaded.value.proxy.host = '1.1.1.1';
    saveProxyConfig(loaded.value, { env });

    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['some_future_field'], 'keep-me', '未知键必须保留');
    assert.equal((raw['proxy'] as { host: string }).host, '1.1.1.1');
  });

  it('配置损坏时备份并回退默认值', () => {
    const { env, dir } = tempEnv();
    const file = join(dir, 'proxy_config.json');
    writeFileSync(file, '{ this is not json', 'utf8');

    const out = loadProxyConfig({ env });
    assert.equal(out.recovered, true);
    assert.ok(out.backupPath);
    assert.ok(existsSync(out.backupPath as string), '损坏文件应被备份');
    assert.equal(out.value.proxy.port, DEFAULT_PROXY_CONFIG.proxy.port);
  });

  it('字段类型非法时同样备份回退', () => {
    const { env, dir } = tempEnv();
    writeFileSync(join(dir, 'proxy_config.json'), JSON.stringify({ proxy: { port: 'abc' } }), 'utf8');

    const out = loadProxyConfig({ env });
    assert.equal(out.recovered, true);
    assert.equal(out.value.proxy.port, DEFAULT_PROXY_CONFIG.proxy.port);
  });

  it('recoverCorrupted=false 时直接抛错', () => {
    const { env, dir } = tempEnv();
    writeFileSync(join(dir, 'proxy_config.json'), '{ broken', 'utf8');
    assert.throws(() => loadProxyConfig({ env, recoverCorrupted: false }));
  });

  it('自动创建缺失的目录', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'agl-nested-')), 'deep', 'path');
    const env = { ANTIGRAVITY_LAUNCHER_CONFIG_DIR: dir };
    const out = loadProxyConfig({ env });
    assert.equal(out.missing, true);
    saveProxyConfig(out.value, { env });
    assert.ok(existsSync(join(dir, 'proxy_config.json')));
  });

  it('settings.json 同样保留未知键', () => {
    const { env, dir } = tempEnv();
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ custom: 42 }), 'utf8');

    const loaded = loadAppSettings({ env });
    loaded.value.theme = 'dark';
    saveAppSettings(loaded.value, { env });

    const raw = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(raw['custom'], 42);
    assert.equal(raw['theme'], 'dark');
  });
});
