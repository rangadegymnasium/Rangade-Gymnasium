import { ApiError } from '@/lib/api/errors';
import type { ImportsApi } from '@/lib/api/modules/imports';
import { financialYearFor, gymToday } from '@/lib/dates';
import { normaliseImportDate, parseImportAmount, IMPORT_CHUNK_SIZE } from '@/lib/imports/csv';
import { computeMembershipEndDate } from '@/lib/membership';
import { computeInvoiceTotals, formatINR } from '@/lib/money';
import { normaliseIndianPhone } from '@/lib/phone';
import type { Invoice, Member, Membership, PaymentMode, PreferredChannel } from '@/types/domain';
import type { ImportBatch, ImportKind, ImportRow, ImportRowResult } from '@/types/imports';
import { addAudit, commit, currentProfile, db, newId, nowIso, permissionsFor } from './helpers';
import type { DemoDb, DemoProfile } from './types';

/**
 * Demo mirror of section 10_4_imports. The database is the authority in
 * production; this keeps demo mode and e2e working with the same rules
 * (matching, duplicates, all-or-nothing commit, original invoice numbers,
 * no messages, undo only when nothing depends on the batch).
 */

interface StoredBatch extends Omit<ImportBatch, 'can_undo' | 'undo_blocker' | 'created_by_name' | 'undone_by_name'> {
  gym_id: string;
  inserted_ids: string[];
}

type ImportDb = DemoDb & { import_batches?: StoredBatch[] };
type Flags = { source?: 'app' | 'import'; import_batch_id?: string | null; legacy_member_code?: string | null; legacy_paid_minor?: number | null };

const KINDS: ImportKind[] = ['members', 'memberships', 'invoices', 'payments'];

function flags<T>(value: T): T & Flags {
  return value as T & Flags;
}

function requireImport(database: DemoDb): DemoProfile {
  const profile = currentProfile(database);
  const flag = (permissionsFor(profile) as unknown as Record<string, boolean | undefined>).import_data;
  const allowed = profile.role === 'admin' ? flag !== false : profile.role === 'staff' ? flag === true : false;
  if (!allowed) throw new ApiError('FORBIDDEN', 'You do not have permission to import data.');
  return profile;
}

function text(row: ImportRow, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) return null;
  const trimmed = String(value).replace(/ /g, ' ').trim();
  return trimmed === '' ? null : trimmed;
}

function phone(value: string | null): string | null {
  if (!value) return null;
  const result = normaliseIndianPhone(value);
  return result.valid ? result.e164 : null;
}

function bool(value: string | null): boolean | null {
  if (!value) return false;
  const v = value.toLowerCase();
  if (['yes', 'y', 'true', '1', 'agreed', 'opted in', 'on'].includes(v)) return true;
  if (['no', 'n', 'false', '0', 'off', 'opted out'].includes(v)) return false;
  return null;
}

function ddmmyyyy(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
}

function result(row: number, errors: string[], warnings: string[], match: Record<string, unknown> | null, action: 'insert' | 'skip'): ImportRowResult {
  return { row, ok: errors.length === 0, errors, warnings, match, action: errors.length > 0 ? 'error' : action };
}

function resolveMember(database: DemoDb, row: ImportRow): { member?: Member; error?: string } {
  const id = text(row, 'member_id');
  if (id) {
    const member = database.members.find((m) => m.id === id);
    return member ? { member } : { error: 'Member not found.' };
  }
  const code = text(row, 'member_code')?.toUpperCase() ?? null;
  const phoneRaw = text(row, 'phone');
  if (!code && !phoneRaw) return { error: 'Give the member code or mobile number of an existing member.' };
  let byCode: Member | undefined;
  if (code) {
    byCode = database.members.find((m) => m.member_code.toUpperCase() === code)
      ?? database.members.find((m) => flags(m).legacy_member_code?.toUpperCase() === code);
    if (!byCode) return { error: `No member with code ${code}. Import members first.` };
  }
  if (phoneRaw) {
    const e164 = phone(phoneRaw);
    if (!e164) return { error: `Mobile number "${phoneRaw}" is not a valid Indian mobile number.` };
    const byPhone = database.members.filter((m) => m.phone === e164 && !m.merged_into_member_id);
    if (byCode && byPhone[0] && byPhone[0].id !== byCode.id && byCode.phone !== e164) {
      return { error: `Member code ${code} and mobile number belong to different members.` };
    }
    if (!byCode) {
      if (byPhone.length === 0) return { error: `No member with mobile number ${e164}. Import members first.` };
      if (byPhone.length > 1) return { error: 'Several members share this mobile number. Add the member code.' };
      byCode = byPhone[0];
    }
  }
  if (byCode?.merged_into_member_id) return { error: `Member ${byCode.member_code} was merged into another record. Use the kept record.` };
  return { member: byCode };
}

function resolveMembership(database: DemoDb, member: Member, row: ImportRow, date: string | null): { membership?: Membership; error?: string } {
  const own = database.memberships.filter((m) => m.member_id === member.id);
  const id = text(row, 'membership_id');
  if (id) {
    const membership = own.find((m) => m.id === id);
    return membership ? { membership } : { error: 'Membership not found for this member.' };
  }
  const startText = text(row, 'membership_start_date');
  if (startText) {
    const start = normaliseImportDate(startText);
    if (!start) return { error: `Membership start date "${startText}" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).` };
    const membership = own.find((m) => m.start_date === start && m.status !== 'cancelled') ?? own.find((m) => m.start_date === start);
    return membership ? { membership } : { error: `This member has no membership starting ${ddmmyyyy(start)}. Import memberships first.` };
  }
  const live = own.filter((m) => m.status !== 'cancelled');
  if (live.length === 0) return { error: 'This member has no membership yet. Import memberships first.' };
  if (live.length === 1) return { membership: live[0] };
  const covering = date ? live.filter((m) => m.start_date <= date && m.end_date >= date).sort((a, b) => b.start_date.localeCompare(a.start_date))[0] : undefined;
  return covering ? { membership: covering } : { error: 'This member has several memberships. Add membership_start_date to choose one.' };
}

interface ProcessOutput {
  results: ImportRowResult[];
  ids: string[];
  inserted: number;
  skipped: number;
  errorRows: number;
}

function process(database: DemoDb, profile: DemoProfile, kind: ImportKind, rows: ImportRow[], batchId: string | null): ProcessOutput {
  const out: ProcessOutput = { results: [], ids: [], inserted: 0, skipped: 0, errorRows: 0 };
  const today = gymToday();
  const seen = new Map<string, number>();
  const ranges: Array<{ memberId: string; start: string; end: string; row: number }> = [];
  const remaining = new Map<string, number>();
  const touchedMembers = new Set<string>();

  rows.forEach((row, index) => {
    const rowNo = Number.isInteger(row.row) ? row.row : index + 1;
    const errors: string[] = [];
    const warnings: string[] = [];
    let match: Record<string, unknown> | null = null;
    let action: 'insert' | 'skip' = 'insert';
    const dateField = (key: string, label: string, required = false): string | null => {
      const raw = text(row, key);
      if (!raw) {
        if (required) errors.push(`${label} is required.`);
        return null;
      }
      const iso = normaliseImportDate(raw);
      if (!iso) errors.push(`${label} "${raw}" is not a valid date (use dd/mm/yyyy or yyyy-mm-dd).`);
      return iso;
    };
    const amountField = (key: string, label: string, required = false): number | null => {
      const raw = text(row, key);
      if (!raw) {
        if (required) errors.push(`${label} is required.`);
        return null;
      }
      const minor = parseImportAmount(raw);
      if (minor === null) errors.push(`${label} "${raw}" is not a valid amount.`);
      return minor;
    };

    if (kind === 'members') {
      const name = text(row, 'full_name');
      if (!name || name.length < 2) errors.push('Full name is required.');
      const phoneRaw = text(row, 'phone');
      const e164 = phone(phoneRaw);
      if (!phoneRaw) errors.push('Mobile number is required.');
      else if (!e164) errors.push(`Mobile number "${phoneRaw}" is not a valid Indian mobile number.`);
      const email = text(row, 'email')?.toLowerCase() ?? null;
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.push(`Email "${email}" is not valid.`);
      const dob = dateField('date_of_birth', 'Date of birth');
      if (dob && dob > today) errors.push('Date of birth cannot be in the future.');
      let joined = dateField('joined_on', 'Joined date');
      if (joined && joined > today) errors.push('Joined date cannot be in the future.');
      if (!text(row, 'joined_on')) {
        joined = today;
        warnings.push('Joined date missing: today will be used.');
      }
      const emName = text(row, 'emergency_contact_name');
      const emRaw = text(row, 'emergency_contact_phone');
      const emPhone = phone(emRaw);
      if (emRaw && !emPhone) errors.push(`Emergency contact number "${emRaw}" is not a valid Indian mobile number.`);
      if (!emName || !emRaw) warnings.push('Emergency contact missing: recorded as "Not provided". Update the member later.');
      const channel = (text(row, 'preferred_channel') ?? 'whatsapp').toLowerCase();
      if (!['whatsapp', 'email', 'sms', 'none'].includes(channel)) errors.push(`Preferred channel "${channel}" must be whatsapp, email, sms or none.`);
      const consent = ['whatsapp_consent', 'email_consent', 'service_updates_consent', 'payment_reminders_consent'].map((key) => bool(text(row, key)));
      if (consent.some((value) => value === null)) errors.push('Consent columns must be yes or no (blank means no).');
      else if (consent.some(Boolean)) warnings.push('Consent marked yes: import this only if the member actually agreed.');
      const code = text(row, 'member_code')?.toUpperCase() ?? null;
      for (const [key, label] of [[e164 ? `p:${e164}` : null, 'mobile number'], [code ? `c:${code}` : null, 'member code']] as const) {
        if (!key) continue;
        if (seen.has(key)) errors.push(`Same ${label} as row ${seen.get(key)} in this file.`);
        else seen.set(key, rowNo);
      }
      const byPhone = e164 ? database.members.find((m) => m.phone === e164 && !m.merged_into_member_id) : undefined;
      const byCode = code ? database.members.find((m) => m.member_code.toUpperCase() === code || flags(m).legacy_member_code?.toUpperCase() === code) : undefined;
      if (byPhone && byCode && byPhone.id !== byCode.id) {
        errors.push(`Mobile number matches ${byPhone.member_code} but member code matches ${byCode.member_code}. Fix the row.`);
      } else if (byPhone || byCode) {
        const existing = (byCode ?? byPhone)!;
        action = 'skip';
        match = { member_id: existing.id, member_code: existing.member_code, member_name: existing.full_name, by: byCode ? 'member_code' : 'phone' };
        warnings.push(`Already in the app as ${existing.member_code} (${existing.full_name}, matched by ${byCode ? 'member code' : 'mobile number'}). This row will be skipped.`);
      }
      const prefix = database.gym.settings.member_id_prefix || 'RG';
      const appFormat = code ? new RegExp(`^${prefix.toUpperCase().replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}-(\\d{4})-(\\d{4,9})$`).exec(code) : null;
      if (errors.length === 0 && action === 'insert' && code && !batchId) {
        warnings.push(appFormat ? `Member code ${code} will be kept.` : `Legacy code ${code} does not fit the app format; a new member code will be issued and ${code} kept as the legacy code.`);
      }
      if (errors.length === 0 && action === 'insert' && batchId) {
        let memberCode: string;
        if (appFormat) {
          memberCode = code!;
          if (Number(appFormat[1]) === database.counters.member_year) {
            database.counters.member_sequence = Math.max(database.counters.member_sequence, Number(appFormat[2]));
          }
        } else {
          const year = Number(today.slice(0, 4));
          if (database.counters.member_year !== year) {
            database.counters.member_year = year;
            database.counters.member_sequence = 0;
          }
          do {
            database.counters.member_sequence += 1;
            memberCode = `${prefix}-${year}-${String(database.counters.member_sequence).padStart(4, '0')}`;
          } while (database.members.some((m) => m.member_code.toUpperCase() === memberCode.toUpperCase()));
        }
        const timestamp = nowIso();
        const member: Member & Flags = {
          id: newId(), gym_id: database.gym.id, member_code: memberCode, auth_user_id: null, full_name: name!, phone: e164!,
          email, date_of_birth: dob, address: text(row, 'address'), emergency_contact_name: emName ?? 'Not provided',
          emergency_contact_phone: emPhone ?? '', joined_on: joined!, photo_url: null, preferred_channel: channel as PreferredChannel,
          status: 'enquiry', notes: text(row, 'notes'), deactivated_at: null, merged_into_member_id: null,
          created_at: timestamp, updated_at: timestamp, consent_wording_version: 'legacy-import-v1',
          source: 'import', import_batch_id: batchId, legacy_member_code: appFormat ? null : code,
        };
        database.members.push(member);
        const [wa, mail, svc, pay] = consent as boolean[];
        database.preferences.push({
          member_id: member.id, whatsapp_enabled: wa!, email_enabled: Boolean(mail && email), service_updates: svc!,
          payment_reminders: pay!, rejoining_marketing: false, paused_until: null, pause_reason: null,
        });
        for (const [purpose, channelName, choice] of [
          ['notification_channel', 'whatsapp', wa], ['notification_channel', 'email', Boolean(mail && email)],
          ['service_updates', 'all', svc], ['payment_reminders', 'all', pay], ['rejoining_marketing', 'all', false],
        ] as const) {
          database.consent_records.push({ id: newId(), gym_id: database.gym.id, subject_id: member.id, purpose, channel: channelName, choice: Boolean(choice), wording_version: 'legacy-import-v1', captured_at: timestamp, source: 'legacy_import' });
        }
        addAudit(database, 'member.imported', 'member', member.id, { context: { batch_id: batchId, member_code: memberCode, legacy_member_code: member.legacy_member_code }, profile });
        out.ids.push(member.id);
        match = { member_id: member.id, member_code: memberCode, member_name: member.full_name };
      }
    } else {
      const ref = resolveMember(database, row);
      if (ref.error) errors.push(ref.error);
      const member = ref.member;
      if (member) match = { member_id: member.id, member_code: member.member_code, member_name: member.full_name, status: member.status };

      if (kind === 'memberships') {
        if (member?.status === 'cancelled') errors.push(`Member ${member.member_code} is deactivated.`);
        const planText = text(row, 'plan_id') ?? text(row, 'plan');
        const plan = planText ? database.plans.find((p) => p.id === planText || p.name.trim().toLowerCase() === planText.toLowerCase()) : undefined;
        if (!planText) errors.push('Plan is required (plan name or plan id).');
        else if (!plan) errors.push(`Unknown plan "${planText}". Create it under Plans first or use an existing plan name.`);
        else if (!plan.is_active) warnings.push(`Plan "${plan.name}" is inactive; the membership is still imported.`);
        const start = dateField('start_date', 'Start date', true);
        let end = dateField('end_date', 'End date');
        if (!text(row, 'end_date') && start && plan) {
          end = computeMembershipEndDate(start, plan);
          warnings.push(`End date calculated from the plan: ${ddmmyyyy(end)}.`);
        }
        if (start && end && end < start) errors.push('End date is before the start date.');
        let due = dateField('due_date', 'Due date');
        if (due && start && end && (due < start || due > end)) errors.push('Due date must fall within the membership period.');
        due = due ?? start;
        const price = amountField('price', 'Price') ?? plan?.price_minor ?? null;
        if (price !== null && price <= 0) errors.push('Price must be more than zero.');
        const discount = amountField('discount', 'Discount') ?? 0;
        if (price !== null && discount >= price) errors.push('Discount must be less than the price.');
        const totals = plan && price && discount < price
          ? computeInvoiceTotals({ priceMinor: price, discountMinor: discount, taxRateBps: plan.tax_rate_bps, taxInclusive: plan.tax_inclusive })
          : null;
        const paid = amountField('paid', 'Paid');
        if (paid !== null && totals && paid > totals.totalMinor) errors.push(`Paid ${formatINR(paid)} is more than the total ${formatINR(totals.totalMinor)}.`);
        else if (paid !== null && totals && paid < totals.totalMinor) warnings.push(`Paid ${formatINR(paid)} of ${formatINR(totals.totalMinor)}: import the invoice and payments to track the balance due.`);
        if (member && start && end && end >= start) {
          const clash = ranges.find((r) => r.memberId === member.id && r.start <= end! && r.end >= start);
          if (clash) errors.push(`Overlaps the membership in row ${clash.row} of this file.`);
          ranges.push({ memberId: member.id, start, end, row: rowNo });
          const existing = database.memberships.find((m) => m.member_id === member.id && m.status !== 'cancelled' && m.start_date <= end! && m.end_date >= start);
          if (existing) {
            if (existing.start_date === start && existing.end_date === end && existing.plan_id === plan?.id) {
              action = 'skip';
              match = { ...match, membership_id: existing.id };
              warnings.push('This membership is already in the app. This row will be skipped.');
            } else {
              errors.push(`Overlaps the existing ${existing.plan_name} membership (${ddmmyyyy(existing.start_date)} to ${ddmmyyyy(existing.end_date)}).`);
            }
          }
        }
        if (errors.length === 0 && action === 'insert' && batchId && member && plan && start && end && totals) {
          const membership: Membership & Flags = {
            id: newId(), gym_id: database.gym.id, member_id: member.id, plan_id: plan.id, plan_name: plan.name,
            start_date: start, end_date: end, due_date: due!, price_minor: price!, discount_minor: totals.discountMinor,
            tax_minor: totals.taxMinor, total_minor: totals.totalMinor, status: start > today ? 'upcoming' : 'active',
            freeze_start: null, freeze_end: null, extension_days: 0, grace_days: plan.grace_days, renewed_from_id: null,
            notes: text(row, 'notes'), created_at: nowIso(), updated_at: nowIso(), member_name: member.full_name,
            member_code: member.member_code, invoice: null, paid_minor: 0, outstanding_minor: 0, days_remaining: null,
            effective_status: 'active', source: 'import', import_batch_id: batchId, legacy_paid_minor: paid,
          };
          database.memberships.push(membership);
          touchedMembers.add(member.id);
          addAudit(database, 'membership.imported', 'membership', membership.id, { context: { batch_id: batchId, member_id: member.id, start_date: start, end_date: end, total_minor: membership.total_minor }, profile });
          out.ids.push(membership.id);
          match = { ...match, membership_id: membership.id };
        }
      } else if (kind === 'invoices') {
        const number = text(row, 'invoice_no');
        if (!number) errors.push('Invoice number is required.');
        const date = dateField('invoice_date', 'Invoice date', true);
        if (date && date > today) errors.push('Invoice date cannot be in the future.');
        let membership: Membership | undefined;
        if (member) {
          const ms = resolveMembership(database, member, row, date);
          if (ms.error) errors.push(ms.error);
          membership = ms.membership;
          if (membership) {
            match = { ...match, membership_id: membership.id, plan_name: membership.plan_name };
            if (membership.status === 'cancelled') errors.push('The linked membership is cancelled.');
          }
        }
        const statusText = (text(row, 'status') ?? 'issued').toLowerCase();
        const cancelled = ['cancelled', 'canceled', 'void'].includes(statusText);
        if (!cancelled && !['issued', 'finalised', 'finalized', 'final', 'paid', 'unpaid', 'partially paid', 'part paid'].includes(statusText)) {
          errors.push(`Status "${statusText}" must be issued or cancelled.`);
        }
        const total = amountField('total', 'Total', true);
        if (total !== null && total <= 0) errors.push('Total must be more than zero.');
        const tax = amountField('tax', 'Tax') ?? 0;
        const discount = amountField('discount', 'Discount') ?? 0;
        let taxable = amountField('taxable', 'Taxable value');
        if (total !== null && total > 0) {
          taxable = taxable ?? total - tax;
          if (taxable + tax !== total) errors.push(`Taxable ${formatINR(taxable)} plus tax ${formatINR(tax)} must equal the total ${formatINR(total)}.`);
          else if (taxable <= 0) errors.push('Taxable value must be more than zero.');
        }
        const due = dateField('due_date', 'Due date') ?? date;
        const prefix = database.gym.invoice_prefix.toUpperCase();
        const appFormat = number ? new RegExp(`^${prefix}/(\\d{2}-\\d{2})/(\\d{1,9})$`).exec(number.toUpperCase()) : null;
        if (number) {
          const key = number.toUpperCase();
          if (seen.has(key)) errors.push(`Same invoice number as row ${seen.get(key)} in this file.`);
          else seen.set(key, rowNo);
          const existing = database.invoices.find((invoice) => invoice.invoice_no.toUpperCase() === key);
          if (existing) {
            if (flags(existing).source === 'import' && existing.member_id === member?.id && existing.total_minor === total && existing.invoice_date === date) {
              action = 'skip';
              match = { ...match, invoice_id: existing.id };
              warnings.push(`Invoice ${existing.invoice_no} is already imported. This row will be skipped.`);
            } else {
              errors.push(`Invoice number ${existing.invoice_no} is already used in the app.`);
            }
          } else if (appFormat) {
            warnings.push(`Number matches the app's numbering; the ${appFormat[1]} invoice counter will move past ${appFormat[2]}.`);
          }
        }
        if (!cancelled && total && action === 'insert') warnings.push(`Shows ${formatINR(total)} due until its payments are imported.`);
        if (errors.length === 0 && action === 'insert' && batchId && member && membership && date && total && taxable) {
          const invoice: Invoice & Flags = {
            id: newId(), gym_id: database.gym.id, member_id: member.id, membership_id: membership.id, invoice_no: number!,
            financial_year: appFormat?.[1] ?? financialYearFor(date), invoice_date: date, status: cancelled ? 'cancelled' : 'finalised',
            member_name_snapshot: member.full_name, member_phone_snapshot: member.phone, member_address_snapshot: member.address,
            plan_name_snapshot: membership.plan_name, service_period_start: membership.start_date, service_period_end: membership.end_date,
            taxable_minor: taxable, discount_minor: discount, tax_rate_bps: Math.round((tax * 10_000) / taxable), tax_minor: tax,
            total_minor: total, amount_paid_minor: 0, balance_minor: cancelled ? 0 : total, due_date: due!, pdf_path: null,
            finalised_at: new Date(`${date}T12:00:00+05:30`).toISOString(), cancelled_at: cancelled ? nowIso() : null,
            cancellation_reason: cancelled ? (text(row, 'cancellation_reason') ?? 'Cancelled in the previous system.') : null,
            created_at: nowIso(), member_code: member.member_code, source: 'import', import_batch_id: batchId,
          };
          database.invoices.push(invoice);
          if (appFormat) {
            database.counters.invoice[appFormat[1]!] = Math.max(database.counters.invoice[appFormat[1]!] ?? 0, Number(appFormat[2]));
          }
          addAudit(database, 'invoice.imported', 'invoice', invoice.id, { context: { batch_id: batchId, invoice_no: invoice.invoice_no, total_minor: total, counter_bumped: Boolean(appFormat) }, profile });
          out.ids.push(invoice.id);
          match = { ...match, invoice_id: invoice.id };
        }
      } else {
        const date = dateField('payment_date', 'Payment date', true);
        if (date && date > today) errors.push('Payment date cannot be in the future.');
        const amount = amountField('amount', 'Amount', true);
        if (amount !== null && amount <= 0) errors.push('Amount must be more than zero.');
        const modeText = (text(row, 'mode') ?? '').toLowerCase();
        const mode: PaymentMode | null = modeText === 'cash' ? 'cash'
          : ['upi', 'gpay', 'google pay', 'phonepe', 'paytm', 'bhim'].includes(modeText) ? 'upi'
            : ['card', 'debit card', 'credit card'].includes(modeText) ? 'card'
              : ['bank_transfer', 'bank transfer', 'bank', 'neft', 'imps', 'rtgs'].includes(modeText) ? 'bank_transfer'
                : ['other', 'cheque', 'check'].includes(modeText) ? 'other' : null;
        if (!modeText) errors.push('Payment mode is required (cash, upi, card, bank_transfer or other).');
        else if (!mode) errors.push(`Payment mode "${modeText}" must be cash, upi, card, bank_transfer or other.`);
        let reference = text(row, 'reference');
        if (!reference && mode && mode !== 'cash') {
          reference = 'LEGACY-NO-REF';
          warnings.push('No reference for a non-cash payment: recorded as LEGACY-NO-REF.');
        }
        let invoice: Invoice | undefined;
        if (member) {
          const number = text(row, 'invoice_no');
          if (number) {
            invoice = database.invoices.find((candidate) => candidate.invoice_no.toUpperCase() === number.toUpperCase());
            if (!invoice) errors.push(`Invoice ${number} not found. Import invoices before payments.`);
            else if (invoice.member_id !== member.id) {
              errors.push(`Invoice ${invoice.invoice_no} belongs to a different member.`);
              invoice = undefined;
            }
          } else {
            const ms = resolveMembership(database, member, row, date);
            if (ms.error) errors.push(ms.error);
            else {
              invoice = database.invoices.filter((candidate) => candidate.membership_id === ms.membership!.id && candidate.status === 'finalised')
                .sort((a, b) => b.invoice_date.localeCompare(a.invoice_date))[0];
              if (!invoice) errors.push('This membership has no issued invoice. Import its invoice before its payments.');
            }
          }
          if (invoice) {
            match = { ...match, invoice_id: invoice.id, invoice_no: invoice.invoice_no, membership_id: invoice.membership_id };
            if (invoice.status !== 'finalised') {
              errors.push(`Invoice ${invoice.invoice_no} is ${invoice.status}; payments can only go to an issued invoice.`);
              invoice = undefined;
            }
          }
        }
        if (invoice && amount && amount > 0 && date) {
          const key = `${invoice.id}|${date}|${amount}|${(reference ?? '').toUpperCase()}`;
          if (seen.has(key)) errors.push(`Same payment as row ${seen.get(key)} in this file.`);
          else seen.set(key, rowNo);
          const duplicate = database.payments.some((p) => p.invoice_id === invoice!.id && p.amount_minor === amount && p.status === 'paid'
            && p.received_at.slice(0, 10) === date && (p.reference ?? '').toUpperCase() === (reference ?? '').toUpperCase());
          if (duplicate) {
            action = 'skip';
            warnings.push('This payment is already recorded. This row will be skipped.');
          } else {
            const left = remaining.get(invoice.id) ?? invoice.balance_minor;
            if (amount > left) errors.push(`Amount ${formatINR(amount)} is more than the ${formatINR(left)} still due on invoice ${invoice.invoice_no}.`);
            else remaining.set(invoice.id, left - amount);
          }
        }
        if (errors.length === 0 && action === 'insert' && batchId && member && invoice && date && amount && mode) {
          const membership = database.memberships.find((m) => m.id === invoice!.membership_id);
          const payment = flags({
            id: newId(), gym_id: database.gym.id, member_id: member.id, membership_id: invoice.membership_id, invoice_id: invoice.id,
            receipt_no: null, amount_minor: amount, mode, reference, status: 'paid' as const,
            received_at: new Date(`${date}T12:00:00+05:30`).toISOString(), notes: text(row, 'notes'), recorded_by: profile.id,
            recorded_by_name: profile.display_name, reversed_at: null, reversal_reason: null, created_at: nowIso(),
            member_name: member.full_name, member_code: member.member_code, membership_plan_name: membership?.plan_name,
            invoice_no: invoice.invoice_no,
          });
          payment.source = 'import';
          payment.import_batch_id = batchId;
          database.payments.push(payment);
          invoice.balance_minor -= amount;
          addAudit(database, 'payment.imported', 'payment', payment.id, { context: { batch_id: batchId, invoice_no: invoice.invoice_no, amount_minor: amount, mode }, profile });
          out.ids.push(payment.id);
          match = { ...match, payment_id: payment.id };
        }
      }
    }

    if (errors.length > 0) out.errorRows += 1;
    else if (action === 'skip') out.skipped += 1;
    else if (batchId) out.inserted += 1;
    out.results.push(result(rowNo, errors, warnings, match, action));
  });

  for (const memberId of touchedMembers) {
    const member = database.members.find((m) => m.id === memberId);
    if (member && member.status === 'enquiry') member.status = 'active';
  }
  return out;
}

function checkRows(kind: ImportKind, rows: ImportRow[]): void {
  if (!KINDS.includes(kind)) throw new ApiError('VALIDATION', 'Choose what to import: members, memberships, invoices or payments.');
  if (!Array.isArray(rows) || rows.length === 0) throw new ApiError('VALIDATION', 'The file has no rows to import.');
  if (rows.length > IMPORT_CHUNK_SIZE) throw new ApiError('VALIDATION', 'Send at most 500 rows at a time.');
}

function blocker(database: DemoDb, batch: StoredBatch): string | null {
  if (batch.undone_at) return 'This import was already undone.';
  const ids = new Set(batch.inserted_ids);
  if (ids.size === 0) return null;
  if (batch.kind === 'members') {
    const count = database.memberships.filter((m) => ids.has(m.member_id)).length;
    if (count > 0) return `${count} membership(s) were added for these members. Undo or remove those first.`;
    if (database.invoices.some((i) => ids.has(i.member_id)) || database.payments.some((p) => ids.has(p.member_id))) return 'Invoices or payments exist for these members.';
    if (database.members.some((m) => ids.has(m.id) && (m.auth_user_id || m.merged_into_member_id))) return 'A member from this import now has an app login or was merged.';
    if (database.health.some((h) => ids.has(h.member_id))) return 'A health declaration was recorded for a member from this import.';
    if (database.member_notes.some((n) => ids.has(n.member_id))) return 'Notes were added for a member from this import.';
    if (database.tasks.some((t) => ids.has(t.member_id))) return 'Tasks were created for a member from this import.';
  } else if (batch.kind === 'memberships') {
    const count = database.invoices.filter((i) => ids.has(i.membership_id)).length;
    if (count > 0) return `${count} invoice(s) were added for these memberships. Undo those first.`;
    if (database.memberships.some((m) => m.renewed_from_id && ids.has(m.renewed_from_id))) return 'A membership from this import was renewed in the app.';
    if (database.outbox.some((o) => o.membership_id && ids.has(o.membership_id) && ['sent', 'delivered', 'processing', 'failed'].includes(o.status))) {
      return 'Reminders were already sent for a membership from this import.';
    }
  } else if (batch.kind === 'invoices') {
    const count = database.payments.filter((p) => p.invoice_id && ids.has(p.invoice_id)).length;
    if (count > 0) return `${count} payment(s) were recorded against these invoices. Undo those first.`;
    if (database.adjustments.some((a) => ids.has(a.invoice_id))) return 'An invoice from this import was adjusted or cancelled in the app.';
  } else if (database.payments.some((p) => ids.has(p.id) && (p.status !== 'paid' || p.dispute_status))) {
    return 'A payment from this import was reversed or disputed in the app.';
  }
  return null;
}

function batchJson(database: DemoDb, batch: StoredBatch): ImportBatch {
  const why = blocker(database, batch);
  const name = (id: string | null) => (id ? database.profiles.find((p) => p.id === id)?.display_name ?? null : null);
  const { inserted_ids: _ids, gym_id: _gym, ...rest } = batch;
  return { ...rest, created_by_name: name(batch.created_by), undone_by_name: name(batch.undone_by), can_undo: why === null, undo_blocker: why };
}

export const demoImportsApi: ImportsApi = {
  async validate(kind, rows) {
    const database = db();
    const profile = requireImport(database);
    checkRows(kind, rows);
    // Validation runs against a throwaway copy so nothing is written.
    const scratch = structuredClone(database) as DemoDb;
    const out = process(scratch, profile, kind, rows, null);
    addAudit(database, 'import.validated', 'import_batch', null, { context: { kind, rows: rows.length, error_rows: out.errorRows }, profile });
    commit(database);
    return out.results;
  },

  async commit(kind, rows, label) {
    const database = db() as ImportDb;
    const profile = requireImport(database);
    checkRows(kind, rows);
    const batchId = newId();
    const scratch = structuredClone(database) as ImportDb;
    const out = process(scratch, profile, kind, rows, batchId);
    if (out.errorRows > 0) {
      throw new ApiError('VALIDATION', `${out.errorRows} row(s) have errors. Nothing was imported. Fix them and try again.`, {
        details: out.results.filter((r) => !r.ok),
      });
    }
    // All-or-nothing: only a fully valid scratch copy replaces the store.
    const trimmed = (label ?? '').trim().slice(0, 120) || 'Import';
    const batch: StoredBatch = {
      id: batchId, gym_id: scratch.gym.id, kind, label: trimmed, row_count: rows.length, inserted: out.inserted, skipped: out.skipped,
      inserted_ids: out.ids, created_at: nowIso(), created_by: profile.id, undone_at: null, undone_by: null, undo_reason: null,
    };
    scratch.import_batches = [batch, ...(scratch.import_batches ?? [])];
    addAudit(scratch, 'import.committed', 'import_batch', batchId, { context: { kind, label: trimmed, rows: rows.length, inserted: out.inserted, skipped: out.skipped }, profile });
    Object.assign(database, scratch);
    commit(database);
    return { batch_id: batchId, inserted: out.inserted, skipped: out.skipped };
  },

  async batches() {
    const database = db() as ImportDb;
    requireImport(database);
    return (database.import_batches ?? []).slice(0, 200).map((batch) => batchJson(database, batch));
  },

  async undo(batchId, reason) {
    const database = db() as ImportDb;
    const profile = requireImport(database);
    if (reason.trim().length < 5) throw new ApiError('VALIDATION', 'Give a reason of at least 5 characters for undoing this import.');
    const batch = (database.import_batches ?? []).find((candidate) => candidate.id === batchId);
    if (!batch) throw new ApiError('NOT_FOUND', 'Import batch not found.');
    const why = blocker(database, batch);
    if (why) throw new ApiError('CONFLICT', `This import cannot be undone: ${why}`);
    const ids = new Set(batch.inserted_ids);
    if (batch.kind === 'members') {
      database.members = database.members.filter((m) => !ids.has(m.id));
      database.preferences = database.preferences.filter((p) => !ids.has(p.member_id));
      database.consent_records = database.consent_records.filter((c) => !(ids.has(c.subject_id) && c.source === 'legacy_import'));
      database.outbox = database.outbox.filter((o) => !ids.has(o.member_id));
    } else if (batch.kind === 'memberships') {
      const members = new Set(database.memberships.filter((m) => ids.has(m.id)).map((m) => m.member_id));
      database.memberships = database.memberships.filter((m) => !ids.has(m.id));
      database.outbox = database.outbox.filter((o) => !(o.membership_id && ids.has(o.membership_id)));
      for (const member of database.members) {
        if (members.has(member.id) && !database.memberships.some((m) => m.member_id === member.id && m.status !== 'cancelled') && member.status !== 'cancelled') {
          member.status = 'enquiry';
        }
      }
    } else if (batch.kind === 'invoices') {
      database.invoices = database.invoices.filter((i) => !ids.has(i.id));
    } else {
      database.payments = database.payments.filter((p) => !ids.has(p.id));
    }
    batch.undone_at = nowIso();
    batch.undone_by = profile.id;
    batch.undo_reason = reason.trim();
    addAudit(database, 'import.undone', 'import_batch', batch.id, { reason: reason.trim(), context: { kind: batch.kind, label: batch.label, removed: ids.size }, profile });
    commit(database);
    return batchJson(database, batch);
  },
};

