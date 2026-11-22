function chunks(content, size = 760) {
  return content.split(/\n+|(?<=[；。！？])(?=\S)/u)
    .map((line) => line.trim()).filter(Boolean).flatMap((line) => {
      const pieces = [];
      for (let i = 0; i < line.length; i += size) pieces.push(line.slice(i, i + size));
      return pieces;
    });
}

export function buildEvidence(runId, prompt, attachments, notes, history) {
  const sources = [];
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
    append([{ content: previous.prompt, locator: date }], { kind: '历史需求', title: '历史用户需求' }, 1800, 24);
    const relevant = previous.sources.filter(({ kind }) => ['附件正文', '图像解析'].includes(kind)).slice(0, 8);
    for (const source of relevant) {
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
      locator: '智谱视觉模型提取 · 待人工核对', text: description.text,
      attachmentId: file.id, attachmentRunId: runId,
    });
  }
}

function tokens(value) {
  const words = value.normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|[a-z0-9][a-z0-9.-]*/gu) || [];
  return words.flatMap((word) => {
    if (!/^\p{Script=Han}{2}/u.test(word)) return [word];
    return Array.from({ length: word.length - 1 }, (_, index) => word.slice(index, index + 2));
  });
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
