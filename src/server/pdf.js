import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDocumentProxy, renderPageAsImage, getResolvedPDFJS } from 'unpdf';
import { detectPositionedTables } from './tables.js';

const assets = import.meta.resolve('pdfjs-dist/package.json');
const directory = (name) => fileURLToPath(new URL(`./${name}/`, assets)).split(sep).join('/');

export async function withPdf(bytes, read) {
  const pdf = await getDocumentProxy(Uint8Array.from(bytes), {
    isEvalSupported: false,
    enableXfa: false,
    useWorkerFetch: false,
    cMapUrl: directory('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: directory('standard_fonts'),
    wasmUrl: directory('wasm'),
  });
  try {
    return await read(pdf);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function readPdfPage(pdf, pageNumber) {
  return (await inspectPdfPage(pdf, pageNumber)).text;
}

export async function inspectPdfPage(pdf, pageNumber, detectImages = false) {
  const page = await pdf.getPage(pageNumber);
  try {
    const { items } = await page.getTextContent();
    const text = items.flatMap((item) => 'str' in item ? [item.str + (item.hasEOL ? '\n' : '')] : [])
      .join('').replace(/[^\S\n]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/\n{3,}/g, '\n\n').trim();
    const positions = items.filter(({ str }) => str?.trim()).map((item) => {
      const [, , , , x, y] = item.transform;
      return { x, y, width: item.width, text: item.str.trim() };
    });
    const tables = detectPositionedTables(positions);
    let hasImage = false;
    if (detectImages) {
      const { OPS } = await getResolvedPDFJS();
      const imageOps = [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat];
      hasImage = (await page.getOperatorList()).fnArray.some((op) => imageOps.includes(op));
    }
    return { text, tables, hasImage };
  } finally {
    page.cleanup();
  }
}

export function drawPdfPage(pdf, pageNumber, width = 1500) {
  return renderPageAsImage(pdf, pageNumber, { width, canvasImport: () => import('@napi-rs/canvas') })
    .then((png) => Buffer.from(png));
}
