import { PDFDocument, StandardFonts, rgb, type PDFPage } from 'pdf-lib';
import { formatINRPlain } from '@/lib/money';
import { drawBrandMark } from './brand';
import { formatPdfDate, safePdfText } from './text';
import type { Gym, Invoice, Member, Payment } from '@/types/domain';

export interface ReceiptPdfInput {
  gym: Gym;
  payment: Payment;
  invoice: Invoice | null;
  member: Pick<Member, 'full_name' | 'member_code' | 'phone' | 'email' | 'address'>;
}

const INK = rgb(0.08, 0.09, 0.09);
const MUTED = rgb(0.42, 0.46, 0.46);
const LINE = rgb(0.87, 0.9, 0.9);
const DANGER = rgb(0.8, 0.28, 0.2);

export async function buildReceiptPdf(input: ReceiptPdfInput): Promise<Uint8Array> {
  const { gym, payment, invoice, member } = input;
  const doc = await PDFDocument.create();
  doc.setTitle(`${gym.display_name} receipt ${payment.receipt_no ?? payment.id}`);
  doc.setAuthor(gym.legal_name);
  doc.setSubject('Payment receipt');
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = page.getWidth();
  const margin = 48;

  const drawSafe = (text: string, opts: Parameters<PDFPage['drawText']>[1]) => page.drawText(safePdfText(text), opts);

  page.drawRectangle({ x: 0, y: page.getHeight() - 154, width, height: 154, color: INK });
  await drawBrandMark(doc, page, bold, margin - 2, page.getHeight() - 86, 46, gym.logo_url);
  drawSafe(gym.display_name, { x: margin + 50, y: page.getHeight() - 58, size: 19, font: bold, color: rgb(1, 1, 1) });
  drawSafe(`${gym.address_line1}${gym.address_line2 ? `, ${gym.address_line2}` : ''}`, {
    x: margin + 50, y: page.getHeight() - 76, size: 8.5, font, color: rgb(0.72, 0.75, 0.74),
  });
  drawSafe(`${gym.city}, ${gym.state} ${gym.postal_code} - ${gym.phone} - ${gym.email}`, {
    x: margin + 50, y: page.getHeight() - 90, size: 8.5, font, color: rgb(0.72, 0.75, 0.74),
  });

  drawSafe('PAYMENT RECEIPT', { x: margin, y: page.getHeight() - 204, size: 16, font: bold, color: INK });
  drawSafe(`Receipt number: ${payment.receipt_no ?? '-'}`, { x: margin, y: page.getHeight() - 230, size: 10, font: bold, color: INK });
  drawSafe(`Received on: ${formatPdfDate(payment.received_at)}`, { x: margin, y: page.getHeight() - 248, size: 9, font, color: MUTED });

  page.drawLine({ start: { x: margin, y: page.getHeight() - 276 }, end: { x: width - margin, y: page.getHeight() - 276 }, thickness: 0.8, color: LINE });
  drawSafe('RECEIVED FROM', { x: margin, y: page.getHeight() - 304, size: 7.5, font: bold, color: MUTED });
  drawSafe(member.full_name, { x: margin, y: page.getHeight() - 326, size: 12, font: bold, color: INK });
  drawSafe(`Member ID: ${member.member_code} - ${member.phone}`, { x: margin, y: page.getHeight() - 344, size: 9, font, color: MUTED });
  if (member.email) drawSafe(member.email, { x: margin, y: page.getHeight() - 360, size: 9, font, color: MUTED });

  page.drawRectangle({ x: margin, y: page.getHeight() - 430, width: width - margin * 2, height: 34, color: INK });
  drawSafe('PAYMENT DETAILS', { x: margin + 12, y: page.getHeight() - 418, size: 8, font: bold, color: rgb(1, 1, 1) });
  const labelX = margin + 12;
  const valueX = width - margin - 12;
  const right = (text: string, y: number, size: number, face: typeof font | typeof bold = font) => {
    const safe = safePdfText(text);
    page.drawText(safe, { x: valueX - face.widthOfTextAtSize(safe, size), y, size, font: face, color: INK });
  };
  let y = page.getHeight() - 454;
  const row = (label: string, value: string) => {
    drawSafe(label, { x: labelX, y, size: 9, font, color: MUTED });
    right(value, y, 9);
    y -= 22;
  };
  row('Membership plan', invoice?.plan_name_snapshot ?? payment.membership_plan_name ?? '-');
  if (invoice) row('Invoice', invoice.invoice_no);
  row('Payment method', payment.mode.replaceAll('_', ' ').toUpperCase());
  if (payment.reference) row('Transaction reference', payment.reference);
  row('Payment status', payment.status.toUpperCase());
  page.drawLine({ start: { x: labelX, y: y + 10 }, end: { x: valueX, y: y + 10 }, thickness: 0.8, color: LINE });
  y -= 10;
  drawSafe('Amount received', { x: labelX, y, size: 11, font: bold, color: INK });
  right(`INR ${formatINRPlain(payment.amount_minor)}`, y, 14, bold);
  y -= 30;
  if (invoice) {
    drawSafe('Invoice balance after this payment', { x: labelX, y, size: 9, font, color: MUTED });
    right(`INR ${formatINRPlain(invoice.balance_minor)}`, y, 9);
  }

  if (payment.status === 'reversed') {
    drawSafe(`REVERSED: ${payment.reversal_reason ?? 'Payment reversed by the gym.'}`, {
      x: margin, y: 250, size: 11, font: bold, color: DANGER,
    });
  }
  page.drawLine({ start: { x: margin, y: 82 }, end: { x: width - margin, y: 82 }, thickness: 0.7, color: LINE });
  page.drawText('This receipt records a manual payment made outside the app.', { x: margin, y: 64, size: 8, font, color: MUTED });
  page.drawText('Keep this receipt with your payment records.', { x: margin, y: 50, size: 8, font, color: MUTED });
  return doc.save();
}
