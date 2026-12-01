import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parse } from 'csv-parse';

export const RISK_COLUMNS = ['projectId', 'functionPoints', 'plannedDays', 'plannedCost', 'actualCost'];
export const PREDICTORS = RISK_COLUMNS.slice(1, 4);
const minimumClassSize = 5;

function moments() {
  return { count: 0, mean: PREDICTORS.map(() => 0), m2: PREDICTORS.map(() => 0) };
}

function add(group, values) {
  group.count += 1;
  values.forEach((value, i) => {
    const delta = value - group.mean[i];
    group.mean[i] += delta / group.count;
    group.m2[i] += delta * (value - group.mean[i]);
  });
}

function freshModel() {
  return { groups: [moments(), moments()], min: PREDICTORS.map(() => Infinity), max: PREDICTORS.map(() => -Infinity) };
}

function observe(model, label, raw) {
  add(model.groups[label], raw.map(Math.log1p));
  raw.forEach((value, i) => {
    model.min[i] = Math.min(value, model.min[i]);
    model.max[i] = Math.max(value, model.max[i]);
  });
}

function logLikelihood(group, values, population) {
  return Math.log((group.count + 1) / (population + 2)) + values.reduce((sum, value, i) => {
    const variance = Math.max(0.08, group.m2[i] / Math.max(1, group.count - 1));
    return sum - 0.5 * (Math.log(variance) + (value - group.mean[i]) ** 2 / variance);
  }, 0);
}

export function predictOverrun(model, input) {
  const raw = PREDICTORS.map((key) => input?.[key]);
  if (raw.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e12)) {
    throw new Error('功能点、计划人天和计划成本均须为大于零的有效数字。');
  }
  const outside = PREDICTORS.filter((_, i) => raw[i] < model.min[i] || raw[i] > model.max[i]);
  const total = model.groups[0].count + model.groups[1].count;
  const values = raw.map(Math.log1p);
  const scores = model.groups.map((group) => logLikelihood(group, values, total));
  const probability = outside.length ? null : 1 / (1 + Math.exp(scores[0] - scores[1]));
  return { probability, outside, sampleCount: total, baseRate: model.groups[1].count / total,
    modelId: model.id, validatedAt: model.trainedAt, validation: model.validation };
}

export async function trainOverrun(file, indexPath) {
  const seen = new DatabaseSync(indexPath);
  try {
    seen.exec('PRAGMA journal_mode=OFF; CREATE TABLE projects(id TEXT PRIMARY KEY); BEGIN');
    const insert = seen.prepare('INSERT OR IGNORE INTO projects VALUES (?)');
    const model = freshModel();
    const train = freshModel();
    const digest = createHash('sha256');
    let rowNumber = 1;
    let totals;
    async function* records() {
      const parser = parse({ bom: true, skip_empty_lines: true, max_record_size: 4096, columns(columns) {
        const names = columns.map((column) => column.trim());
        if (new Set(names).size !== names.length || RISK_COLUMNS.some((name) => !names.includes(name))) {
          throw new Error(`CSV 必须包含 ${RISK_COLUMNS.join('、')} 五列且列名不可重复。`);
        }
        return names;
      } });
      const input = createReadStream(file);
      const propagate = (error) => parser.destroy(error);
      input.on('error', propagate);
      input.pipe(parser);
      try {
        for await (const row of parser) {
          const project = row.projectId.trim();
          const columns = [...PREDICTORS, 'actualCost'];
          const number = columns.map((name) => row[name].trim() ? Number(row[name]) : NaN);
          rowNumber += 1;
          if (!project || project.length > 120 || number.some((n) => !Number.isFinite(n) || n <= 0 || n > 1e12)) {
            throw new Error(`第 ${rowNumber} 条记录中的项目编号或数值无效。`);
          }
          const raw = number.slice(0, -1);
          const label = Number(number.at(-1) > number.at(-2));
          const fold = createHash('sha256').update(project).digest()[0] % 5 === 0;
          yield { project, number, raw, label, fold };
        }
      } finally {
        input.destroy();
        parser.destroy();
      }
    }
    for await (const { project, number, raw, label, fold } of records()) {
      if (!insert.run(project).changes) throw new Error(`第 ${rowNumber} 条记录的项目编号重复。`);
      digest.update(JSON.stringify([project, ...number]) + '\n');
      observe(model, label, raw);
      if (!fold) observe(train, label, raw);
    }
    totals = model.groups.map(({ count }) => count);
    if (totals.some((count) => count < minimumClassSize)) {
      throw new Error('超支和未超支历史项目分别至少需要 5 条。');
    }
    const heldOut = totals.map((count, label) => count - train.groups[label].count);
    const validation = { count: 0, brier: null, baselineBrier: null, outsideCount: 0, heldOut };
    if (train.groups.every(({ count }) => count >= 3) && heldOut.every((count) => count >= 2)) {
      let error = 0;
      let baseline = 0;
      rowNumber = 1;
      for await (const { raw, label, fold } of records()) {
        if (!fold) continue;
        const estimate = predictOverrun(train, Object.fromEntries(PREDICTORS.map((key, i) => [key, raw[i]])));
        if (estimate.probability === null) {
          validation.outsideCount += 1;
          continue;
        }
        validation.count += 1;
        error += (estimate.probability - label) ** 2;
        baseline += (estimate.baseRate - label) ** 2;
      }
      if (validation.count) {
        validation.brier = error / validation.count;
        validation.baselineBrier = baseline / validation.count;
      }
    }
    seen.exec('COMMIT');
    return { ...model, id: digest.digest('hex').slice(0, 16), trainedAt: new Date().toISOString(), validation };
  } finally {
    seen.close();
  }
}
