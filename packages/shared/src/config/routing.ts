/**
 * model_routing.json 的 schema 与校验器。
 *
 * 文件格式与上游 macOS 版的 `ModelRoutingConfig`（Swift）以及
 * `tools/mitm_proxy/config/config.go`（Go）三方一致：
 *
 * ```json
 * {
 *   "version": "1.0",
 *   "providers": [
 *     { "id": "deepseek", "name": "DeepSeek", "type": "openai", "enabled": false,
 *       "api_endpoint": "api.deepseek.com", "api_key": "", "models": ["deepseek-chat"] }
 *   ],
 *   "routing_rules": [
 *     { "source_model_pattern": "gemini-4-neon-low", "source_type": "google",
 *       "target_provider_id": "deepseek", "target_model": "deepseek-v4-flash",
 *       "enabled": true }
 *   ],
 *   "llm_router": {
 *     "enabled": true, "default_model": "", "default_provider_id": "",
 *     "rules": [ { "keywords": ["写代码"], "match_mode": "any",
 *                  "target_provider_id": "deepseek", "target_model": "deepseek-v4-pro",
 *                  "enabled": true } ]
 *   }
 * }
 * ```
 *
 * 差异点（相对上游 Go 的结构体）：
 *  - Swift 版 RoutingRule 多两个 UI 字段 `id` / `source_display_name`，
 *    Go 侧反序列化时忽略未知键，所以这里原样保留，跨端互通不受影响。
 */

/** 上游约定的特殊 provider id。 */
export const LLMROUTER_PROVIDER_ID = 'llm_router';

/** Gemini 内置后端（走应用自身 Google 认证，无需第三方 API Key）。 */
export const GEMINI_BUILTIN_PROVIDER_ID = 'gemini_builtin';

export interface RoutingProvider {
  id: string;
  name: string;
  /** 传输类型，目前只支持 openai（OpenAI 兼容协议）。 */
  type: string;
  enabled: boolean;
  api_endpoint: string;
  api_key: string;
  models: string[];
  /** 每 provider 的可选项，例如 auto_models / api_path。 */
  options: Record<string, string>;
}

export interface RoutingRule {
  /** 上游 Swift 的 UI 字段，Go 侧忽略。 */
  id?: string;
  source_model_pattern: string;
  source_display_name?: string;
  /** 空 = 不限来源类型。 */
  source_type?: string;
  target_provider_id?: string;
  target_model?: string;
  enabled: boolean;
  /** 上游 Swift 的 UI 字段，Go 侧忽略。 */
  priority?: number;
  /** 每规则参数，例如 context_window / max_output_tokens。 */
  options?: Record<string, string>;
}

export interface LLMRouterRule {
  id?: string;
  keywords: string[];
  /** 'any'（默认）或 'all'。 */
  match_mode: string;
  target_provider_id: string;
  target_model: string;
  enabled: boolean;
}

export interface LLMRouterConfig {
  enabled: boolean;
  default_model: string;
  default_provider_id: string;
  rules: LLMRouterRule[];
}

export interface ModelRoutingConfig {
  version: string;
  providers: RoutingProvider[];
  routing_rules: RoutingRule[];
  llm_router?: LLMRouterConfig;
}

/** 默认路由配置：不含任何已启用的 provider（用户必须自己填 API Key）。 */
export const DEFAULT_MODEL_ROUTING: ModelRoutingConfig = {
  version: '1.0',
  providers: [],
  routing_rules: [],
};

export class RoutingValidationError extends Error {}

/**
 * 解析 model_routing.json。
 *
 * 策略与 proxy_config.json 一致：字段缺失回落到默认值，类型错误直接抛错
 * （由调用方决定是报错还是回退）。未知键保留 —— 上游 macOS 版会写自己的
 * UI 字段，不能因为本项目不认识就抹掉。
 */
export function parseModelRouting(raw: unknown): ModelRoutingConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RoutingValidationError('model_routing 期望 object');
  }
  const obj = raw as Record<string, unknown>;

  const providers = Array.isArray(obj.providers) ? obj.providers.map(parseProvider) : [];
  const rules = Array.isArray(obj.routing_rules) ? obj.routing_rules.map(parseRule) : [];

  let llmRouter: LLMRouterConfig | undefined;
  if (obj.llm_router !== undefined && obj.llm_router !== null) {
    llmRouter = parseLLMRouter(obj.llm_router);
  }

  return {
    version: typeof obj.version === 'string' && obj.version.trim() ? obj.version : '1.0',
    providers,
    routing_rules: rules,
    ...(llmRouter ? { llm_router: llmRouter } : {}),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string');
}

function strMap(v: unknown): Record<string, string> {
  if (!isRecord(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === 'string') out[k] = val;
    else if (typeof val === 'number' || typeof val === 'boolean') out[k] = String(val);
  }
  return out;
}

function parseProvider(raw: unknown): RoutingProvider {
  if (!isRecord(raw)) throw new RoutingValidationError('providers[] 期望 object');
  const id = str(raw.id, '').trim();
  if (!id) throw new RoutingValidationError('providers[].id 不能为空');
  return {
    id,
    name: str(raw.name, id),
    type: str(raw.type, 'openai'),
    enabled: bool(raw.enabled, false),
    api_endpoint: str(raw.api_endpoint, ''),
    api_key: str(raw.api_key, ''),
    models: strArray(raw.models),
    options: strMap(raw.options),
  };
}

function parseRule(raw: unknown): RoutingRule {
  if (!isRecord(raw)) throw new RoutingValidationError('routing_rules[] 期望 object');
  const pattern = str(raw.source_model_pattern, '').trim();
  if (!pattern) throw new RoutingValidationError('routing_rules[].source_model_pattern 不能为空');
  const rule: RoutingRule = {
    source_model_pattern: pattern,
    enabled: bool(raw.enabled, true),
  };
  if (typeof raw.id === 'string') rule.id = raw.id;
  if (typeof raw.source_display_name === 'string') rule.source_display_name = raw.source_display_name;
  if (typeof raw.source_type === 'string') rule.source_type = raw.source_type;
  if (typeof raw.target_provider_id === 'string') rule.target_provider_id = raw.target_provider_id;
  if (typeof raw.target_model === 'string') rule.target_model = raw.target_model;
  if (typeof raw.priority === 'number') rule.priority = raw.priority;
  if (isRecord(raw.options)) rule.options = strMap(raw.options);
  return rule;
}

function parseLLMRouter(raw: unknown): LLMRouterConfig {
  if (!isRecord(raw)) throw new RoutingValidationError('llm_router 期望 object');
  const rules = Array.isArray(raw.rules) ? raw.rules.map(parseLLMRouterRule) : [];
  return {
    enabled: bool(raw.enabled, false),
    default_model: str(raw.default_model, ''),
    default_provider_id: str(raw.default_provider_id, ''),
    rules,
  };
}

function parseLLMRouterRule(raw: unknown): LLMRouterRule {
  if (!isRecord(raw)) throw new RoutingValidationError('llm_router.rules[] 期望 object');
  const rule: LLMRouterRule = {
    keywords: strArray(raw.keywords),
    match_mode: str(raw.match_mode, 'any'),
    target_provider_id: str(raw.target_provider_id, ''),
    target_model: str(raw.target_model, ''),
    enabled: bool(raw.enabled, true),
  };
  if (typeof raw.id === 'string') rule.id = raw.id;
  return rule;
}
