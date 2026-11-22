export async function request(path, options = {}) {
  const { body, ...rest } = options;
  const multipart = body instanceof FormData;
  let response;
  try {
    response = await fetch('/api' + path, {
      ...rest,
      ...(body !== undefined ? {
        body: multipart ? body : JSON.stringify(body),
        headers: multipart ? {} : { 'Content-Type': 'application/json' },
      } : {}),
    });
  } catch {
    throw new Error('无法连接本地服务。');
  }
  if (response.status === 204) return;
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('本地服务返回了无法读取的响应。');
  }
  if (!response.ok) throw new Error(data.error || '请求失败。');
  return data;
}

const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai',
});
export const fmt = (value) => numbers.format(value);
export const money = (value) => `¥${fmt(value)}`;
export const timeLabel = (value) => value ? dates.format(new Date(value)) : '—';
export const seconds = (ms) => ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} 毫秒`;

export const fileUrl = (runId, fileId) => `/api/runs/${encodeURIComponent(runId)}/files/${encodeURIComponent(fileId)}`;
export const workbenchLink = (projectId, runId) => '#/workspace' + (projectId ? `/${projectId}` : '') + (runId ? `/${runId}` : '');
export const knowledgeLink = (id, material, page, digest) => '#/knowledge/' + [id, material, page, digest]
  .filter((part) => part !== undefined && part !== null && part !== '').map(encodeURIComponent).join('/');
export const materialPath = (id, material) => `/knowledge/${encodeURIComponent(id)}/materials/${encodeURIComponent(material)}`;
export const vectorIndexLink = (id) => '#/vectors' + (id ? '/' + encodeURIComponent(id) : '');
export function safeLink(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}
