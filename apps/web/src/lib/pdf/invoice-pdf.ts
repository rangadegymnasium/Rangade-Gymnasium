import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { formatDate } from '@/lib/dates';
import { formatINRPlain } from '@/lib/money';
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
  const width = font.widthOfTextAtSize(text, size);
  page.drawText(text, { x: x - width, y, size, font, color });
}

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/);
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
  page.drawRectangle({ x: margin, y: page.getHeight() - 78, width: 38, height: 38, color: BRAND });
  page.drawText('R', { x: margin + 11, y: page.getHeight() - 68, size: 24, font: bold, color: INK });
  page.drawText(gym.display_name, { x: margin + 50, y: page.getHeight() - 58, size: 19, font: bold, color: WHITE });
  page.drawText(`${gym.address_line1}${gym.address_line2 ? `, ${gym.address_line2}` : ''}`, {
    x: margin + 50,
    y: page.getHeight() - 75,
    size: 8.5,
    font,
    color: rgb(0.72, 0.75, 0.74),
  });
  page.drawText(`${gym.city}, ${gym.state} ${gym.postal_code} · ${gym.phone} · ${gym.email}`, {
    x: margin + 50,
    y: page.getHeight() - 88,
    size: 8.5,
    font,
    color: rgb(0.72, 0.75, 0.74),
  });

  page.drawText(gym.gst_enabled ? 'TAX INVOICE' : 'INVOICE', {
    x: width - margin - 120,
    y: page.getHeight() - 56,
    size: 15,
    font: bold,
    color: BRAND,
  });
  right(page, invoice.invoice_no, width - margin, page.getHeight() - 80, bold, 11, WHITE);
  right(page, `Invoice date: ${formatDate(invoice.invoice_date)}`, width - margin, page.getHeight() - 96, font, 8.5, rgb(0.72, 0.75, 0.74));

  // Billed to / service details
  let y = page.getHeight() - 190;
  page.drawText('BILLED TO', { x: margin, y, size: 7.5, font: bold, color: MUTED });
  page.drawText('MEMBERSHIP', { x: width / 2 + 20, y, size: 7.5, font: bold, color: MUTED });
  y -= 17;
  page.drawText(invoice.member_name_snapshot, { x: margin, y, size: 12, font: bold, color: INK });
  page.drawText(invoice.plan_name_snapshot, { x: width / 2 + 20, y, size: 12, font: bold, color: INK });
  y -= 14;
  page.drawText(invoice.member_phone_snapshot, { x: margin, y, size: 9, font, color: MUTED });
  page.drawText(`Member ID: ${invoice.member_code ?? '—'}`, { x: width / 2 + 20, y, size: 9, font, color: MUTED });
  y -= 13;
  if (invoice.member_address_snapshot) {
    const lines = wrap(invoice.member_address_snapshot, font, 9, contentWidth / 2 - 30);
    for (const line of lines.slice(0, 2)) {
      page.drawText(line, { x: margin, y, size: 9, font, color: MUTED });
      y -= 12;
    }
  }
  page.drawText(`Service period: ${formatDate(invoice.service_period_start)} – ${formatDate(invoice.service_period_end)}`, {
    x: width / 2 + 20,
    y: page.getHeight() - 234,
    size: 9,
    font,
    color: MUTED,
  });
  page.drawText(`Due date: ${formatDate(invoice.due_date)}`, {
    x: width / 2 + 20,
    y: page.getHeight() - 247,
    size: 9,
    font,
    color: MUTED,
  });
  if (input.memberEmail) {
    page.drawText(input.memberEmail, { x: width / 2 + 20, y: page.getHeight() - 260, size: 9, font, color: MUTED });
  }

  // Table
  y = page.getHeight() - 292;
  page.drawRectangle({ x: margin, y: y - 4, width: contentWidth, height: 26, color: INK });
  page.drawText('DESCRIPTION', { x: margin + 10, y: y + 4, size: 7.5, font: bold, color: WHITE });
  page.drawText('SERVICE PERIOD', { x: margin + 260, y: y + 4, size: 7.5, font: bold, color: WHITE });
  right(page, 'AMOUNT', width - margin - 10, y + 4, bold, 7.5, WHITE);

  y -= 32;
  page.drawText(invoice.plan_name_snapshot, { x: margin + 10, y, size: 10, font: bold, color: INK });
  page.drawText(`${formatDate(invoice.service_period_start)} – ${formatDate(invoice.service_period_end)}`, {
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
  row('Amount paid', money(invoice.amount_paid_minor));
  page.drawRectangle({ x: totalsX - 8, y: y - 6, width: 198, height: 30, color: SOFT });
  page.drawText('Balance due', { x: totalsX, y: y + 4, size: 9, font: bold, color: INK });
  right(page, money(invoice.balance_minor), valueX, y + 4, bold, 12, invoice.balance_minor > 0 ? DANGER : INK);

  // Payment details
  let paymentY = y - 48;
  page.drawText('PAYMENT DETAILS', { x: margin, y: paymentY, size: 7.5, font: bold, color: MUTED });
  paymentY -= 16;
  const paidPayments = input.payments.filter((payment) => payment.status === 'paid');
  if (paidPayments.length === 0) {
    page.drawText(invoice.balance_minor > 0 ? 'Payment pending. Please contact the gym.' : 'No payment recorded.', {
      x: margin,
      y: paymentY,
      size: 9,
      font,
      color: MUTED,
    });
  } else {
    for (const payment of paidPayments.slice(0, 3)) {
      const mode = payment.mode.replace('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
      const reference = payment.reference ? ` · Ref ${payment.reference}` : '';
      page.drawText(
        `${formatDate(payment.received_at)} · ${mode}${reference} · ${money(payment.amount_minor)}`,
        { x: margin, y: paymentY, size: 8.5, font, color: MUTED },
      );
      paymentY -= 13;
    }
  }
  if (invoice.status === 'cancelled') {
    page.drawText(`CANCELLED: ${invoice.cancellation_reason ?? 'Invoice cancelled by the gym.'}`, {
      x: margin,
      y: paymentY - 8,
      size: 9,
      font: bold,
      color: DANGER,
    });
  }

  // Footer
  page.drawLine({ start: { x: margin, y: 82 }, end: { x: width - margin, y: 82 }, thickness: 0.7, color: LINE });
  page.drawText('This is a computer-generated document.', { x: margin, y: 64, size: 7.5, font, color: MUTED });
  if (gym.gst_enabled && gym.gstin) {
    page.drawText(`GSTIN: ${gym.gstin}`, { x: margin, y: 52, size: 7.5, font, color: MUTED });
  }
  right(page, `${gym.display_name} · ${gym.phone}`, width - margin, 64, font, 7.5, MUTED);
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
