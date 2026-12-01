import { randomUUID } from 'node:crypto';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { TextDecoder } from 'node:util';
import mammoth from 'mammoth';
import { InputError } from './config.js';
import { drawPdfPage, inspectPdfPage, withPdf } from './pdf.js';
import { readScannedPages } from './ocr.js';
import { attachFigureContext, csvSections, spreadsheetSections, tableSections, wordTables } from './tables.js';

const textTypes = { '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv' };
const imageTypes = { '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const utf8 = new TextDecoder('utf-8', { fatal: true });
const maxText = 45000;
export const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function originalName(value) {
  let name = value;
  if (/[^\x00-\x7f]/.test(value) && [...value].every((char) => char.charCodeAt(0) < 256)) {
    try {
      name = utf8.decode(Buffer.from(value, 'latin1'));
    } catch {
      name = value;
    }
  }
  return name.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').slice(-160) || '未命名';
}

function matchesImage(data, mime) {
  if (mime === 'image/png') return data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === 'image/jpeg') return data[0] === 255 && data[1] === 216 && data[2] === 255;
  return data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP';
}

async function pdfSections(data, cacheRoot, maxPages, recognize, visuals) {
  return withPdf(data, async (pdf) => {
    if (pdf.numPages > maxPages) throw new InputError(`PDF 页数上限为 ${maxPages} 页。`);
    const pages = [];
    const scanned = [];
    const visualCandidates = [];
    for (let num = 1; num <= pdf.numPages; num += 1) {
      const { text, tables, hasImage } = await inspectPdfPage(pdf, num, Boolean(visuals) && visualCandidates.length < 4);
      if (text) pages.push({ page: num, locator: `第 ${num} 页`, content: text, layer: 'text' });
      if (!text || (text.length < 12 && !tables.length)) scanned.push(num);
      if (hasImage || tables.length) visualCandidates.push(num);
      for (const [index, table] of tables.entries()) {
        pages.push(...tableSections(table, `第 ${num} 页 · 表 ${index + 1}`).map((section) => ({ ...section, page: num })));
      }
    }
    for (const { page, text, tables = [] } of await recognize(pdf, scanned, cacheRoot)) {
      const native = pages.findIndex((section) => section.page === page && section.layer === 'text');
      if (native >= 0) pages.splice(native, 1);
      pages.push({ page, locator: `第 ${page} 页 · OCR 待核对`, content: text, layer: 'ocr' });
      for (const [index, table] of tables.entries()) {
        pages.push(...tableSections(table, `第 ${page} 页 · OCR 表 ${index + 1} · 待核对`)
          .map((section) => ({ ...section, page })));
      }
    }
    if (visuals) {
      for (const num of [...new Set([...scanned, ...visualCandidates])].slice(0, 4)) {
        const image = await drawPdfPage(pdf, num);
        if (image.length <= 5 * 1024 * 1024) visuals.push({
          locator: `第 ${num} 页`, mime: 'image/png', data: image,
          pageText: pages.filter(({ page }) => page === num).map(({ content }) => content).join('\n').slice(0, 2000),
        });
      }
    }
    return pages.sort((a, b) => a.page - b.page);
  });
}

export async function describeUpload(file, {
  textOnly = false, cacheRoot = join(tmpdir(), 'telecost-ocr'), recognize = readScannedPages, includeVisual = false,
} = {}) {
  const { buffer: data } = file;
  const name = originalName(file.originalname);
  const extension = extname(name).toLowerCase();
  const id = randomUUID();
  if (Object.hasOwn(imageTypes, extension) && !textOnly) {
    const mime = imageTypes[extension];
    if (!matchesImage(data, mime)) throw new InputError(`无法识别图像内容（${name}）。`);
    return { id, name, mime, data, sections: [] };
  }

  let mime;
  let sections;
  const visuals = [];
  try {
    if (Object.hasOwn(textTypes, extension)) {
      mime = textTypes[extension];
      let content;
      try {
        content = utf8.decode(data);
      } catch {
        content = new TextDecoder('gb18030', { fatal: true }).decode(data);
      }
      if (/\u0000/.test(content)) throw new InputError(`请上传可读的文本文件（${name}）。`);
      sections = extension === '.csv' ? csvSections(content) : [{ locator: '正文', content: content.trim() }];
    } else if (extension === '.xlsx') {
      mime = xlsxType;
      sections = await spreadsheetSections(data);
    } else if (extension === '.docx') {
      mime = docxType;
      const doc = await mammoth.extractRawText({ buffer: data });
      const html = await mammoth.convertToHtml({ buffer: data }, {
        convertImage: mammoth.images.imgElement(async (image) => {
          if (includeVisual && visuals.length < 4 && Object.values(imageTypes).includes(image.contentType)) {
            const bytes = await image.readAsBuffer();
            if (bytes.length <= 5 * 1024 * 1024) {
              const number = visuals.length;
              visuals.push({ locator: `文档插图 ${number + 1}`, mime: image.contentType, data: bytes });
              return { src: '', 'data-figure': String(number) };
            }
          }
          return { src: '' };
        }),
      });
      attachFigureContext(html.value, visuals);
      sections = [...wordTables(html.value), { locator: '正文', content: doc.value.trim() }];
    } else if (extension === '.pdf') {
      mime = 'application/pdf';
      sections = await pdfSections(data, cacheRoot, 100, recognize, includeVisual ? visuals : null);
    } else {
      throw new InputError(`暂不支持这个文件格式（${name}）。`);
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`无法读取 ${name}，请确认文件内容和扩展名。`);
  }
  const length = sections.reduce((total, page) => total + page.content.length, 0);
  if (!length && !visuals.length) throw new InputError(`${name} 无可提取内容，请检查原件清晰度。`);
  if (length > maxText) throw new InputError(`${name} 的正文超过 ${maxText} 字，请拆分后上传。`);
  const visualPages = visuals.map((item, index) => ({ ...item, name, originalId: id, id: `${id}-${index + 1}` }));
  return { id, name, mime, data, sections, visualPages };
}
