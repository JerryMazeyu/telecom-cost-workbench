import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { InputError } from './config.js';
import { drawPdfPage } from './pdf.js';

export async function readScannedPages(pdf, pages, cacheRoot) {
  if (!pages.length) return [];
  const cachePath = join(cacheRoot, 'ocr-models');
  await mkdir(cachePath, { recursive: true });
  const { createWorker } = await import('tesseract.js');
  let worker;
  try {
    worker = await createWorker(['chi_sim', 'eng'], 1, { cachePath });
    const output = [];
    for (const page of pages) {
      const png = await drawPdfPage(pdf, page);
      const { data } = await worker.recognize(png);
      const text = data.text.replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '')
        .replace(/\n{3,}/g, '\n\n').trim();
      if (text.length >= 12) output.push({ page, text });
    }
    return output;
  } catch {
    throw new InputError('扫描页 OCR 未能完成。首次使用需要载入中英文识别模型，可重试。', 503);
  } finally {
    await worker?.terminate();
  }
}
