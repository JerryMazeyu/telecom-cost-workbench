import { parse as parseCsv } from 'csv-parse/sync';
import readExcelFile from 'read-excel-file/node';
import { parseFragment } from 'parse5';
import { InputError } from './config.js';

function cellText(value) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '').trim();
}

export function tableSections(rows, name) {
  if (rows.length > 3000 || rows.some((row) => row.length > 100)) {
    throw new InputError('单个表格最多 3,000 行和 100 列，请拆分后上传。');
  }
  const headerIndex = rows.findIndex((row) => row.some((cell) => cellText(cell)));
  if (headerIndex < 0) return [];
  const headings = rows[headerIndex].map(cellText);
  return rows.slice(headerIndex).flatMap((row, index) => {
    const cells = row.map(cellText);
    if (!cells.some(Boolean)) return [];
    const columnNames = cells.map((_, i) => headings[i] || `第 ${i + 1} 列`);
    const rowNumber = headerIndex + index + 1;
    const content = index === 0 ? cells.filter(Boolean).join(' · ')
      : cells.flatMap((cell, i) => cell ? [`${columnNames[i]}：${cell}`] : []).join(' · ');
    return [{ locator: `${name} · 第 ${rowNumber} 行`, content, layer: 'table',
      table: { name, row: rowNumber, columns: columnNames, cells } }];
  });
}

export function csvSections(text) {
  return tableSections(parseCsv(text, { bom: true, relax_column_count: true }), 'CSV 表格');
}

export async function spreadsheetSections(data) {
  const sheets = await readExcelFile(data);
  return sheets.flatMap(({ sheet, data: rows }) => tableSections(rows, sheet));
}

function descendants(node, tagName, stopAtMatch = false) {
  return (node.childNodes || []).flatMap((child) => {
    if (child.tagName !== tagName) return descendants(child, tagName, stopAtMatch);
    return stopAtMatch ? [child] : [child, ...descendants(child, tagName)];
  });
}

function nodeText(node) {
  if (node.nodeName === '#text') return node.value;
  return (node.childNodes || []).map(nodeText).join(node.tagName === 'td' || node.tagName === 'th' ? ' ' : '');
}

export function wordTables(html) {
  return descendants(parseFragment(html), 'table').flatMap((table, index) => {
    const rows = [];
    for (const [rowIndex, row] of descendants(table, 'tr', true).entries()) {
      rows[rowIndex] ||= [];
      let column = 0;
      for (const cell of row.childNodes.filter(({ tagName }) => tagName === 'td' || tagName === 'th')) {
        while (rows[rowIndex][column] !== undefined) column += 1;
        const span = (name) => Math.min(100, Math.max(1, Number.parseInt(cell.attrs?.find((attr) => attr.name === name)?.value, 10) || 1));
        const width = span('colspan');
        const height = span('rowspan');
        const value = nodeText(cell);
        for (let offset = 0; offset < height; offset += 1) {
          const line = rows[rowIndex + offset] ||= [];
          for (let across = 0; across < width; across += 1) line[column + across] = value;
        }
        column += width;
      }
    }
    return tableSections(rows, `Word 表 ${index + 1}`);
  });
}

export function attachFigureContext(html, visuals) {
  if (!visuals.length) return;
  const blocks = [];
  function visit(node) {
    if (['p', 'figcaption', 'td', 'th', 'h1', 'h2', 'h3'].includes(node.tagName)) {
      const text = nodeText(node).trim();
      const figures = descendants(node, 'img').map((image) => image.attrs?.find(({ name }) => name === 'data-figure')?.value)
        .filter(Boolean).map(Number);
      if (text || figures.length) blocks.push({ text, figures });
      return;
    }
    for (const child of node.childNodes || []) visit(child);
  }
  visit(parseFragment(html));
  for (const [index, block] of blocks.entries()) {
    const context = blocks.slice(Math.max(0, index - 1), index + 3).map(({ text }) => text).filter(Boolean).join('\n');
    for (const figure of block.figures) {
      if (visuals[figure]) visuals[figure].pageText = context.slice(0, 2000);
    }
  }
}

export function detectPositionedTables(positions) {
  const lines = [];
  for (const item of positions.sort((a, b) => b.y - a.y)) {
    let line = lines.at(-1);
    if (!line || Math.abs(line.y - item.y) > 2.5) {
      line = { y: item.y, items: [] };
      lines.push(line);
    }
    line.items.push(item);
  }
  const layout = lines.map(({ items: row }) => {
    const columns = [];
    for (const next of row.sort((a, b) => a.x - b.x)) {
      const previous = columns.at(-1);
      if (previous && next.x - previous.end < 16) {
        previous.text += ' ' + next.text;
        previous.end = Math.max(previous.end, next.x + next.width);
      } else columns.push({ x: next.x, end: next.x + next.width, text: next.text });
    }
    return columns;
  });
  const tables = [];
  let group = [];
  function collect() {
    if (group.length >= 2 && group.slice(1).some((row) => row.some(({ text }) => /\d/u.test(text)))) {
      tables.push(group.map((row) => row.map(({ text }) => text)));
    }
    group = [];
  }
  for (const row of layout) {
    const header = group[0];
    if (header && (row.length !== header.length || row.some(({ x }, i) => Math.abs(x - header[i].x) > 12))) collect();
    if (row.length >= 2) group.push(row);
  }
  collect();
  return tables;
}
