import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { formatDate } from '@/lib/dates';
import { formatINRPlain } from '@/lib/money';
import { ITEM_KIND_LABEL, PAY_TYPE_LABEL, PAYSLIP_STATUS_LABEL, SALARY_MODE_LABEL, formatDays, isAddition, payrollMonthLabel } from '@/lib/payroll';
import { drawBrandMark } from './brand';
import type { Gym } from '@/types/domain';
import type { PayslipDetail } from '@/types/payroll';

export interface PayslipPdfInput {
  gym: Gym | null;
  payslip: PayslipDetail;
}

const INK = rgb(0.08, 0.09, 0.09);
const MUTED = rgb(0.42, 0.46, 0.46);
const LINE = rgb(0.87, 0.9, 0.9);

/** Standard fonts cannot draw ₹ or other non-Latin-1 characters. */
function pdfSafe(text: string): string {
  return text.replace(/₹/g, 'Rs ').replace(/[–—]/g, '-').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

/** A4 payslip in the same visual style as the receipt PDF (pdf-lib, standard fonts). */
export async function buildPayslipPdf(input: PayslipPdfInput): Promise<Uint8Array> {
  const { gym, payslip: p } = input;
  const doc = await PDFDocument.create();
  const gymName = gym?.display_name ?? 'Gym';
  doc.setTitle(pdfSafe(`${gymName} payslip ${p.staff_code} ${p.month}`));
  doc.setAuthor(pdfSafe(gym?.legal_name ?? gymName));
  doc.setSubject('Salary payslip');
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const width = page.getWidth();
  const height = page.getHeight();
  const margin = 48;
  const text = (value: string, x: number, y: number, size: number, face = font, color = INK) =>
    page.drawText(pdfSafe(value), { x, y, size, font: face, color });
  const right = (value: string, xRight: number, y: number, size: number, face = font, color = INK) => {
    const safe = pdfSafe(value);
    page.drawText(safe, { x: xRight - face.widthOfTextAtSize(safe, size), y, size, font: face, color });
  };

  page.drawRectangle({ x: 0, y: height - 130, width, height: 130, color: INK });
  await drawBrandMark(doc, page, bold, margin - 2, height - 86, 46);
  text(gymName, margin + 50, height - 58, 19, bold, rgb(1, 1, 1));
  if (gym) {
    text(`${gym.address_line1}${gym.address_line2 ? `, ${gym.address_line2}` : ''}`, margin + 50, height - 76, 8.5, font, rgb(0.72, 0.75, 0.74));
    text(`${gym.city}, ${gym.state} ${gym.postal_code} · ${gym.phone}`, margin + 50, height - 90, 8.5, font, rgb(0.72, 0.75, 0.74));
  }

  let y = height - 172;
  text('SALARY PAYSLIP', margin, y, 16, bold);
  right(payrollMonthLabel(p.month), width - margin, y, 12, bold);
  y -= 20;
  text(`Status: ${PAYSLIP_STATUS_LABEL[p.status]}${p.paid_on ? ` · paid on ${formatDate(p.paid_on)}` : ''}`, margin, y, 9, font, MUTED);
  y -= 26;
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.8, color: LINE });
  y -= 22;
  text('EMPLOYEE', margin, y, 7.5, bold, MUTED);
  text('PAY', width / 2, y, 7.5, bold, MUTED);
  y -= 18;
  text(p.staff_name, margin, y, 12, bold);
  text(`${PAY_TYPE_LABEL[p.pay_type]}: INR ${formatINRPlain(p.salary_amount_minor)}${p.pay_type === 'per_day' ? ' / day' : ' / month'}`, width / 2, y, 10, bold);
  y -= 16;
  text(`Staff ID: ${p.staff_code}${p.designation ? ` · ${p.designation}` : ''}`, margin, y, 9, font, MUTED);
  text(`Paid leave allowance: ${p.paid_leave_allowance} day(s) a month`, width / 2, y, 9, font, MUTED);
  y -= 30;

  // Attendance summary
  page.drawRectangle({ x: margin, y: y - 8, width: width - margin * 2, height: 26, color: INK });
  text('ATTENDANCE', margin + 12, y + 1, 8, bold, rgb(1, 1, 1));
  y -= 30;
  const attendance: Array<[string, string]> = [
    ['Working days in month', String(p.working_days)],
    ['Days present (half days count 0.5)', formatDays(p.present_days)],
    ['Half days', String(p.half_days)],
    ['Leave / absent', `${p.leave_days} / ${p.absent_days}`],
    ['Late marks', String(p.late_count)],
    ['Paid leave applied', formatDays(p.paid_leave_applied)],
  ];
  if (p.comp_off_days > 0) attendance.push(['Paid days off (comp off)', String(p.comp_off_days)]);
  if (p.not_joined_days > 0) attendance.push(['Days before joining', String(p.not_joined_days)]);
  for (let index = 0; index < attendance.length; index += 2) {
    const [l1, v1] = attendance[index]!;
    text(l1, margin + 12, y, 9, font, MUTED);
    right(v1, width / 2 - 16, y, 9);
    const second = attendance[index + 1];
    if (second) {
      text(second[0], width / 2 + 4, y, 9, font, MUTED);
      right(second[1], width - margin - 12, y, 9);
    }
    y -= 18;
  }
  text('Payable days', margin + 12, y, 10, bold);
  right(formatDays(p.payable_days) + (p.payable_days_override !== null ? ' (adjusted)' : ''), width / 2 - 16, y, 10, bold);
  y -= 30;

  // Earnings and deductions
  page.drawRectangle({ x: margin, y: y - 8, width: width - margin * 2, height: 26, color: INK });
  text('EARNINGS AND DEDUCTIONS', margin + 12, y + 1, 8, bold, rgb(1, 1, 1));
  right('AMOUNT (INR)', width - margin - 12, y + 1, 8, bold, rgb(1, 1, 1));
  y -= 30;
  const row = (label: string, amount: string, face = font) => {
    text(label.length > 70 ? `${label.slice(0, 67)}...` : label, margin + 12, y, 9.5, face);
    right(amount, width - margin - 12, y, 9.5, face);
    y -= 18;
  };
  row(p.pay_type === 'monthly'
    ? `Salary for ${formatDays(p.payable_days)} of ${p.working_days} working days`
    : `${formatDays(p.payable_days)} days x INR ${formatINRPlain(p.salary_amount_minor)}`, formatINRPlain(p.gross_minor));
  for (const item of p.items.filter((i) => isAddition(i.kind))) row(`${ITEM_KIND_LABEL[item.kind]}: ${item.label}`, formatINRPlain(item.amount_minor));
  for (const item of p.items.filter((i) => !isAddition(i.kind))) row(`${ITEM_KIND_LABEL[item.kind]}: ${item.label}`, `-${formatINRPlain(item.amount_minor)}`);
  page.drawLine({ start: { x: margin + 12, y: y + 8 }, end: { x: width - margin - 12, y: y + 8 }, thickness: 0.8, color: LINE });
  y -= 8;
  text('Net pay', margin + 12, y, 12, bold);
  right(`INR ${formatINRPlain(p.net_minor)}`, width - margin - 12, y, 14, bold);
  y -= 30;
  if (p.status === 'paid') {
    text(`Paid by ${p.payment_mode ? SALARY_MODE_LABEL[p.payment_mode] : '—'} on ${formatDate(p.paid_on)}${p.payment_reference ? ` · Ref ${p.payment_reference}` : ''}`,
      margin + 12, y, 9, font, MUTED);
  }

  page.drawLine({ start: { x: margin, y: 82 }, end: { x: width - margin, y: 82 }, thickness: 0.7, color: LINE });
  text('Calculated from recorded attendance. Monthly pay = salary x payable days / working days, rounded to the rupee.', margin, 64, 7.5, font, MUTED);
  text('This is a computer-generated payslip.', margin, 50, 7.5, font, MUTED);
  return doc.save();
}
