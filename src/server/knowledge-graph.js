const names = [
  ['软件造价', '造价评估', '成本估算'],
  ['软件工作量', '工作量', '软件开发工作量', '开发工作量'],
  ['功能点', '功能点数', '功能点分析', 'FP'],
  ['单位工作量', '单位功能点工作量', '功能点生产率', '生产率'],
  ['人天费率', '费率', '人月费率'],
  ['应用边界', '计数边界', '系统边界'],
  ['功能点方法', '功能点法'],
  ['高层功能点', '高层计数', '预估功能点'],
  ['内部逻辑文件', 'ILF'], ['外部接口文件', 'EIF'], ['外部输入', 'EI'],
  ['外部输出', 'EO'], ['外部查询', 'EQ'], ['NESMA'], ['IFPUG'], ['COSMIC'],
  ['RAG', '检索增强生成'], ['GraphRAG', '图谱检索'], ['知识图谱', '复合知识图谱'],
  ['上下文处理', '跨轮上下文', '跨轮融合'], ['多模态解析', '多模态输入'],
  ['增量预训练', 'CPT'], ['有监督微调', '监督式微调', 'SFT'],
  ['风险预测', '风险预测模型'], ['历史项目', '历史项目数据'],
];
const aliases = names.flatMap(([name, ...others]) => [name, ...others].map((label) => [label, name]));
const entityPattern = new RegExp(
  [...aliases.map(([label]) => /^[a-z]+$/i.test(label) ? `\\b${label}\\b` : label)
    .sort((a, b) => b.length - a.length),
  '(?<![a-z0-9])(?:GB/T\\s*\\d+(?:-\\d{4})?|[A-Z][A-Z0-9-]{2,20})(?![a-z0-9])',
  '《[^》\\n]{2,45}》'].join('|'), 'giu',
);
const canonical = new Map(aliases.map(([label, name]) => [label.toLowerCase(), name]));

export function entities(text) {
  const normalized = text.replace(/\bgraph[\s_-]+rag\b/gi, 'GraphRAG');
  return [...new Set([...normalized.matchAll(entityPattern)].map(([label]) =>
    canonical.get(label.toLowerCase()) || (/^(?:[A-Z][A-Z0-9-]{2,20}|GB\/T\s*\d+(?:-\d{4})?|《.+》)$/u.test(label) ? label : ''))
    .filter((name) => name && !/^(?:PDF|CSV|DOCX|BPM|CPU|GPU|API|OCR|HTTP|JSON|XML|HTTPS|AND|FOR|WITH|THE)$/i.test(name)))];
}

export function extractRelations(text) {
  const edges = new Map();
  for (const clause of text.split(/[。！？；;\n]+/u)) {
    const sentence = clause.trim();
    const items = entities(sentence).slice(0, 8);
    if (items.length < 2) continue;
    for (let i = 1; i < items.length; i += 1) {
      const subject = items[i - 1];
      const object = items[i];
      const between = sentence.includes(subject) && sentence.includes(object)
        ? sentence.slice(sentence.indexOf(subject) + subject.length, sentence.indexOf(object)).trim() : '';
      const cue = /^(包括|包含|分为|采用|使用|结合|取决于|依据|对应|乘以|支撑|基于|等于)$/u;
      const relation = items.length === 2 && cue.test(between) ? between : '同段出现';
      const edge = { subject, relation, object, evidence: sentence.slice(0, 540) };
      edges.set(JSON.stringify([edge.subject, edge.relation, edge.object]), edge);
    }
  }
  return [...edges.values()];
}

export function traverseGraph(query, load) {
  let frontier = entities(query).slice(0, 12);
  const visited = new Set(frontier);
  const paths = new Map();
  for (let depth = 1; depth <= 2 && frontier.length; depth += 1) {
    const next = [];
    for (const edge of load(frontier).slice(0, 24)) {
      const key = JSON.stringify([edge.subject, edge.relation, edge.object, edge.fragmentId]);
      if (!paths.has(key)) paths.set(key, { ...edge, depth });
      for (const endpoint of [edge.subject, edge.object]) {
        if (visited.has(endpoint)) continue;
        visited.add(endpoint);
        next.push(endpoint);
      }
    }
    frontier = next.slice(0, 16);
  }
  return [...paths.values()].slice(0, 48);
}
