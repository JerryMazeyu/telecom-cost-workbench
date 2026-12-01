import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { InputError } from './config.js';
import { drawPdfPage } from './pdf.js';
import { detectPositionedTables } from './tables.js';

async function recognize(cacheRoot, useWorker) {
  const cachePath = join(cacheRoot, 'ocr-models');
  await mkdir(cachePath, { recursive: true });
  const { createWorker } = await import('tesseract.js');
  let worker;
  try {
    worker = await createWorker(['chi_sim', 'eng'], 1, { cachePath });
    return await useWorker(async (png) => {
      const { data } = await worker.recognize(png, {}, { text: true, blocks: true });
      const text = data.text.replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '')
        .replace(/\n{3,}/g, '\n\n').trim();
      const words = (data.blocks || []).flatMap(({ paragraphs }) => paragraphs.flatMap(({ lines }) =>
        lines.flatMap(({ words }) => words)));
      const scale = 500 / words.reduce((right, word) => Math.max(right, word.bbox.x1), 1);
      const positions = words.map(({ bbox, text: value }) => ({
        x: bbox.x0 * scale, y: -bbox.y1 * scale, width: (bbox.x1 - bbox.x0) * scale, text: value,
      }));
      return { text, tables: detectPositionedTables(positions) };
    });
  } catch {
    throw new InputError('扫描页 OCR 未能完成。首次使用需要载入中英文识别模型，可重试。', 503);
  } finally {
    await worker?.terminate();
  }
}

export async function readScannedPages(pdf, pages, cacheRoot) {
  if (!pages.length) return [];
  return recognize(cacheRoot, async (read) => {
    const output = [];
    for (const page of pages) {
      const result = await read(await drawPdfPage(pdf, page));
      if (result.text) output.push({ page, ...result });
    }
    return output;
  });
}

export function inspectImageText(bytes, cacheRoot) {
  return recognize(cacheRoot, (read) => read(bytes));
}
