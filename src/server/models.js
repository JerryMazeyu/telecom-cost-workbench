import { PROTOCOLS } from '../domain.js';
import { lengthError, ModelError, readModelStream, responseText } from './model-stream.js';

const ORIGIN = 'https://open.bigmodel.cn';
const TEST_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAAA3klEQVR42u3dsQkAIAxFQSPuv3Icwg8WuTeARQ6thFR3L/1rGwEAAAIAQAAACAAAAQAgAAAEAIAAABAAAAIAQAAAKN+JnVQ1a3Kh/1RugCcIgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABACAAAAQAgAAAEAAAAgBAAAAIAAABACAAAAAYAQAAAgBAAAAIAAABACAAAARgRLl9wqH9um6AAAAQAAACAEAAAAgAAAEAIAAABACAAAAQAAACAEDPXagcB/83dzLCAAAAAElFTkSuQmCC';

export { ModelError };

export function createModelClient(credentials, transport = fetch) {
  async function complete(agent, instructions, input, { images = [], maxTokens = 3200, onDelta } = {}) {
    const { protocol, model } = agent;
    const key = credentials[protocol];
    if (!key) throw new ModelError('服务端尚未配置造价评估大模型对应接口的 API 密钥。');
    const started = Date.now();
    const responses = protocol === 'responses';
    const text = images.length ? [
      { type: responses ? 'input_text' : 'text', text: input },
      ...images.flatMap(({ id, dataUrl }) => responses ? [
        { type: 'input_text', text: `下图编号 ${id}` },
        { type: 'input_image', image_url: dataUrl },
      ] : [
        { type: 'text', text: `下图编号 ${id}` },
        { type: 'image_url', image_url: { url: dataUrl } },
      ]),
    ] : input;
    const body = responses ? {
      model, instructions, input: [{ role: 'user', content: text }],
      max_output_tokens: maxTokens, reasoning: { effort: 'low' }, store: false,
    } : {
      model, messages: [{ role: 'system', content: instructions }, { role: 'user', content: text }],
      max_tokens: maxTokens, thinking: { type: 'disabled' },
    };

    let response;
    try {
      response = await transport(ORIGIN + PROTOCOLS[protocol].path, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(onDelta ? { ...body, stream: true } : body),
        signal: AbortSignal.timeout(onDelta ? 180000 : 75000),
        redirect: 'error',
      });
    } catch (error) {
      const timedOut = ['AbortError', 'TimeoutError'].includes(error.name);
      throw new ModelError(timedOut ? `${model} 响应超时，可重新发起评估。` : '连接造价评估大模型接口失败，请检查服务端网络。');
    }

    if (response.ok && onDelta && response.headers.get('content-type')?.includes('text/event-stream')) {
      const result = await readModelStream(response.body, { responses, model, key, onDelta });
      if (!result.content.trim()) throw new ModelError(`${model} 没有返回可用文本。`);
      return { ...result, content: result.content.trim().replaceAll(key, '[已隐藏]'), elapsedMs: Date.now() - started };
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new ModelError(`${model} 返回了无法读取的 API 响应（HTTP ${response.status}）。`);
    }
    if (!response.ok || result.error) {
      const code = String(result.error?.code || '');
      const providerCode = /^[0-9A-Z_-]{1,20}$/i.test(code) ? `，错误码 ${code}` : '';
      const hint = response.status === 429
        ? '请求受限，请稍后重试或切换模型。'
        : '请检查模型标识、接口和账号权限。';
      throw new ModelError(`${model} 调用失败（HTTP ${response.status}${providerCode}）。${hint}`);
    }
    const content = responses
      ? responseText(result)
      : result.choices?.[0]?.message?.content;
    if (result.status === 'incomplete' || result.choices?.[0]?.finish_reason === 'length') {
      throw lengthError(model);
    }
    if (typeof content !== 'string' || !content.trim()) throw new ModelError(`${model} 没有返回可用文本。`);
    return {
      content: content.trim().replaceAll(key, '[已隐藏]'),
      requestId: result.id || result.request_id || '',
      elapsedMs: Date.now() - started,
    };
  }

  return {
    complete,
    async check(stage, agent) {
      const visual = stage === 'vision';
      const test = await complete(agent, 'Answer with one English word only.',
        visual ? 'What color is the square?' : 'Reply OK.', {
          images: visual ? [{ id: 'test', dataUrl: TEST_IMAGE }] : [],
          maxTokens: 300,
        });
      if (!(visual ? /\bred\b/i : /\bok\b/i).test(test.content)) {
        throw new ModelError(visual ? '接口有响应，测试图的颜色识别结果未通过。' : '接口有响应，测试文本未通过。');
      }
      return { elapsedMs: test.elapsedMs, requestId: test.requestId, model: agent.model };
    },
  };
}

export function parseObject(content) {
  const source = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = source.indexOf('{');
  if (start >= 0 && !source.startsWith('[')) {
    const candidate = source.slice(start, source.lastIndexOf('}') + 1);
    // Model streams occasionally append a closing quote and brace to a complete object.
    // Skip quoted strings so braces inside evidence or an Agent's statement keep their meaning.
    const tokens = /"(?:\\.|[^"\\])*"|[{}]/gs;
    let depth = 0;
    for (const token of candidate.matchAll(tokens)) {
      if (token[0] === '{') depth++;
      if (token[0] !== '}') continue;
      depth--;
      if (depth !== 0) continue;
      const end = token.index + 1;
      if (!/^[\s"}]*$/.test(candidate.slice(end))) break;
      try { return JSON.parse(candidate.slice(0, end)); } catch { break; }
    }
  }
  throw new ModelError('模型返回的结构化结果无法读取，请重试或切换该环节的模型。');
}
