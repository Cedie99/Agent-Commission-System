/**
 * PDF files the API sends (pdfmake). Text uses Roboto, which comes with pdfmake and has the peso sign. A document can
 * only use those font files: no other local file and no URL is ever read while a PDF is built.
 */
import { dirname, join, resolve } from 'node:path';
import type { Response } from 'express';
import pdfmake from 'pdfmake';
import { sendFile } from './send-file';
import type { SignatureNames } from './signature-names';

const FONT_DIR = join(dirname(require.resolve('pdfmake/package.json')), 'fonts', 'Roboto');
const FONTS = {
  Roboto: {
    normal: join(FONT_DIR, 'Roboto-Regular.ttf'),
    bold: join(FONT_DIR, 'Roboto-Medium.ttf'),
    italics: join(FONT_DIR, 'Roboto-Italic.ttf'),
    bolditalics: join(FONT_DIR, 'Roboto-MediumItalic.ttf'),
  },
};
const FONT_FILES = new Set(Object.values(FONTS.Roboto).map((p) => resolve(p)));
pdfmake.setFonts(FONTS);
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((p) => FONT_FILES.has(resolve(p)));

/** A pdfmake document definition (https://pdfmake.github.io/docs/): plain objects, strings and arrays. */
export type PdfContent = string | PdfContent[] | { [key: string]: unknown };
/** A table cell: text, or a pdfmake node ({ text }, { stack }, …) with its own style. */
export type PdfCell = string | { [key: string]: unknown };

export const PAGE_MARGIN = 24;
export const GREY = '#666666';

/** A table whose header row repeats on every page; numeric columns are right-aligned. */
export function pdfTable(opts: {
  headers: string[];
  widths: (number | '*' | 'auto')[];
  rows: PdfCell[][];
  /** Column indexes to right-align (amounts, liters, counts). */
  numeric?: readonly number[];
  /** A last row in bold (a total). */
  total?: PdfCell[];
}): PdfContent {
  const numeric = new Set(opts.numeric ?? []);
  const align = (row: PdfCell[], extra: Record<string, unknown> = {}) =>
    row.map((c, i) => {
      const cell = typeof c === 'string' ? { text: c } : c;
      return { ...cell, ...extra, ...(numeric.has(i) ? { alignment: 'right' } : {}) };
    });
  const body = [align(opts.headers, { bold: true, fillColor: '#EEEEEE' }), ...opts.rows.map((r) => align(r))];
  if (opts.total) body.push(align(opts.total, { bold: true, fillColor: '#F5F5F5' }));
  return {
    table: { headerRows: 1, widths: opts.widths, body, dontBreakRows: true },
    layout: {
      hLineWidth: (i: number) => (i === 1 ? 0.8 : 0.3),
      vLineWidth: () => 0,
      hLineColor: () => '#BBBBBB',
      paddingLeft: () => 3,
      paddingRight: () => 3,
      paddingTop: () => 2,
      paddingBottom: () => 2,
    },
  };
}

/** A4 landscape with "Page x of y" and `footer` at the bottom of every page. */
export function pdfDocument(opts: { title: string; footer: string; content: PdfContent[] }) {
  return {
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [PAGE_MARGIN, PAGE_MARGIN, PAGE_MARGIN, 32],
    info: { title: opts.title, creator: 'Agent Commission System' },
    defaultStyle: { font: 'Roboto', fontSize: 7 },
    styles: {
      // The heading (title, the line under it and its note) is centered on the page.
      title: { fontSize: 14, bold: true, alignment: 'center' },
      sub: { fontSize: 9, margin: [0, 2, 0, 0], alignment: 'center' },
      note: { fontSize: 7, color: GREY, margin: [0, 2, 0, 0], alignment: 'center' },
      h2: { fontSize: 10, bold: true, margin: [0, 10, 0, 4] },
    },
    footer: (page: number, pages: number) => ({
      columns: [{ text: opts.footer }, { text: `Page ${page} of ${pages}`, alignment: 'right', width: 'auto' }],
      margin: [PAGE_MARGIN, 10, PAGE_MARGIN, 0],
      fontSize: 7,
      color: GREY,
    }),
    content: opts.content,
  };
}

/**
 * "Prepared by" and "Approved by" at the end of a document, side by side in the middle of the page, each with a line to
 * sign on (signature over printed name). Kept together on one page. Each name (Settings → Names on downloaded files;
 * see settings/file-signatures.ts) is printed centered on its line, leaving room to sign over it; a missing name leaves
 * the line blank to write on.
 */
export function signatures(names: SignatureNames = {}): PdfContent {
  const block = (label: string, name?: string) => ({
    width: 210,
    stack: [
      { text: label, bold: true },
      // The printed name sits centered on the line; 26 points above it are left to sign in.
      { text: name ?? ' ', bold: true, fontSize: 9, alignment: 'center', margin: [0, 26, 0, 1] },
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 210, y2: 0, lineWidth: 0.6 }] },
      { text: 'Signature over printed name', color: GREY, alignment: 'center', margin: [0, 3, 0, 0] },
    ],
  });
  return {
    unbreakable: true,
    margin: [0, 32, 0, 0],
    fontSize: 8,
    // The '*' columns on both sides share the room left, which centers the pair.
    stack: [{ columns: [{ width: '*', text: '' }, block('Prepared by:', names.preparedBy), block('Approved by:', names.approvedBy), { width: '*', text: '' }], columnGap: 70 }],
  };
}

export const renderPdf = (doc: object): Promise<Buffer> => pdfmake.createPdf(doc).getBuffer();

export function sendPdf(res: Response, fileName: string, buffer: Buffer) {
  sendFile(res, fileName, 'application/pdf', buffer);
}
