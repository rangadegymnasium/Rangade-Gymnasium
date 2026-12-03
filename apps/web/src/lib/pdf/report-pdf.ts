import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';
import { formatINRPlain } from '@/lib/money';
import type { ReportResult } from '@/types/domain';

const PAGE_WIDTH = 842;
const PAGE_HEIGHT = 595;
const MARGIN = 32;
const DARK = rgb(0.08, 0.09, 0.09);
const MUTED = rgb(0.42, 0.46, 0.46);
const LINE = rgb(0.86, 0.89, 0.89);
const ACCENT = rgb(0.976, 0.773, 0.255);

function safeText(value: unknown): string {
  return String(value ?? '—')
    .replaceAll('₹', 'Rs. ')
    .replaceAll('–', '-')
    .replaceAll('—', '-')
    .replaceAll('·', '-')
    .replace(/[^\x20-\x7E]/g, '');
}

function valueFor(result: ReportResult, key: string, value: unknown): string {
  const column = result.columns.find((item) => item.key === key);
  if (value == null || value === '') return '—';
  if (column?.format === 'money') return `Rs. ${formatINRPlain(Number(value))}`;
  return safeText(value);
}

export async function buildReportPdf(result: ReportResult): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(result.title);
  pdf.setSubject('Rangade Gymnasium report');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const columnCount = Math.max(1, result.columns.length);
  const columnWidth = (PAGE_WIDTH - MARGIN * 2) / columnCount;
  const bodySize = Math.max(5.5, Math.min(8, 8 - Math.max(0, columnCount - 7) * 0.35));
  const rowHeight = 17;
  let pageNumber = 0;
  let page!: PDFPage;
  let y = PAGE_HEIGHT - MARGIN;

  const addPage = () => {
    pageNumber += 1;
    page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    y = PAGE_HEIGHT - MARGIN;
    page.drawRectangle({ x: 0, y: PAGE_HEIGHT - 6, width: PAGE_WIDTH, height: 6, color: ACCENT });
    page.drawText(result.title, { x: MARGIN, y: y - 14, size: 15, font: bold, color: DARK });
    page.drawText(`Generated ${safeText(result.generated_at)}`, { x: MARGIN, y: y - 29, size: 7, font, color: MUTED });
    y -= 43;

    page.drawRectangle({ x: MARGIN, y: y - 7, width: PAGE_WIDTH - MARGIN * 2, height: rowHeight, color: DARK });
    result.columns.forEach((column, index) => {
      page.drawText(safeText(column.label).slice(0, Math.floor(columnWidth / (bodySize * 0.55))), {
        x: MARGIN + index * columnWidth + 4,
        y: y - 1,
        size: bodySize,
        font: bold,
        color: rgb(1, 1, 1),
      });
    });
    y -= rowHeight;
  };

  const drawFooter = () => {
    page.drawLine({ start: { x: MARGIN, y: 26 }, end: { x: PAGE_WIDTH - MARGIN, y: 26 }, thickness: 0.6, color: LINE });
    page.drawText(`Rangade Gymnasium  |  Page ${pageNumber}`, { x: MARGIN, y: 14, size: 7, font, color: MUTED });
  };

  addPage();
  for (const row of result.rows) {
    if (y < 42) {
      drawFooter();
      addPage();
    }
    page.drawLine({ start: { x: MARGIN, y: y - 7 }, end: { x: PAGE_WIDTH - MARGIN, y: y - 7 }, thickness: 0.35, color: LINE });
    result.columns.forEach((column, index) => {
      const widthCharacters = Math.max(5, Math.floor((columnWidth - 8) / (bodySize * 0.52)));
      const value = valueFor(result, column.key, row[column.key]);
      page.drawText(value.length > widthCharacters ? `${value.slice(0, widthCharacters - 3)}...` : value, {
        x: MARGIN + index * columnWidth + 4,
        y,
        size: bodySize,
        font,
        color: DARK,
      });
    });
    y -= rowHeight;
  }
  drawFooter();
  return pdf.save();
}
