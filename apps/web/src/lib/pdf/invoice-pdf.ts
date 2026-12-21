import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { formatINRPlain } from '@/lib/money';
import { drawBrandMark } from './brand';
import { formatPdfDate, safePdfText } from './text';
import type { Gym, Invoice, Payment } from '@/types/domain';

const INK = rgb(0.08, 0.09, 0.09);
const MUTED = rgb(0.42, 0.46, 0.46);
const LINE = rgb(0.87, 0.9, 0.9);
const BRAND = rgb(0.976, 0.773, 0.255);
const SOFT = rgb(0.95, 0.965, 0.965);
const WHITE = rgb(1, 1, 1);
const DANGER = rgb(0.8, 0.28, 0.2);

function money(minor: number): string {
  return `Rs. ${formatINRPlain(minor)}`;
}

function right(page: PDFPage, text: string, x: number, y: number, font: PDFFont, size: number, color = INK) {
  const safe = safePdfText(text);
  const width = font.widthOfTextAtSize(safe, size);
  page.drawText(safe, { x: x - width, y, size, font, color });
}

function drawSafe(page: PDFPage, text: string, opts: Parameters<PDFPage['drawText']>[1]) {
  page.drawText(safePdfText(text), opts);
}

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = safePdfText(text).split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export interface InvoicePdfInput {
  gym: Gym;
  invoice: Invoice;
  payments: Payment[];
  memberEmail?: string | null;
}

export async function buildInvoicePdf(input: InvoicePdfInput): Promise<Uint8Array> {
  const { gym, invoice } = input;
  const doc = await PDFDocument.create();
  doc.setTitle(`${gym.display_name} ${invoice.invoice_no}`);
  doc.setAuthor(gym.legal_name);
  doc.setSubject('Membership invoice');
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = page.getWidth();
  const margin = 48;
  const contentWidth = width - margin * 2;

  // Header
  page.drawRectangle({ x: 0, y: page.getHeight() - 154, width, height: 154, color: INK });
  await drawBrandMark(doc, page, bold, margin - 2, page.getHeight() - 86, 46, gym.logo_url);
  drawSafe(page, gym.display_name, { x: margin + 50, y: page.getHeight() - 58, size: 19, font: bold, color: WHITE });
  drawSafe(page, `${gym.address_line1}${gym.address_line2 ? `, ${gym.address_line2}` : ''}`, {
    x: margin + 50,
    y: page.getHeight() - 75,
    size: 8.5,
    font,
    color: rgb(0.72, 0.75, 0.74),
  });
  drawSafe(page, `${gym.city}, ${gym.state} ${gym.postal_code} - ${gym.phone} - ${gym.email}`, {
    x: margin + 50,
    y: page.getHeight() - 88,
    size: 8.5,
    font,
    color: rgb(0.72, 0.75, 0.74),
  });

  drawSafe(page, gym.gst_enabled ? 'TAX INVOICE' : 'INVOICE', {
    x: width - margin - 120,
    y: page.getHeight() - 56,
    size: 15,
    font: bold,
    color: BRAND,
  });
  right(page, invoice.invoice_no, width - margin, page.getHeight() - 80, bold, 11, WHITE);
  right(page, `Invoice date: ${formatPdfDate(invoice.invoice_date)}`, width - margin, page.getHeight() - 96, font, 8.5, rgb(0.72, 0.75, 0.74));

  // Billed to / service details
  const sectionTop = page.getHeight() - 190;
  let leftY = sectionTop;
  let rightY = sectionTop;
  drawSafe(page, 'BILLED TO', { x: margin, y: leftY, size: 7.5, font: bold, color: MUTED });
  drawSafe(page, 'MEMBERSHIP', { x: width / 2 + 20, y: rightY, size: 7.5, font: bold, color: MUTED });
  leftY -= 17;
  rightY -= 17;
  drawSafe(page, invoice.member_name_snapshot, { x: margin, y: leftY, size: 12, font: bold, color: INK });
  drawSafe(page, invoice.plan_name_snapshot, { x: width / 2 + 20, y: rightY, size: 12, font: bold, color: INK });
  leftY -= 14;
  rightY -= 14;
  drawSafe(page, invoice.member_phone_snapshot, { x: margin, y: leftY, size: 9, font, color: MUTED });
  drawSafe(page, `Member ID: ${invoice.member_code ?? '-'}`, { x: width / 2 + 20, y: rightY, size: 9, font, color: MUTED });
  leftY -= 13;
  rightY -= 13;
  if (invoice.member_address_snapshot) {
    const lines = wrap(invoice.member_address_snapshot, font, 9, contentWidth / 2 - 30);
    for (const line of lines.slice(0, 3)) {
      drawSafe(page, line, { x: margin, y: leftY, size: 9, font, color: MUTED });
      leftY -= 12;
    }
  }
  drawSafe(page, `Service period: ${formatPdfDate(invoice.service_period_start)} - ${formatPdfDate(invoice.service_period_end)}`, {
    x: width / 2 + 20,
    y: rightY,
    size: 9,
    font,
    color: MUTED,
  });
  rightY -= 13;
  drawSafe(page, `Due date: ${formatPdfDate(invoice.due_date)}`, {
    x: width / 2 + 20,
    y: rightY,
    size: 9,
    font,
    color: MUTED,
  });
  rightY -= 13;
  if (input.memberEmail) {
    drawSafe(page, input.memberEmail, { x: width / 2 + 20, y: rightY, size: 9, font, color: MUTED });
    rightY -= 13;
  }

  // Table
  let y = Math.min(leftY, rightY, page.getHeight() - 268) - 24;
  page.drawRectangle({ x: margin, y: y - 4, width: contentWidth, height: 26, color: INK });
  drawSafe(page, 'DESCRIPTION', { x: margin + 10, y: y + 4, size: 7.5, font: bold, color: WHITE });
  drawSafe(page, 'SERVICE PERIOD', { x: margin + 260, y: y + 4, size: 7.5, font: bold, color: WHITE });
  right(page, 'AMOUNT', width - margin - 10, y + 4, bold, 7.5, WHITE);

  y -= 32;
  drawSafe(page, invoice.plan_name_snapshot, { x: margin + 10, y, size: 10, font: bold, color: INK });
  drawSafe(page, `${formatPdfDate(invoice.service_period_start)} - ${formatPdfDate(invoice.service_period_end)}`, {
    x: margin + 260,
    y,
    size: 9,
    font,
    color: MUTED,
  });
  right(page, money(invoice.taxable_minor + invoice.discount_minor), width - margin - 10, y, font, 9.5, INK);
  y -= 15;
  page.drawText('Gym membership access', { x: margin + 10, y, size: 8.5, font, color: MUTED });
  page.drawLine({ start: { x: margin, y: y - 14 }, end: { x: width - margin, y: y - 14 }, thickness: 0.7, color: LINE });

  // Totals
  y -= 40;
  const totalsX = width - margin - 190;
  const valueX = width - margin;
  const row = (label: string, value: string, isTotal = false) => {
    page.drawText(label, { x: totalsX, y, size: isTotal ? 10 : 9, font: isTotal ? bold : font, color: isTotal ? INK : MUTED });
    right(page, value, valueX, y, isTotal ? bold : font, isTotal ? 11 : 9, INK);
    y -= isTotal ? 22 : 16;
  };
  row('Taxable amount', money(invoice.taxable_minor));
  if (invoice.discount_minor > 0) row('Discount', `- ${money(invoice.discount_minor)}`);
  if (invoice.tax_minor > 0) row(`GST (${(invoice.tax_rate_bps / 100).toFixed(2)}%)`, money(invoice.tax_minor));
  page.drawLine({ start: { x: totalsX, y: y + 8 }, end: { x: valueX, y: y + 8 }, thickness: 0.7, color: LINE });
  y -= 4;
  row('Total', money(invoice.total_minor), true);
  if ((invoice.debit_minor ?? 0) > 0) row('Add-on / debit adjustments', money(invoice.debit_minor ?? 0));
  if ((invoice.credit_minor ?? 0) > 0) row('Credit adjustments', `- ${money(invoice.credit_minor ?? 0)}`);
  if ((invoice.debit_minor ?? 0) > 0 || (invoice.credit_minor ?? 0) > 0) {
    row('Adjusted total', money(invoice.total_minor + (invoice.debit_minor ?? 0) - (invoice.credit_minor ?? 0)), true);
  }
  row('Amount paid', money(invoice.amount_paid_minor));
  page.drawRectangle({ x: totalsX - 8, y: y - 6, width: 198, height: 30, color: SOFT });
  page.drawText('Balance due', { x: totalsX, y: y + 4, size: 9, font: bold, color: INK });
  right(page, money(invoice.balance_minor), valueX, y + 4, bold, 12, invoice.balance_minor > 0 ? DANGER : INK);

  // Payment details (guarded above footer at y = 82)
  let paymentY = y - 48;
  if (paymentY > 106) {
    drawSafe(page, 'PAYMENT DETAILS', { x: margin, y: paymentY, size: 7.5, font: bold, color: MUTED });
    paymentY -= 16;
    const paidPayments = input.payments.filter((payment) => payment.status === 'paid');
    if (paidPayments.length === 0) {
      drawSafe(page, invoice.balance_minor > 0 ? 'Payment pending. Please contact the gym.' : 'No payment recorded.', {
        x: margin,
        y: paymentY,
        size: 9,
        font,
        color: MUTED,
      });
    } else {
      for (const payment of paidPayments.slice(0, 3)) {
        if (paymentY < 104) break;
        const mode = payment.mode.replace('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
        const reference = payment.reference ? ` - Ref ${payment.reference}` : '';
        drawSafe(
          page,
          `${formatPdfDate(payment.received_at)} - ${mode}${reference} - ${money(payment.amount_minor)}`,
          { x: margin, y: paymentY, size: 8.5, font, color: MUTED },
        );
        paymentY -= 13;
      }
    }
    if (invoice.status === 'cancelled' && paymentY > 98) {
      drawSafe(page, `CANCELLED: ${invoice.cancellation_reason ?? 'Invoice cancelled by the gym.'}`, {
        x: margin,
        y: paymentY - 8,
        size: 9,
        font: bold,
        color: DANGER,
      });
    }
  }

  // Footer
  page.drawLine({ start: { x: margin, y: 82 }, end: { x: width - margin, y: 82 }, thickness: 0.7, color: LINE });
  drawSafe(page, 'This is a computer-generated document.', { x: margin, y: 64, size: 7.5, font, color: MUTED });
  if (gym.gst_enabled && gym.gstin) {
    drawSafe(page, `GSTIN: ${gym.gstin}`, { x: margin, y: 52, size: 7.5, font, color: MUTED });
  }
  right(page, `${gym.display_name} - ${gym.phone}`, width - margin, 64, font, 7.5, MUTED);
  right(page, 'Thank you for training with us.', width - margin, 52, font, 7.5, MUTED);

  if (invoice.status === 'cancelled') {
    page.drawText('CANCELLED', {
      x: 120,
      y: 360,
      size: 72,
      font: bold,
      color: DANGER,
      opacity: 0.12,
      rotate: degrees(32),
    });
  }

  return doc.save();
}

export async function downloadPdfBytes(bytes: Uint8Array, filename: string): Promise<void> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
