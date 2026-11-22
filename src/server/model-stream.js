export class ModelError extends Error {}

export function responseText(result) {
  return result.output?.filter((item) => !item.type || item.type === 'message')
    .flatMap((item) => (item.content || []).filter((part) => part.type === 'output_text').map((part) => part.text))
    .join('\n') || result.output_text;
}

export function lengthError(model) {
  return new ModelError(model + ' 的输出达到长度上限。请缩小本轮范围后重试。');
}

// Keep a possible partial credential across network chunks before exposing any text.
function redactedWriter(key, onDelta) {
  let carry = '';
  return (delta, final = false) => {
    const clean = (carry + delta).replaceAll(key, '[已隐藏]');
    let hold = final ? 0 : Math.min(key.length - 1, clean.length);
    while (hold && !clean.endsWith(key.slice(0, hold))) hold--;
    carry = clean.slice(clean.length - hold);
    if (clean.length > hold) onDelta(clean.slice(0, clean.length - hold));
  };
}

export async function readModelStream(body, { responses, model, key, onDelta }) {
  const write = redactedWriter(key, onDelta);
  let content = '';
  let requestId = '';
  let completed = false;
  let buffer = '';
  function append(text) {
    if (typeof text !== 'string' || !text) return;
    content += text;
    write(text);
  }
  function frame(block) {
    const lines = block.split(/\r?\n/);
    const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data.trim() === '[DONE]') {
      if (!responses) completed = true;
      return;
    }
    let result;
    try { result = JSON.parse(data); } catch { throw new ModelError(model + ' 返回了无法读取的流式数据。'); }
    const type = result.type || lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
    if (result.error || type === 'error' || type === 'response.failed') throw new ModelError(model + ' 的流式调用失败，请重试。');
    if (responses) {
      requestId = result.response?.id || requestId;
      if (type === 'response.incomplete' || result.response?.status === 'incomplete') throw lengthError(model);
      if (type === 'response.output_text.delta') append(result.delta);
      if (type === 'response.completed') {
        if (!content) append(responseText(result.response || {}));
        completed = true;
      }
    } else {
      requestId ||= result.id || result.request_id || '';
      const choice = result.choices?.[0];
      if (choice?.finish_reason === 'length') throw lengthError(model);
      if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new ModelError(model + ' 未正常完成文本输出。');
      append(choice?.delta?.content);
      if (choice?.finish_reason === 'stop') completed = true;
    }
  }
  try {
    for await (const part of body.pipeThrough(new TextDecoderStream())) {
      buffer += part;
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
        frame(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
      }
    }
    if (buffer.trim()) frame(buffer);
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError(model + ' 的输出流连接中断，请重试。');
  }
  if (!completed) throw new ModelError(model + ' 的输出流提前结束，已保留收到的片段。');
  write('', true);
  return { content, requestId };
}

// Read the user-facing JSON string while the remainder of the structured answer is still arriving.
export function statementText(partial) {
  const match = /"statement"\s*:\s*"((?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*)/.exec(partial);
  return match ? JSON.parse('"' + match[1] + '"').slice(0, 2000) : '';
}
