import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODEL_STAGES, PARAMETERS, PROTOCOLS } from '../domain.js';

const modelName = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const modelPreset = (model, protocol = 'responses') => ({ model, protocol });

function readOptional(path) {
  try {
    return readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

export function readLocalModels(root) {
  const raw = readOptional(join(root, 'APIKey.txt'));
  const field = (name) => raw.match(new RegExp(`^${name}\\s*=\\s*["']([^"'\\r\\n]+)["']`, 'm'))?.[1];
  const standalone = raw.trim().match(/^[\w-]{20,}\.[\w-]{5,}$/)?.[0];
  const textKey = process.env.ZHIPU_API_KEY?.trim() || field('experimental_bearer_token') || standalone;
  const visionKey = process.env.ZHIPU_VISION_API_KEY?.trim() || textKey;
  const configuredModel = field('model');
  const textModel = modelName.test(configuredModel || '') ? configuredModel : 'glm-5.3';
  const catalog = readOptional(join(root, 'model.json'));
  const imported = catalog ? JSON.parse(catalog)?.models : [];
  const textModels = [...new Set([
    textModel, 'glm-5-turbo',
    ...(Array.isArray(imported) ? imported.map((entry) => entry?.slug).filter((slug) => typeof slug === 'string' && modelName.test(slug)) : []),
  ])];

  return {
    credentials: { responses: textKey, chat: visionKey },
    catalog: { text: textModels, vision: ['glm-4.6v', 'glm-5.3-flash', 'glm-5.3-flashx'] },
    defaults: {
      agents: {
        vision: modelPreset('glm-4.6v', 'chat'),
        scope: modelPreset(textModel),
        sizing: modelPreset('glm-5-turbo'),
        review: modelPreset(textModel),
      },
      parameters: Object.fromEntries(PARAMETERS.map((item) => [item.id, item.initial])),
      parameterBasis: '',
      defaultMode: textKey ? 'live' : 'demo',
    },
  };
}

export function validateAgent(input) {
  const model = typeof input?.model === 'string' ? input.model.trim() : '';
  const protocol = input?.protocol;
  if (!modelName.test(model) || !Object.hasOwn(PROTOCOLS, protocol)) {
    throw new InputError('请填写有效的模型名称并选择接口。');
  }
  return { model, protocol };
}

export function validateConfig(input) {
  const agents = Object.fromEntries(MODEL_STAGES.map(({ id }) => [id, validateAgent(input?.agents?.[id])]));
  const parameters = Object.fromEntries(PARAMETERS.map(({ id, label, min, max }) => {
    const value = input?.parameters?.[id];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new InputError(`${label}应在 ${min} 至 ${max} 之间。`);
    }
    return [id, value];
  }));
  const parameterBasis = stringField(input?.parameterBasis ?? '', '参数来源', 500);
  if (!['live', 'demo'].includes(input?.defaultMode)) throw new InputError('请选择有效的默认运行模式。');
  return { agents, parameters, parameterBasis, defaultMode: input.defaultMode };
}

export function parameterBasis(config) {
  if (config.parameterBasis) return config.parameterBasis;
  const unchanged = PARAMETERS.every(({ id, initial }) => config.parameters[id] === initial);
  return unchanged ? '原型模拟参数' : '用户配置（未填写来源）';
}

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function stringField(value, label, max, required = false) {
  const content = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : null;
  if (content === null || content.length > max || (required && !content)) {
    throw new InputError(`${label}${required ? '为必填项，' : ''}长度上限为 ${max} 个字符。`);
  }
  return content;
}
