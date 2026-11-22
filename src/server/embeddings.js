import { join } from 'node:path';
import { InputError } from './config.js';

export const VECTOR_SIZE = 384;
export const VECTOR_MODEL = 'multilingual-e5-small:q8';
const repository = 'Xenova/multilingual-e5-small';
const revision = '761b726dd34fb83930e26aab4e9ac3899aa1fa78';
const batchSize = 8;

export function localEmbedder(root) {
  let loaded;

  async function load() {
    if (!loaded) {
      loaded = (async () => {
        const { pipeline } = await import('@huggingface/transformers');
        return pipeline('feature-extraction', repository, {
          device: 'cpu', dtype: 'q8', revision,
          cache_dir: join(root, 'models'),
          session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
        });
      })().catch((error) => {
        loaded = null;
        console.error('Local embedding model initialization failed:', error.name);
        throw new InputError('本地向量模型未能加载。首次建索引需要下载模型文件，请检查网络后重试。', 503);
      });
    }
    return loaded;
  }

  return async function embed(texts, prefix = 'passage') {
    if (!texts.length) return [];
    const extractor = await load();
    const vectors = [];
    for (let i = 0; i < texts.length; i += batchSize) {
      const inputs = texts.slice(i, i + batchSize).map((text) => `${prefix}: ${text}`);
      const tensor = await extractor(inputs, { pooling: 'mean', normalize: true });
      if (tensor.dims.at(-1) !== VECTOR_SIZE || tensor.data.length !== inputs.length * VECTOR_SIZE) {
        throw new Error('Unexpected embedding size');
      }
      for (let offset = 0; offset < tensor.data.length; offset += VECTOR_SIZE) {
        const vector = Float32Array.from(tensor.data.subarray(offset, offset + VECTOR_SIZE));
        vectors.push(new Uint8Array(vector.buffer));
      }
    }
    return vectors;
  };
}

export function pageChunks(text, length = 540) {
  const chunks = [];
  for (let from = 0; from < text.length;) {
    const end = Math.min(from + length, text.length);
    const cut = Math.max(text.lastIndexOf('\n', end), text.lastIndexOf('。', end), text.lastIndexOf('. ', end));
    const to = end < text.length && cut >= from + length * .65 ? cut + 1 : end;
    const chunk = text.slice(from, to).trim();
    if (chunk) chunks.push(chunk);
    if (to === text.length) break;
    from = to - 65;
  }
  return chunks;
}
