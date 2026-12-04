import { ApiError } from '@/lib/api/errors';
import type { AppApi, ReportFilters } from '@/lib/api/types';
import { formatDate, gymToday, monthKey } from '@/lib/dates';
import { formatINRPlain } from '@/lib/money';
import type {
  Member,
  Membership,
  ReportColumn,
  ReportResult,
  ReportType,
} from '@/types/domain';
import { commit, db, nowIso, requireAdmin } from './helpers';
import type { DemoDb } from './types';

const moneyColumn = (key: string, label: string): ReportColumn => ({ key, label, format: 'money' });
const dateColumn = (key: string, label: string): ReportColumn => ({ key, label, format: 'date' });
const textColumn = (key: string, label: string): ReportColumn => ({ key, label, format: 'text' });

function inRange(value: string, filters: ReportFilters): boolean {
  const day = value.slice(0, 10);
  if (filters.from && day < filters.from) return false;
  if (filters.to && day > filters.to) return false;
  return true;
}

function memberOf(database: DemoDb, memberId: string): Member | undefined {
  return database.members.find((member) => member.id === memberId);
}

function currentMembership(database: DemoDb, memberId: string): Membership | undefined {
  return database.memberships
    .filter((membership) => membership.member_id === memberId && membership.status !== 'cancelled')
    .sort((a, b) => b.end_date.localeCompare(a.end_date))[0];
}

function statusFilter<T extends { status: string }>(rows: T[], status: string | undefined): T[] {
  if (!status || status === 'all') return rows;
  return rows.filter((row) => row.status === status);
}

function empty(title: string): ReportResult {
  return { title, columns: [], rows: [], totals: [], generated_at: nowIso() };
}

function buildReport(database: DemoDb, type: ReportType, filters: ReportFilters): ReportResult {
  const today = gymToday();
  const activeMembers = database.members.filter(
    (member) => !member.merged_into_member_id && member.status !== 'cancelled' && member.status !== 'enquiry',
  );

  switch (type) {
    case 'member_register': {
      const rows = statusFilter(
        database.members.filter((member) => inRange(member.joined_on, filters)),
        filters.status,
      )
        .sort((a, b) => b.joined_on.localeCompare(a.joined_on))
        .map((member) => {
          const membership = currentMembership(database, member.id);
          return {
            member_code: member.member_code,
            full_name: member.full_name,
            phone: member.phone,
            email: member.email,
            joined_on: member.joined_on,
            status: member.status,
            plan_name: membership?.plan_name ?? null,
            membership_end: membership?.end_date ?? null,
            emergency_contact: `${member.emergency_contact_name} · ${member.emergency_contact_phone}`,
          };
        });
      return {
        title: 'Member register',
        columns: [
          textColumn('member_code', 'Member code'),
          textColumn('full_name', 'Member'),
          textColumn('phone', 'Phone'),
          textColumn('email', 'Email'),
          dateColumn('joined_on', 'Joined'),
          textColumn('status', 'Status'),
          textColumn('plan_name', 'Current plan'),
          dateColumn('membership_end', 'Expires'),
          textColumn('emergency_contact', 'Emergency contact'),
        ],
        rows,
        totals: [{ label: 'Members', value: String(rows.length) }],
        generated_at: nowIso(),
      };
    }

    case 'active_members': {
      const rows = activeMembers
        .filter((member) => {
          const membership = currentMembership(database, member.id);
          if (!membership) return false;
          if (filters.plan_id && membership.plan_id !== filters.plan_id) return false;
          return ['active', 'expiring_soon', 'frozen'].includes(membership.effective_status);
        })
        .sort((a, b) => a.full_name.localeCompare(b.full_name))
        .map((member) => {
          const membership = currentMembership(database, member.id)!;
          return {
            member_code: member.member_code,
            full_name: member.full_name,
            phone: member.phone,
            plan_name: membership.plan_name,
            start_date: membership.start_date,
            end_date: membership.end_date,
            days_remaining: membership.days_remaining,
            status: membership.effective_status,
            outstanding_minor: membership.outstanding_minor,
          };
        });
      return {
        title: 'Active members',
        columns: [
          textColumn('member_code', 'Member code'),
          textColumn('full_name', 'Member'),
          textColumn('phone', 'Phone'),
          textColumn('plan_name', 'Plan'),
          dateColumn('start_date', 'Started'),
          dateColumn('end_date', 'Expires'),
          textColumn('days_remaining', 'Days left'),
          textColumn('status', 'Status'),
          moneyColumn('outstanding_minor', 'Outstanding'),
        ],
        rows,
        totals: [
          { label: 'Active members', value: String(rows.length) },
          { label: 'Outstanding', value: formatINRPlain(rows.reduce((total, row) => total + Number(row.outstanding_minor ?? 0), 0)) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'expiring_members': {
      const windowDays = database.gym.settings.expiring_soon_days;
      const rows = activeMembers
        .map((member) => ({ member, membership: currentMembership(database, member.id) }))
        .filter(({ member, membership }) => {
          if (!membership || filters.plan_id && membership.plan_id !== filters.plan_id) return false;
          const days = membership.days_remaining ?? -1;
          const within = days >= 0 && days <= windowDays;
          const matchesDate =
            (!filters.from || membership.end_date >= filters.from) &&
            (!filters.to || membership.end_date <= filters.to);
          return within && matchesDate && member.status !== 'cancelled';
        })
        .sort((a, b) => (a.membership?.end_date ?? '').localeCompare(b.membership?.end_date ?? ''))
        .map(({ member, membership }) => ({
          member_code: member.member_code,
          full_name: member.full_name,
          phone: member.phone,
          plan_name: membership!.plan_name,
          end_date: membership!.end_date,
          days_remaining: membership!.days_remaining,
          outstanding_minor: membership!.outstanding_minor,
          last_reminder: database.outbox
            .filter((item) => item.member_id === member.id && item.status !== 'scheduled')
            .sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at))[0]?.scheduled_at ?? null,
        }));
      return {
        title: 'Expiring memberships',
        columns: [
          textColumn('member_code', 'Member code'),
          textColumn('full_name', 'Member'),
          textColumn('phone', 'Phone'),
          textColumn('plan_name', 'Plan'),
          dateColumn('end_date', 'Expires'),
          textColumn('days_remaining', 'Days left'),
          moneyColumn('outstanding_minor', 'Outstanding'),
          { key: 'last_reminder', label: 'Last reminder', format: 'datetime' },
        ],
        rows,
        totals: [
          { label: `Expiring within ${windowDays} days`, value: String(rows.length) },
          { label: 'Outstanding', value: formatINRPlain(rows.reduce((total, row) => total + Number(row.outstanding_minor ?? 0), 0)) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'expired_members': {
      const rows = activeMembers
        .map((member) => ({ member, membership: currentMembership(database, member.id) }))
        .filter(({ membership }) => {
          if (!membership || filters.plan_id && membership.plan_id !== filters.plan_id) return false;
          return (membership.days_remaining ?? 0) < 0 || membership.effective_status === 'expired';
        })
        .sort((a, b) => (b.membership?.end_date ?? '').localeCompare(a.membership?.end_date ?? ''))
        .map(({ member, membership }) => ({
          member_code: member.member_code,
          full_name: member.full_name,
          phone: member.phone,
          plan_name: membership!.plan_name,
          end_date: membership!.end_date,
          days_overdue: Math.abs(membership!.days_remaining ?? 0),
          outstanding_minor: membership!.outstanding_minor,
        }));
      return {
        title: 'Expired memberships',
        columns: [
          textColumn('member_code', 'Member code'),
          textColumn('full_name', 'Member'),
          textColumn('phone', 'Phone'),
          textColumn('plan_name', 'Plan'),
          dateColumn('end_date', 'Expired on'),
          textColumn('days_overdue', 'Days overdue'),
          moneyColumn('outstanding_minor', 'Outstanding'),
        ],
        rows,
        totals: [
          { label: 'Expired memberships', value: String(rows.length) },
          { label: 'Outstanding', value: formatINRPlain(rows.reduce((total, row) => total + Number(row.outstanding_minor ?? 0), 0)) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'plans': {
      const rows = database.plans
        .sort((a, b) => a.price_minor - b.price_minor)
        .map((plan) => ({
          name: plan.name,
          plan_type: plan.plan_type,
          duration_months: plan.duration_months,
          duration_days: plan.duration_days,
          price_minor: plan.price_minor,
          tax_rate_bps: plan.tax_rate_bps,
          active_members: database.memberships.filter(
            (membership) =>
              membership.plan_id === plan.id &&
              membership.status !== 'cancelled' &&
              ['active', 'expiring_soon', 'frozen'].includes(membership.effective_status),
          ).length,
          is_active: plan.is_active ? 'Active' : 'Inactive',
        }));
      return {
        title: 'Membership plans',
        columns: [
          textColumn('name', 'Plan'),
          textColumn('plan_type', 'Type'),
          textColumn('duration_months', 'Months'),
          textColumn('duration_days', 'Days'),
          moneyColumn('price_minor', 'Price'),
          textColumn('tax_rate_bps', 'Tax rate (bps)'),
          textColumn('active_members', 'Active members'),
          textColumn('is_active', 'Status'),
        ],
        rows,
        totals: [{ label: 'Plans', value: String(rows.length) }],
        generated_at: nowIso(),
      };
    }

    case 'fee_collection': {
      const rows = database.payments
        .filter((payment) => payment.status === 'paid' && inRange(payment.received_at, filters))
        .sort((a, b) => b.received_at.localeCompare(a.received_at))
        .map((payment) => {
          const member = memberOf(database, payment.member_id);
          const membership = database.memberships.find((candidate) => candidate.id === payment.membership_id);
          return {
            received_on: payment.received_at,
            receipt_no: payment.receipt_no,
            member_code: member?.member_code ?? null,
            member_name: payment.member_name ?? member?.full_name ?? null,
            plan_name: membership?.plan_name ?? null,
            mode: payment.mode,
            reference: payment.reference,
            amount_minor: payment.amount_minor,
            recorded_by: payment.recorded_by_name ?? null,
          };
        });
      return {
        title: 'Fee collection',
        columns: [
          { key: 'received_on', label: 'Received', format: 'datetime' },
          textColumn('receipt_no', 'Receipt'),
          textColumn('member_code', 'Member code'),
          textColumn('member_name', 'Member'),
          textColumn('plan_name', 'Plan'),
          textColumn('mode', 'Mode'),
          textColumn('reference', 'Reference'),
          moneyColumn('amount_minor', 'Amount'),
          textColumn('recorded_by', 'Recorded by'),
        ],
        rows,
        totals: [
          { label: 'Payments', value: String(rows.length) },
          { label: 'Collected', value: formatINRPlain(rows.reduce((total, row) => total + Number(row.amount_minor ?? 0), 0)) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'outstanding_fees': {
      const rows = database.invoices
        .filter((invoice) => invoice.status === 'finalised' && invoice.balance_minor > 0)
        .filter((invoice) => (!filters.from || invoice.due_date >= filters.from) && (!filters.to || invoice.due_date <= filters.to))
        .sort((a, b) => a.due_date.localeCompare(b.due_date))
        .map((invoice) => ({
          invoice_no: invoice.invoice_no,
          member_code: memberOf(database, invoice.member_id)?.member_code ?? null,
          member_name: invoice.member_name_snapshot,
          phone: invoice.member_phone_snapshot,
          plan_name: invoice.plan_name_snapshot,
          due_date: invoice.due_date,
          total_minor: invoice.total_minor,
          paid_minor: invoice.amount_paid_minor,
          balance_minor: invoice.balance_minor,
          days_overdue: Math.max(0, Math.round((Date.parse(today) - Date.parse(invoice.due_date)) / 86_400_000)),
        }));
      return {
        title: 'Outstanding fees',
        columns: [
          textColumn('invoice_no', 'Invoice'),
          textColumn('member_code', 'Member code'),
          textColumn('member_name', 'Member'),
          textColumn('phone', 'Phone'),
          textColumn('plan_name', 'Plan'),
          dateColumn('due_date', 'Due'),
          moneyColumn('total_minor', 'Invoiced'),
          moneyColumn('paid_minor', 'Paid'),
          moneyColumn('balance_minor', 'Balance'),
          textColumn('days_overdue', 'Days overdue'),
        ],
        rows,
        totals: [
          { label: 'Unpaid invoices', value: String(rows.length) },
          { label: 'Outstanding', value: formatINRPlain(rows.reduce((total, row) => total + Number(row.balance_minor ?? 0), 0)) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'payment_history': {
      const rows = database.payments
        .filter((payment) => inRange(payment.received_at, filters))
        .filter((payment) => !filters.mode || filters.mode === 'all' || payment.mode === filters.mode)
        .sort((a, b) => b.received_at.localeCompare(a.received_at))
        .map((payment) => ({
          received_on: payment.received_at,
          receipt_no: payment.receipt_no,
          member_code: memberOf(database, payment.member_id)?.member_code ?? null,
          member_name: payment.member_name ?? null,
          amount_minor: payment.amount_minor,
          mode: payment.mode,
          status: payment.status,
          reference: payment.reference,
          reversed_at: payment.reversed_at,
          reversal_reason: payment.reversal_reason,
        }));
      return {
        title: 'Payment history',
        columns: [
          { key: 'received_on', label: 'Received', format: 'datetime' },
          textColumn('receipt_no', 'Receipt'),
          textColumn('member_code', 'Member code'),
          textColumn('member_name', 'Member'),
          moneyColumn('amount_minor', 'Amount'),
          textColumn('mode', 'Mode'),
          textColumn('status', 'Status'),
          textColumn('reference', 'Reference'),
          { key: 'reversed_at', label: 'Reversed', format: 'datetime' },
          textColumn('reversal_reason', 'Reversal reason'),
        ],
        rows,
        totals: [
          { label: 'Payments', value: String(rows.length) },
          {
            label: 'Net collected',
            value: formatINRPlain(
              rows
                .filter((row) => row.status === 'paid')
                .reduce((total, row) => total + Number(row.amount_minor ?? 0), 0),
            ),
          },
        ],
        generated_at: nowIso(),
      };
    }

    case 'invoice_register': {
      const rows = database.invoices
        .filter((invoice) => inRange(invoice.invoice_date, filters))
        .filter((invoice) => !filters.status || filters.status === 'all' || invoice.status === filters.status)
        .sort((a, b) => b.invoice_date.localeCompare(a.invoice_date))
        .map((invoice) => ({
          invoice_no: invoice.invoice_no,
          invoice_date: invoice.invoice_date,
          member_code: memberOf(database, invoice.member_id)?.member_code ?? null,
          member_name: invoice.member_name_snapshot,
          plan_name: invoice.plan_name_snapshot,
          service_period: `${formatDate(invoice.service_period_start)} – ${formatDate(invoice.service_period_end)}`,
          status: invoice.status,
          total_minor: invoice.total_minor,
          paid_minor: invoice.amount_paid_minor,
          balance_minor: invoice.balance_minor,
        }));
      return {
        title: 'Invoice register',
        columns: [
          textColumn('invoice_no', 'Invoice'),
          dateColumn('invoice_date', 'Date'),
          textColumn('member_code', 'Member code'),
          textColumn('member_name', 'Member'),
          textColumn('plan_name', 'Plan'),
          textColumn('service_period', 'Service period'),
          textColumn('status', 'Status'),
          moneyColumn('total_minor', 'Total'),
          moneyColumn('paid_minor', 'Paid'),
          moneyColumn('balance_minor', 'Balance'),
        ],
        rows,
        totals: [
          { label: 'Invoices', value: String(rows.length) },
          {
            label: 'Finalised value',
            value: formatINRPlain(
              rows.filter((row) => row.status !== 'cancelled').reduce((total, row) => total + Number(row.total_minor ?? 0), 0),
            ),
          },
        ],
        generated_at: nowIso(),
      };
    }

    case 'refunds_adjustments': {
      const adjustmentRows = database.adjustments.map((adjustment) => ({
        document_no: adjustment.adjustment_no ?? `${adjustment.invoice_no ?? ''} (cancelled)`,
        kind: adjustment.adjustment_type === 'credit_note' ? 'Credit note' : adjustment.adjustment_type === 'debit_note' ? 'Debit note' : 'Cancellation',
        invoice_no: adjustment.invoice_no ?? null,
        member_name: adjustment.member_name ?? null,
        amount_minor: adjustment.amount_minor,
        occurred_at: adjustment.created_at,
        reason: adjustment.reason,
        actor: adjustment.created_by_name ?? null,
        reduces: adjustment.adjustment_type === 'debit_note' ? 0 : adjustment.amount_minor,
      }));
      const reversalRows = database.payments
        .filter((payment) => payment.status === 'reversed')
        .map((payment) => ({
          document_no: payment.receipt_no,
          kind: 'Payment reversal',
          invoice_no: database.invoices.find((invoice) => invoice.id === payment.invoice_id)?.invoice_no ?? null,
          member_name: payment.member_name ?? null,
          amount_minor: payment.amount_minor,
          occurred_at: payment.reversed_at ?? payment.received_at,
          reason: payment.reversal_reason,
          actor: null,
          reduces: payment.amount_minor,
        }));
      const combined = [...adjustmentRows, ...reversalRows]
        .filter((row) => inRange(row.occurred_at, filters))
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
      const reduced = combined.reduce((total, row) => total + row.reduces, 0);
      return {
        title: 'Refunds & adjustments',
        columns: [
          textColumn('document_no', 'Document'),
          textColumn('kind', 'Type'),
          textColumn('invoice_no', 'Invoice'),
          textColumn('member_name', 'Member'),
          moneyColumn('amount_minor', 'Amount'),
          { key: 'occurred_at', label: 'Date', format: 'datetime' },
          textColumn('reason', 'Reason'),
          textColumn('actor', 'By'),
        ],
        rows: combined.map(({ reduces: _reduces, ...row }) => row),
        totals: [
          { label: 'Entries', value: String(combined.length) },
          { label: 'Value credited / reversed', value: formatINRPlain(reduced) },
        ],
        generated_at: nowIso(),
      };
    }
    case 'payment_disputes': {
      const rows = database.payments
        .filter((payment) => payment.dispute_status || payment.status === 'disputed')
        .filter((payment) => inRange(payment.dispute_flagged_at ?? payment.received_at, filters))
        .map((payment) => ({
          receipt_no: payment.receipt_no,
          member_name: payment.member_name ?? null,
          amount_minor: payment.amount_minor,
          flagged_at: payment.dispute_flagged_at ?? null,
          reason: payment.dispute_reason ?? null,
          dispute_status: payment.dispute_status ?? 'open',
          resolved_at: payment.dispute_resolved_at ?? null,
          resolution_note: payment.dispute_resolution_note ?? null,
        }));
      return {
        title: 'Payment disputes',
        columns: [
          textColumn('receipt_no', 'Receipt'),
          textColumn('member_name', 'Member'),
          moneyColumn('amount_minor', 'Amount'),
          { key: 'flagged_at', label: 'Flagged', format: 'datetime' },
          textColumn('reason', 'Reason'),
          { key: 'dispute_status', label: 'Status', format: 'status' },
          { key: 'resolved_at', label: 'Resolved', format: 'datetime' },
          textColumn('resolution_note', 'Resolution'),
        ],
        rows,
        totals: [
          { label: 'Disputes', value: String(rows.length) },
          { label: 'Open', value: String(rows.filter((row) => row.dispute_status === 'open').length) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'staff_attendance': {
      const rows = database.attendance
        .filter((record) => inRange(record.attendance_date, filters))
        .filter((record) => !filters.staff_id || record.staff_id === filters.staff_id)
        .sort((a, b) => b.attendance_date.localeCompare(a.attendance_date))
        .map((record) => ({
          attendance_date: record.attendance_date,
          staff_code: record.staff_code ?? null,
          staff_name: record.staff_name ?? null,
          status: record.status,
          check_in_at: record.check_in_at,
          check_out_at: record.check_out_at,
          worked_minutes: record.worked_minutes,
          corrected: record.is_corrected ? 'Yes' : 'No',
          note: record.correction_note,
        }));
      const present = rows.filter((row) => ['present', 'late', 'half_day'].includes(String(row.status))).length;
      return {
        title: 'Staff attendance',
        columns: [
          dateColumn('attendance_date', 'Date'),
          textColumn('staff_code', 'Staff code'),
          textColumn('staff_name', 'Staff'),
          textColumn('status', 'Status'),
          { key: 'check_in_at', label: 'Check in', format: 'datetime' },
          { key: 'check_out_at', label: 'Check out', format: 'datetime' },
          textColumn('worked_minutes', 'Minutes'),
          textColumn('corrected', 'Corrected'),
          textColumn('note', 'Correction note'),
        ],
        rows,
        totals: [
          { label: 'Records', value: String(rows.length) },
          { label: 'Present records', value: String(present) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'notification_history': {
      const rows = database.outbox
        .filter((item) => inRange(item.scheduled_at, filters))
        .filter((item) => !filters.status || filters.status === 'all' || item.status === filters.status)
        .sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at))
        .map((item) => ({
          scheduled_at: item.scheduled_at,
          member_code: item.member_code ?? null,
          member_name: item.member_name ?? null,
          channel: item.channel,
          category: item.category,
          status: item.status,
          attempts: item.attempts,
          sent_at: item.sent_at,
          error: item.last_error,
        }));
      return {
        title: 'Notification history',
        columns: [
          { key: 'scheduled_at', label: 'Scheduled', format: 'datetime' },
          textColumn('member_code', 'Member code'),
          textColumn('member_name', 'Member'),
          textColumn('channel', 'Channel'),
          textColumn('category', 'Message'),
          textColumn('status', 'Status'),
          textColumn('attempts', 'Attempts'),
          { key: 'sent_at', label: 'Sent', format: 'datetime' },
          textColumn('error', 'Last error'),
        ],
        rows,
        totals: [
          { label: 'Messages', value: String(rows.length) },
          { label: 'Delivered', value: String(rows.filter((row) => row.status === 'delivered' || row.status === 'sent').length) },
          { label: 'Failed', value: String(rows.filter((row) => row.status === 'failed').length) },
        ],
        generated_at: nowIso(),
      };
    }

    case 'audit_logs': {
      const rows = database.audit
        .filter((log) => inRange(log.created_at, filters))
        .filter((log) => !filters.status || filters.status === 'all' || log.action === filters.status)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((log) => ({
          created_at: log.created_at,
          actor: log.actor_name ?? log.actor_id,
          role: log.actor_role,
          action: log.action,
          entity_type: log.entity_type,
          entity_id: log.entity_id,
          reason: log.reason,
          context: log.context ? JSON.stringify(log.context) : null,
        }));
      return {
        title: 'Audit log',
        columns: [
          { key: 'created_at', label: 'Timestamp', format: 'datetime' },
          textColumn('actor', 'Actor'),
          textColumn('role', 'Role'),
          textColumn('action', 'Action'),
          textColumn('entity_type', 'Entity'),
          textColumn('entity_id', 'Entity ID'),
          textColumn('reason', 'Reason'),
          textColumn('context', 'Context'),
        ],
        rows,
        totals: [{ label: 'Entries', value: String(rows.length) }],
        generated_at: nowIso(),
      };
    }

    default:
      return empty('Report');
  }
}

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export const demoReportsApi: AppApi['reports'] = {
  async run(type, filters) {
    const database = db();
    requireAdmin(database);
    const { limit, offset = 0, ...rest } = filters;
    const result = buildReport(database, type, rest);
    commit(database);
    // Same paging contract as report_run (11.3.4): totals cover every row, rows may be one page.
    const start = Math.max(0, offset);
    const rows = limit === undefined ? result.rows.slice(start) : result.rows.slice(start, start + Math.min(5000, Math.max(1, limit)));
    return { ...result, rows, total_rows: result.rows.length, offset: start, limit: limit ?? null };
  },

  async exportCsv(type, filters) {
    const database = db();
    const profile = requireAdmin(database);
    const report = buildReport(database, type, filters);
    if (report.columns.length === 0) throw new ApiError('VALIDATION', 'This report has no columns to export.');
    const header = report.columns.map((column) => csvCell(column.label)).join(',');
    const lines = report.rows.map((row) =>
      report.columns
        .map((column) => {
          const value = row[column.key] ?? null;
          if (value !== null && column.format === 'money') return formatINRPlain(Number(value));
          return csvCell(value);
        })
        .join(','),
    );
    const csv = `\ufeff${[header, ...lines].join('\r\n')}`;
    const filename = `${type.replaceAll('_', '-')}-${gymToday()}.csv`;
    database.audit.unshift({
      id: crypto.randomUUID(),
      actor_id: profile.id,
      actor_name: profile.display_name,
      actor_role: profile.role,
      action: 'report.exported',
      entity_type: 'report',
      entity_id: type,
      reason: null,
      context: { format: 'csv', filters, rows: report.rows.length, month: monthKey(gymToday()) },
      created_at: nowIso(),
    });
    commit(database);
    return { filename, content: csv };
  },

  async exportPdf(type, filters) {
    const database = db();
    const profile = requireAdmin(database);
    const report = buildReport(database, type, filters);
    if (report.columns.length === 0) throw new ApiError('VALIDATION', 'This report has no columns to export.');
    const { buildReportPdf } = await import('@/lib/pdf/report-pdf');
    const bytes = await buildReportPdf(report);
    database.audit.unshift({
      id: crypto.randomUUID(),
      actor_id: profile.id,
      actor_name: profile.display_name,
      actor_role: profile.role,
      action: 'report.exported',
      entity_type: 'report',
      entity_id: type,
      reason: null,
      context: { format: 'pdf', filters, rows: report.rows.length, month: monthKey(gymToday()) },
      created_at: nowIso(),
    });
    commit(database);
    return {
      filename: `${type.replaceAll('_', '-')}-${gymToday()}.pdf`,
      blob: new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }),
    };
  },
};
