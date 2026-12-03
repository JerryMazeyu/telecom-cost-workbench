import { setImmediate } from 'node:timers/promises';
import { rankText, tokens } from './relevance.js';

function chunks(content, size = 760) {
  return content.split(/\n+|(?<=[；。！？])(?=\S)/u)
    .map((line) => line.trim()).filter(Boolean).flatMap((line) => {
      const pieces = [];
      for (let i = 0; i < line.length; i += size) pieces.push(line.slice(i, i + size));
      return pieces;
    });
}

export async function selectHistory(query, history) {
  if (!query.trim() || !history.length) return [];
  await setImmediate();
  const candidates = history.flatMap((run) => {
    const original = run.sources?.filter(({ kind }) => ['需求', '附件正文', '图像解析'].includes(kind)) || [];
    const excerpts = original.length ? original : chunks(run.prompt).map((text) => ({ text, locator: '历史用户需求' }));
    return excerpts.map((source) => ({ run, source }));
  });
  const selected = new Map();
  const seen = new Set();
  for (const { item: { run, source } } of rankText(query, candidates, ({ source }) => source.text).slice(0, 35)) {
    if (seen.has(source.text)) continue;
    if (!selected.has(run.id)) {
      if (selected.size >= 4) continue;
      selected.set(run.id, { createdAt: run.createdAt, sources: [] });
    }
    const saved = selected.get(run.id).sources;
    if (saved.length >= 3) continue;
    seen.add(source.text);
    saved.push(source);
  }
  return [...selected.values()];
}

export function buildEvidence(runId, prompt, attachments, notes, history, existing = []) {
  const sources = existing;
  const warnings = [];

  const append = (sections, properties, limit, maxParts = 160) => {
    let textLeft = limit;
    let partsLeft = maxParts;
    for (const section of sections) {
      const pieces = chunks(section.content);
      for (let index = 0; index < pieces.length; index += 1) {
        const text = pieces[index].slice(0, textLeft);
        if (text && partsLeft > 0) {
          sources.push({
            ...properties, id: `R${sources.length + 1}`,
            locator: `${section.locator}${pieces.length > 1 ? ` · 片段 ${index + 1}` : ''}`,
            text,
          });
          textLeft -= text.length;
          partsLeft -= 1;
        }
        if (text.length < pieces[index].length || partsLeft < 0 || (text && partsLeft === 0 && index < pieces.length - 1)) {
          return true;
        }
        if (partsLeft === 0 && section !== sections.at(-1)) return true;
      }
    }
    return false;
  };

  if (append([{ content: prompt, locator: '本轮对话' }], { kind: '需求', title: '本轮需求' }, 12000)) {
    warnings.push('本轮需求的片段数超出处理上限，结果仅覆盖列出的证据。');
  }
  for (const file of attachments.filter(({ mime }) => !mime.startsWith('image/'))) {
    const clipped = append(file.sections, {
      kind: '附件正文', title: file.name, attachmentId: file.id, attachmentRunId: runId,
    }, 11000, 90);
    if (clipped) warnings.push(`${file.name} 仅使用了前 11,000 字或 90 个片段，建议分批评估其余内容。`);
  }

  if (notes) append([{ locator: '人工维护的项目记忆', content: notes }], { kind: '项目记忆', title: '项目记忆' }, 4000);
  for (const previous of history) {
    const date = new Date(previous.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
    for (const source of previous.sources) {
      append([{ locator: `${date} · ${source.locator}`, content: source.text }], {
        kind: '历史需求', title: source.title, attachmentId: source.attachmentId, attachmentRunId: source.attachmentRunId,
      }, 760, 4);
    }
  }
  return { sources, warnings };
}

export function addImageEvidence(sources, images, descriptions, runId) {
  for (const file of images) {
    const description = descriptions.find(({ id }) => id === file.id);
    if (!description?.text) continue;
    sources.push({
      id: `R${sources.length + 1}`, kind: '图像解析', title: file.name,
      locator: [file.locator, '造价评估大模型图像提取 · 待人工核对'].filter(Boolean).join(' · '), text: description.text,
      attachmentId: file.originalId || file.id, attachmentRunId: runId, ...(file.originalId ? { derivedImage: true } : {}),
    });
  }
}

function indexKnowledge(entries, includeDemo) {
  const passages = [];
  for (const entry of entries) {
    if (!entry.enabled || (!includeDemo && entry.kind === '模拟案例')) continue;
    const pieces = chunks(entry.content, 620);
    let group = '';
    let index = 1;
    for (const part of pieces) {
      if (group && group.length + part.length > 720) {
        passages.push({ entry, text: group, index });
        index += 1;
        group = '';
      }
      group += (group ? '\n' : '') + part;
    }
    if (group) passages.push({ entry, text: group, index });
  }
  return passages;
}

export function retrieveKnowledge(query, entries, { includeDemo = false, limit = 5 } = {}) {
  const terms = new Set(tokens(query));
  const passages = indexKnowledge(entries, includeDemo);
  const frequencies = new Map();
  for (const passage of passages) {
    passage.terms = new Set(tokens(passage.entry.title + ' ' + passage.text));
    for (const term of passage.terms) {
      if (terms.has(term)) frequencies.set(term, (frequencies.get(term) || 0) + 1);
    }
  }
  const ranked = passages.map((passage) => {
    const score = [...passage.terms].reduce((sum, term) => {
      const occurrences = frequencies.get(term);
      return occurrences ? sum + Math.log(1 + passages.length / occurrences) : sum;
    }, 0) / Math.sqrt(45 + passage.terms.size);
    return { ...passage, score };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);

  const used = new Set();
  const matches = [];
  for (const { entry, text, index } of ranked) {
    if (used.has(entry.id)) continue;
    used.add(entry.id);
    matches.push({
      id: `K${matches.length + 1}`, kind: entry.kind, title: entry.title,
      locator: [entry.locator, `知识库片段 ${index}`].filter(Boolean).join(' · '),
      source: entry.source, text, knowledgeId: entry.id, updatedAt: entry.updatedAt,
    });
    if (matches.length === limit) break;
  }
  return matches;
}
