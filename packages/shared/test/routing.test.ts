import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  DEFAULT_MODEL_ROUTING,
  parseModelRouting,
  RoutingValidationError,
} from '../src/config/routing.ts';
import { loadModelRouting, saveModelRouting } from '../src/config/store.ts';

function tempEnv(): { env: NodeJS.ProcessEnv; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'agl-routing-'));
  return { env: { ANTIGRAVITY_LAUNCHER_CONFIG_DIR: dir }, dir };
}

describe('parseModelRouting', () => {
  it('非对象直接报错', () => {
    assert.throws(() => parseModelRouting(null), RoutingValidationError);
    assert.throws(() => parseModelRouting([]), RoutingValidationError);
    assert.throws(() => parseModelRouting('x'), RoutingValidationError);
  });

  it('缺失字段回落到默认值', () => {
    const out = parseModelRouting({});
    assert.equal(out.version, '1.0');
    assert.deepEqual(out.providers, []);
    assert.deepEqual(out.routing_rules, []);
    assert.equal(out.llm_router, undefined);
  });

  it('provider 的 id 为空时报错', () => {
    assert.throws(() => parseModelRouting({ providers: [{ name: 'x' }] }), RoutingValidationError);
  });

  it('规则的 source_model_pattern 为空时报错', () => {
    assert.throws(() => parseModelRouting({ routing_rules: [{ enabled: true }] }), RoutingValidationError);
  });

  it('provider 字段类型错误时回落默认值而不是报错', () => {
    const out = parseModelRouting({
      providers: [{ id: 'a', name: 123, enabled: 'yes', api_endpoint: 'x.com', models: ['m', 5] }],
    });
    assert.equal(out.providers[0]?.name, 'a', 'name 非字符串时回落到 id');
    assert.equal(out.providers[0]?.enabled, false, 'enabled 非布尔时回落到 false');
    assert.deepEqual(out.providers[0]?.models, ['m'], 'models 只保留字符串');
  });

  it('llm_router 完整解析', () => {
    const out = parseModelRouting({
      llm_router: {
        enabled: true,
        default_model: 'm1',
        default_provider_id: 'p1',
        rules: [
          { keywords: ['写代码'], match_mode: 'any', target_provider_id: 'p1', target_model: 'm2', enabled: true },
        ],
      },
    });
    assert.equal(out.llm_router?.enabled, true);
    assert.equal(out.llm_router?.rules[0]?.keywords[0], '写代码');
    assert.equal(out.llm_router?.rules[0]?.match_mode, 'any');
  });

  it('未知键被丢弃（顶层结构由 schema 决定）', () => {
    const out = parseModelRouting({ version: '1.0', something_new: 1 });
    assert.equal((out as unknown as Record<string, unknown>)['something_new'], undefined);
  });
});

describe('model_routing.json 存储', () => {
  it('文件不存在时返回默认值并标记 missing', () => {
    const { env } = tempEnv();
    const out = loadModelRouting({ env });
    assert.equal(out.missing, true);
    assert.equal(out.recovered, false);
    assert.deepEqual(out.value.providers, DEFAULT_MODEL_ROUTING.providers);
  });

  it('保存后能读回', () => {
    const { env } = tempEnv();
    const value = parseModelRouting({
      providers: [{ id: 'ds', name: 'DeepSeek', api_endpoint: 'api.deepseek.com', models: ['ds-chat'] }],
      routing_rules: [{ source_model_pattern: 'gemini-4-neon-low', target_provider_id: 'ds', target_model: 'ds-chat', enabled: true }],
    });
    saveModelRouting(value, { env });

    const loaded = loadModelRouting({ env });
    assert.equal(loaded.value.providers[0]?.id, 'ds');
    assert.equal(loaded.value.providers[0]?.models[0], 'ds-chat');
    assert.equal(loaded.value.routing_rules[0]?.source_model_pattern, 'gemini-4-neon-low');
  });

  it('保留文件里我们不认识的顶层键', () => {
    const { env, dir } = tempEnv();
    const file = join(dir, 'model_routing.json');
    writeFileSync(file, JSON.stringify({ future_key: 'keep-me', providers: [] }), 'utf8');

    const loaded = loadModelRouting({ env });
    loaded.value.version = '2.0';
    saveModelRouting(loaded.value, { env });

    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    assert.equal(raw['future_key'], 'keep-me');
    assert.equal(raw['version'], '2.0');
  });

  it('损坏时备份并回退默认值', () => {
    const { env, dir } = tempEnv();
    writeFileSync(join(dir, 'model_routing.json'), '{ not json', 'utf8');

    const out = loadModelRouting({ env });
    assert.equal(out.recovered, true);
    assert.ok(out.backupPath);
    assert.ok(existsSync(out.backupPath as string));
    assert.deepEqual(out.value.providers, []);
  });

  it('recoverCorrupted=false 时直接抛错', () => {
    const { env, dir } = tempEnv();
    writeFileSync(join(dir, 'model_routing.json'), '{ broken', 'utf8');
    assert.throws(() => loadModelRouting({ env, recoverCorrupted: false }));
  });
});
