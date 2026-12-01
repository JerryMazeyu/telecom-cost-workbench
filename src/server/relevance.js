export function tokens(value) {
  const normalized = value.normalize('NFKC').toLowerCase().replace(/\bgraph[\s_-]+rag\b/g, 'graphrag');
  const words = normalized.match(/\p{Script=Han}+|[a-z0-9][a-z0-9.-]*/gu) || [];
  return words.flatMap((word) => {
    if (!/^\p{Script=Han}{2}/u.test(word)) return [word];
    return Array.from({ length: word.length - 1 }, (_, index) => word.slice(index, index + 2));
  });
}

const stop = new Set(tokens('请问 如何 什么 多少 是否 可以 这个 那个 哪些 项目 系统 本轮 需要 有关 和的 使用 进行 完成 相关'));

export function rankText(query, items, textOf) {
  const terms = new Set(tokens(query).filter((term) => !stop.has(term) && term.length > 1));
  if (!terms.size) return [];
  const frequencies = new Map();
  const passages = items.map((item) => {
    const words = new Set(tokens(textOf(item)));
    const matched = [...words].filter((term) => terms.has(term));
    for (const term of matched) frequencies.set(term, (frequencies.get(term) || 0) + 1);
    return { item, matched, size: words.size };
  });
  return passages.filter(({ matched }) => matched.length).map(({ item, matched, size }) => ({
    item,
    score: matched.reduce((sum, term) => sum + (/^[a-z][a-z0-9.-]{2,}$/u.test(term) ? 3 : 1)
      * Math.log1p(items.length / frequencies.get(term)), 0)
      / Math.sqrt(20 + size),
  })).sort((a, b) => b.score - a.score);
}
