import { randomUUID } from 'node:crypto';
import { extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import mammoth from 'mammoth';
import { getDocumentProxy } from 'unpdf';
import { InputError } from './config.js';

const textTypes = { '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv' };
const imageTypes = { '.png': 'image/png', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const utf8 = new TextDecoder('utf-8', { fatal: true });
const maxText = 45000;
const pdfAssets = import.meta.resolve('pdfjs-dist/package.json');
const pdfDirectory = (name) => fileURLToPath(new URL(`./${name}/`, pdfAssets)).split(sep).join('/');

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

async function pdfSections(data) {
  const pdf = await getDocumentProxy(Uint8Array.from(data), {
    isEvalSupported: false,
    useWorkerFetch: false,
    cMapUrl: pdfDirectory('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: pdfDirectory('standard_fonts'),
  });
  try {
    if (pdf.numPages > 100) throw new InputError('PDF 页数上限为 100 页。');
    const pages = [];
    for (let num = 1; num <= pdf.numPages; num += 1) {
      const page = await pdf.getPage(num);
      const text = await page.getTextContent();
      const content = text.items.map((part) => 'str' in part ? part.str + (part.hasEOL ? '\n' : '') : '').join('').trim();
      if (content) pages.push({ locator: `第 ${num} 页`, content });
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function describeUpload(file, { textOnly = false } = {}) {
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
      sections = [{ locator: '正文', content: content.trim() }];
    } else if (extension === '.docx') {
      mime = docxType;
      const doc = await mammoth.extractRawText({ buffer: data });
      sections = [{ locator: '正文', content: doc.value.trim() }];
    } else if (extension === '.pdf') {
      mime = 'application/pdf';
      sections = await pdfSections(data);
    } else {
      throw new InputError(`暂不支持这个文件格式（${name}）。`);
    }
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(`无法读取 ${name}，请确认文件内容和扩展名。`);
  }
  const length = sections.reduce((total, page) => total + page.content.length, 0);
  if (!length) throw new InputError(`${name} 无可提取文本。扫描件可转换为图片后在评估工作台上传。`);
  if (length > maxText) throw new InputError(`${name} 的正文超过 ${maxText} 字，请拆分后上传。`);
  return { id, name, mime, data, sections };
}
