import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDocumentProxy, renderPageAsImage } from 'unpdf';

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
  const page = await pdf.getPage(pageNumber);
  try {
    const { items } = await page.getTextContent();
    return items.flatMap((item) => 'str' in item ? [item.str + (item.hasEOL ? '\n' : '')] : [])
      .join('').replace(/[^\S\n]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/\n{3,}/g, '\n\n').trim();
  } finally {
    page.cleanup();
  }
}

export function drawPdfPage(pdf, pageNumber) {
  return renderPageAsImage(pdf, pageNumber, { width: 1500, canvasImport: () => import('@napi-rs/canvas') })
    .then((png) => Buffer.from(png));
}
