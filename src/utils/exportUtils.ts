import * as XLSX from 'xlsx';

export type ExportRow = Record<string, string | number | boolean | null | undefined>;

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) on untrusted text values
 * while preserving legitimate finite numeric cells as plain numbers.
 */
export function sanitizeSpreadsheetValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  const str = String(value);
  if (!str) return '';
  if (FORMULA_PREFIX_REGEX.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function escapeCsvCell(value: unknown): string {
  const safe = sanitizeSpreadsheetValue(value);
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function buildCsvContent(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(','));
  // Prepend UTF-8 BOM so Excel / Sheets render Indian Rupees and Unicode names cleanly
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadCsv(filename: string, headers: string[], rows: unknown[][]): string {
  const csv = buildCsvContent(headers, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
  return csv;
}

export function downloadXlsx(filename: string, sheetName: string, rows: ExportRow[]): void {
  const sanitizedRows = rows.map((row) => {
    const out: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(row)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        out[k] = v;
      } else {
        out[k] = sanitizeSpreadsheetValue(v);
      }
    }
    return out;
  });

  const worksheet = XLSX.utils.json_to_sheet(sanitizedRows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName.slice(0, 31) || 'Report');
  const bytes = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  triggerBlobDownload(blob, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
}

// ---------------------------------------------------------------------------
// Minimal Standards-Compliant Binary PDF-1.4 Report Generator (Zero external deps)
// ---------------------------------------------------------------------------

export interface PdfSection {
  heading: string;
  lines: string[];
}

function toPdfAscii(input: string): string {
  return String(input || '')
    .replace(/₹/g, 'INR ')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, '*')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars: number): string[] {
  const clean = toPdfAscii(text);
  if (!clean) return [''];
  if (clean.length <= maxChars) return [clean];
  const words = clean.split(' ');
  const out: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      out.push(current);
      current = word;
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * Generates a valid binary %PDF-1.4 multi-page document using standard Type1 Helvetica.
 */
export function buildPdfBytes(options: {
  title: string;
  subtitle?: string;
  generatedAt?: string;
  sections: PdfSection[];
}): Uint8Array {
  const PAGE_WIDTH = 595; // A4 pt
  const PAGE_HEIGHT = 842;
  const MARGIN_X = 44;
  const TOP_Y = 795;
  const BOTTOM_Y = 50;

  interface DrawItem {
    text: string;
    size: number;
    bold: boolean;
    colorRgb: string;
    gapAfter: number;
  }

  const streamItems: DrawItem[] = [
    {
      text: toPdfAscii(options.title),
      size: 16,
      bold: true,
      colorRgb: '0.12 0.12 0.11',
      gapAfter: 20
    }
  ];

  if (options.subtitle) {
    for (const ln of wrapLine(options.subtitle, 92)) {
      streamItems.push({
        text: ln,
        size: 10,
        bold: false,
        colorRgb: '0.42 0.42 0.40',
        gapAfter: 14
      });
    }
  }

  streamItems.push({
    text: toPdfAscii(`Generated: ${options.generatedAt || new Date().toLocaleString('en-IN')}`),
    size: 9,
    bold: false,
    colorRgb: '0.45 0.45 0.45',
    gapAfter: 18
  });

  for (const section of options.sections) {
    streamItems.push({
      text: toPdfAscii(section.heading),
      size: 12,
      bold: true,
      colorRgb: '0.23 0.29 0.86',
      gapAfter: 16
    });
    for (const rawLine of section.lines) {
      for (const wrapped of wrapLine(rawLine, 94)) {
        streamItems.push({
          text: wrapped,
          size: 9.5,
          bold: false,
          colorRgb: '0.15 0.15 0.14',
          gapAfter: 13
        });
      }
    }
    streamItems.push({
      text: '',
      size: 9,
      bold: false,
      colorRgb: '0 0 0',
      gapAfter: 8
    });
  }

  // Paginate items into PDF content streams
  const pageStreams: string[] = [];
  let currentCommands: string[] = [];
  let y = TOP_Y;

  for (const item of streamItems) {
    if (y - item.gapAfter < BOTTOM_Y) {
      pageStreams.push(currentCommands.join('\n'));
      currentCommands = [];
      y = TOP_Y;
    }
    if (item.text) {
      const fontName = item.bold ? '/F2' : '/F1';
      currentCommands.push(
        `BT ${fontName} ${item.size} Tf ${item.colorRgb} rg ${MARGIN_X} ${y} Td (${escapePdfLiteral(item.text)}) Tj ET`
      );
    }
    y -= item.gapAfter;
  }
  if (currentCommands.length > 0 || pageStreams.length === 0) {
    pageStreams.push(currentCommands.join('\n'));
  }

  // Assemble PDF object table:
  // 1 = Catalog, 2 = Pages, 3 = F1 (Helvetica), 4 = F2 (Helvetica-Bold),
  // 5.. = pairs of (Page obj, Content stream obj)
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let byteLength = 0;

  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    chunks.push(bytes);
    byteLength += bytes.length;
  };

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  const pageObjIds: number[] = [];
  const nextBaseId = 5;
  pageStreams.forEach((_, idx) => {
    pageObjIds.push(nextBaseId + idx * 2);
  });

  const objects: string[] = new Array(nextBaseId + pageStreams.length * 2 - 1).fill('');
  objects[1] = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
  objects[2] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`;
  objects[3] = `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`;
  objects[4] = `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`;

  pageStreams.forEach((streamStr, idx) => {
    const pageId = nextBaseId + idx * 2;
    const contentId = pageId + 1;
    const contentByteLen = encoder.encode(streamStr).length;
    objects[pageId] =
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`;
    objects[contentId] =
      `${contentId} 0 obj\n<< /Length ${contentByteLen} >>\nstream\n${streamStr}\nendstream\nendobj\n`;
  });

  for (let id = 1; id < objects.length; id++) {
    offsets[id] = byteLength;
    pushStr(objects[id]);
  }

  const xrefStart = byteLength;
  pushStr(`xref\n0 ${objects.length}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id < objects.length; id++) {
    const padded = String(offsets[id]).padStart(10, '0');
    pushStr(`${padded} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  );

  const output = new Uint8Array(byteLength);
  let pos = 0;
  for (const chunk of chunks) {
    output.set(chunk, pos);
    pos += chunk.length;
  }
  return output;
}

export function downloadPdfReport(
  filename: string,
  options: {
    title: string;
    subtitle?: string;
    generatedAt?: string;
    sections: PdfSection[];
  }
): Uint8Array {
  const bytes = buildPdfBytes(options);
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
  triggerBlobDownload(blob, filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
  return bytes;
}

// ---------------------------------------------------------------------------
// Shared Calendar .ics Exporter
// ---------------------------------------------------------------------------

function escapeIcsText(val: string): string {
  return String(val || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

export function buildIcsContent(params: {
  uid: string;
  title: string;
  description: string;
  startDateIso: string;
  durationMinutes?: number;
}): string {
  const parsed = new Date(params.startDateIso);
  const start = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const end = new Date(start.getTime() + (params.durationMinutes || 30) * 60_000);
  const formatUtc = (d: Date) =>
    d.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//AIValytics//LeadOS CRM//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(params.uid)}@aivalytics.io`,
    `DTSTAMP:${formatUtc(new Date())}`,
    `DTSTART:${formatUtc(start)}`,
    `DTEND:${formatUtc(end)}`,
    `SUMMARY:${escapeIcsText(params.title)}`,
    `DESCRIPTION:${escapeIcsText(params.description)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  ].join('\r\n');
}

export function downloadIcsEvent(
  filename: string,
  params: {
    uid: string;
    title: string;
    description: string;
    startDateIso: string;
    durationMinutes?: number;
  }
): string {
  const content = buildIcsContent(params);
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  triggerBlobDownload(blob, filename.endsWith('.ics') ? filename : `${filename}.ics`);
  return content;
}
