import { addDaysToDate, financialYearFor, formatDate, gymToday } from '@/lib/dates';
import { computeInvoiceTotals } from '@/lib/money';
import { computeMembershipEndDate, deriveMembershipStatus } from '@/lib/membership';
import { buildIdempotencyKey, DEFAULT_REMINDER_RULES } from '@/lib/reminders';
import type {
  AttendanceRecord,
  AuditLog,
  ConsentRecord,
  Gym,
  HealthAccessLogEntry,
  HealthDeclaration,
  Invoice,
  InvoiceAdjustment,
  Member,
  MemberNote,
  PrivacyRequest,
  SecurityEvent,
  Membership,
  MembershipPlan,
  NotificationAttempt,
  NotificationOutboxItem,
  NotificationPreferences,
  NotificationTemplate,
  Payment,
  Receipt,
  ReminderRule,
  StaffProfile,
  Task,
} from '@/types/domain';
import type { AttendanceCorrection, DemoDb, DemoProfile } from './types';

const GYM_ID = '11111111-1111-4111-8111-111111111111';

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function at(date: string, time: string): string {
  return new Date(`${date}T${time}:00+05:30`).toISOString();
}

function invoiceNumber(financialYear: string, sequence: number): string {
  return `RG/${financialYear}/${String(sequence).padStart(5, '0')}`;
}

function receiptNumber(financialYear: string, sequence: number): string {
  return `RG/RCP/${financialYear}/${String(sequence).padStart(5, '0')}`;
}

export function buildDemoSeed(): DemoDb {
  const today = gymToday();
  const date = (offset: number) => addDaysToDate(today, offset);
  const year = Number(today.slice(0, 4));

  const gym: Gym = {
    id: GYM_ID,
    legal_name: 'Rangade Gymnasium',
    display_name: 'Rangade Gymnasium',
    address_line1: '2nd Floor, Shivaji Complex, FC Road',
    address_line2: 'Shivajinagar',
    city: 'Pune',
    state: 'Maharashtra',
    postal_code: '411005',
    country: 'India',
    phone: '+91 98220 12345',
    email: 'hello@rangadegym.in',
    logo_url: null,
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    gst_enabled: false,
    gstin: null,
    gst_rate_bps: 0,
    invoice_prefix: 'RG',
    settings: {
      member_id_prefix: 'RG',
      expiring_soon_days: 7,
      invoice_due_days: 0,
      health_access_note:
        'Health information is collected only to support your safe participation. It is visible to the owner and specifically authorised staff, and is never included in invoices or reminders.',
      support_phone: '+91 98220 12345',
      support_email: 'hello@rangadegym.in',
      attendance_late_after: '09:15',
      attendance_half_day_hours: 4,
      weekly_off_day: 0,
      split_shifts_enabled: false,
      onboarding_complete: true,
    },
  };

  const plans: MembershipPlan[] = [
    {
      id: uuid(401),
      gym_id: GYM_ID,
      name: 'Monthly',
      description: 'Full gym access for one calendar month.',
      plan_type: 'monthly',
      duration_months: 1,
      duration_days: null,
      price_minor: 150_000,
      tax_rate_bps: 0,
      tax_inclusive: false,
      freeze_allowed: false,
      max_freeze_days: 0,
      grace_days: 3,
      is_active: true,
      created_at: at(date(-420), '10:00'),
      updated_at: at(date(-420), '10:00'),
    },
    {
      id: uuid(402),
      gym_id: GYM_ID,
      name: 'Quarterly',
      description: 'Three months of training with a lower monthly rate.',
      plan_type: 'quarterly',
      duration_months: 3,
      duration_days: null,
      price_minor: 400_000,
      tax_rate_bps: 0,
      tax_inclusive: false,
      freeze_allowed: true,
      max_freeze_days: 15,
      grace_days: 5,
      is_active: true,
      created_at: at(date(-420), '10:00'),
      updated_at: at(date(-420), '10:00'),
    },
    {
      id: uuid(403),
      gym_id: GYM_ID,
      name: 'Half-Yearly',
      description: 'Six months of access, including one approved freeze period.',
      plan_type: 'half_yearly',
      duration_months: 6,
      duration_days: null,
      price_minor: 750_000,
      tax_rate_bps: 0,
      tax_inclusive: false,
      freeze_allowed: true,
      max_freeze_days: 21,
      grace_days: 7,
      is_active: true,
      created_at: at(date(-420), '10:00'),
      updated_at: at(date(-420), '10:00'),
    },
    {
      id: uuid(404),
      gym_id: GYM_ID,
      name: 'Yearly',
      description: 'Twelve months of access at the best monthly value.',
      plan_type: 'yearly',
      duration_months: 12,
      duration_days: null,
      price_minor: 1_300_000,
      tax_rate_bps: 0,
      tax_inclusive: false,
      freeze_allowed: true,
      max_freeze_days: 30,
      grace_days: 10,
      is_active: true,
      created_at: at(date(-420), '10:00'),
      updated_at: at(date(-420), '10:00'),
    },
    {
      id: uuid(405),
      gym_id: GYM_ID,
      name: 'Student Monthly',
      description: 'Monthly access for verified students. Development price pending owner approval.',
      plan_type: 'monthly',
      duration_months: 1,
      duration_days: null,
      price_minor: 100_000,
      tax_rate_bps: 0,
      tax_inclusive: false,
      freeze_allowed: false,
      max_freeze_days: 0,
      grace_days: 3,
      is_active: true,
      created_at: at(date(-300), '10:00'),
      updated_at: at(date(-300), '10:00'),
    },
  ];

  const profiles: DemoProfile[] = [
    {
      id: uuid(1001),
      gym_id: GYM_ID,
      email: 'admin@rangadegym.in',
      password: 'Admin@123',
      display_name: 'Rangade Owner',
      phone: '+919822012345',
      role: 'admin',
      account_status: 'active',
      member_id: null,
      staff_id: null,
    },
    {
      id: uuid(1002),
      gym_id: GYM_ID,
      email: 'staff@rangadegym.in',
      password: 'Staff@123',
      display_name: 'Suresh Kadam',
      phone: '+919823011122',
      role: 'staff',
      account_status: 'active',
      member_id: null,
      staff_id: uuid(301),
    },
    {
      id: uuid(1003),
      gym_id: GYM_ID,
      email: 'nikita@rangadegym.in',
      password: 'Staff@123',
      display_name: 'Nikita Pawar',
      phone: '+919823011133',
      role: 'staff',
      account_status: 'active',
      member_id: null,
      staff_id: uuid(302),
      // Trainer authorised to read health declarations (DSD 13.1).
      permissions: { health_access: true },
    },
    {
      id: uuid(1006),
      gym_id: GYM_ID,
      email: 'admin2@rangadegym.in',
      password: 'Admin@123',
      display_name: 'Accounts Admin',
      phone: '+919822012346',
      role: 'admin',
      account_status: 'active',
      member_id: null,
      staff_id: null,
      // Restricted admin: full finance, no health access.
      permissions: { health_access: false },
    },
    {
      id: uuid(1007),
      gym_id: GYM_ID,
      email: 'mahesh@rangadegym.in',
      password: 'Staff@123',
      display_name: 'Mahesh Gore',
      phone: '+919823011166',
      role: 'staff',
      account_status: 'suspended',
      member_id: null,
      staff_id: uuid(304),
    },
    {
      id: uuid(1005),
      gym_id: GYM_ID,
      email: 'ganesh@rangadegym.in',
      password: 'Staff@123',
      display_name: 'Ganesh Shinde',
      phone: '+919823011155',
      role: 'staff',
      account_status: 'active',
      member_id: null,
      staff_id: uuid(303),
    },
    {
      id: uuid(1004),
      gym_id: GYM_ID,
      email: 'member@rangadegym.in',
      password: 'Member@123',
      display_name: 'Rohan Patil',
      phone: '+919823011144',
      role: 'member',
      account_status: 'active',
      member_id: uuid(2003),
      staff_id: null,
    },
  ];

  const staff: StaffProfile[] = [
    {
      id: uuid(301),
      gym_id: GYM_ID,
      user_id: uuid(1002),
      staff_code: 'RG-ST-0001',
      full_name: 'Suresh Kadam',
      phone: '+919823011122',
      email: 'staff@rangadegym.in',
      designation: 'Gym Manager',
      joining_date: date(-380),
      employment_status: 'active',
      account_status: 'active',
      created_at: at(date(-380), '09:00'),
    },
    {
      id: uuid(302),
      gym_id: GYM_ID,
      user_id: uuid(1003),
      staff_code: 'RG-ST-0002',
      full_name: 'Nikita Pawar',
      phone: '+919823011133',
      email: 'nikita@rangadegym.in',
      designation: 'Fitness Trainer',
      joining_date: date(-240),
      employment_status: 'active',
      account_status: 'active',
      created_at: at(date(-240), '09:00'),
    },
    {
      id: uuid(303),
      gym_id: GYM_ID,
      user_id: uuid(1005),
      staff_code: 'RG-ST-0003',
      full_name: 'Ganesh Shinde',
      phone: '+919823011155',
      email: 'ganesh@rangadegym.in',
      designation: 'Front Desk',
      joining_date: date(-120),
      employment_status: 'active',
      account_status: 'active',
      created_at: at(date(-120), '09:00'),
    },
    {
      id: uuid(304),
      gym_id: GYM_ID,
      user_id: uuid(1007),
      staff_code: 'RG-ST-0004',
      full_name: 'Mahesh Gore',
      phone: '+919823011166',
      email: 'mahesh@rangadegym.in',
      designation: 'Floor Trainer',
      joining_date: date(-90),
      employment_status: 'suspended',
      account_status: 'suspended',
      created_at: at(date(-90), '09:00'),
    },
  ];

  const memberSeed: Array<{
    name: string;
    phone: string;
    email: string | null;
    joinedOffset: number;
    emergencyName: string;
    emergencyPhone: string;
    preferred: Member['preferred_channel'];
    notes?: string;
  }> = [
    { name: 'Aarav Deshmukh', phone: '+919820000001', email: 'aarav.deshmukh@example.com', joinedOffset: -250, emergencyName: 'Smita Deshmukh', emergencyPhone: '+919820000101', preferred: 'whatsapp' },
    { name: 'Ishita Kulkarni', phone: '+919820000002', email: 'ishita.kulkarni@example.com', joinedOffset: -210, emergencyName: 'Manoj Kulkarni', emergencyPhone: '+919820000102', preferred: 'whatsapp' },
    { name: 'Rohan Patil', phone: '+919823011144', email: 'member@rangadegym.in', joinedOffset: -180, emergencyName: 'Sunita Patil', emergencyPhone: '+919820000103', preferred: 'whatsapp' },
    { name: 'Sneha Joshi', phone: '+919820000004', email: 'sneha.joshi@example.com', joinedOffset: -150, emergencyName: 'Anil Joshi', emergencyPhone: '+919820000104', preferred: 'email' },
    { name: 'Vikram Shinde', phone: '+919820000005', email: 'vikram.shinde@example.com', joinedOffset: -500, emergencyName: 'Kavita Shinde', emergencyPhone: '+919820000105', preferred: 'whatsapp' },
    { name: 'Priya Nair', phone: '+919820000006', email: 'priya.nair@example.com', joinedOffset: -130, emergencyName: 'Ramesh Nair', emergencyPhone: '+919820000106', preferred: 'whatsapp' },
    { name: 'Aditya Rane', phone: '+919820000007', email: 'aditya.rane@example.com', joinedOffset: -95, emergencyName: 'Shubhangi Rane', emergencyPhone: '+919820000107', preferred: 'email' },
    { name: 'Meera Bhosale', phone: '+919820000008', email: 'meera.bhosale@example.com', joinedOffset: -85, emergencyName: 'Dattatray Bhosale', emergencyPhone: '+919820000108', preferred: 'whatsapp' },
    { name: 'Kabir Shaikh', phone: '+919820000009', email: 'kabir.shaikh@example.com', joinedOffset: -70, emergencyName: 'Fatima Shaikh', emergencyPhone: '+919820000109', preferred: 'whatsapp' },
    { name: 'Ananya Pawar', phone: '+919820000010', email: 'ananya.pawar@example.com', joinedOffset: -60, emergencyName: 'Vishal Pawar', emergencyPhone: '+919820000110', preferred: 'email' },
    { name: 'Siddharth More', phone: '+919820000011', email: 'siddharth.more@example.com', joinedOffset: -190, emergencyName: 'Archana More', emergencyPhone: '+919820000111', preferred: 'whatsapp' },
    { name: 'Neha Chavan', phone: '+919820000012', email: 'neha.chavan@example.com', joinedOffset: -45, emergencyName: 'Prakash Chavan', emergencyPhone: '+919820000112', preferred: 'whatsapp' },
    { name: 'Rahul Gaikwad', phone: '+919820000013', email: 'rahul.gaikwad@example.com', joinedOffset: -330, emergencyName: 'Vaishali Gaikwad', emergencyPhone: '+919820000113', preferred: 'whatsapp' },
    { name: 'Tanvi Sawant', phone: '+919820000014', email: 'tanvi.sawant@example.com', joinedOffset: -100, emergencyName: 'Sandeep Sawant', emergencyPhone: '+919820000114', preferred: 'whatsapp' },
    { name: 'Arjun Kadam', phone: '+919820000015', email: 'arjun.kadam@example.com', joinedOffset: -360, emergencyName: 'Sadhana Kadam', emergencyPhone: '+919820000115', preferred: 'email' },
    { name: 'Pooja Jadhav', phone: '+919820000016', email: 'pooja.jadhav@example.com', joinedOffset: -28, emergencyName: 'Santosh Jadhav', emergencyPhone: '+919820000116', preferred: 'whatsapp' },
    { name: 'Omkar Wagh', phone: '+919820000017', email: 'omkar.wagh@example.com', joinedOffset: -75, emergencyName: 'Nanda Wagh', emergencyPhone: '+919820000117', preferred: 'whatsapp' },
    { name: 'Riya Sane', phone: '+919820000018', email: 'riya.sane@example.com', joinedOffset: -15, emergencyName: 'Prashant Sane', emergencyPhone: '+919820000118', preferred: 'whatsapp' },
    { name: 'Devendra Kale', phone: '+919820000019', email: 'devendra.kale@example.com', joinedOffset: -5, emergencyName: 'Usha Kale', emergencyPhone: '+919820000119', preferred: 'whatsapp' },
    { name: 'Shruti Marathe', phone: '+919820000020', email: 'shruti.marathe@example.com', joinedOffset: -2, emergencyName: 'Ajay Marathe', emergencyPhone: '+919820000120', preferred: 'email' },
  ];

  const members: Member[] = memberSeed.map((seed, index) => ({
    id: uuid(2000 + index + 1),
    gym_id: GYM_ID,
    member_code: `RG-${Number(date(seed.joinedOffset).slice(0, 4))}-${String(index + 1).padStart(4, '0')}`,
    auth_user_id: index === 2 ? uuid(1004) : null,
    full_name: seed.name,
    phone: seed.phone,
    email: seed.email,
    date_of_birth: `199${(index % 9) + 1}-${String((index % 12) + 1).padStart(2, '0')}-${String((index % 27) + 1).padStart(2, '0')}`,
    address: `${10 + index}, ${['Model Colony', 'Kothrud', 'Baner', 'Deccan', 'Viman Nagar'][index % 5]}, Pune`,
    emergency_contact_name: seed.emergencyName,
    emergency_contact_phone: seed.emergencyPhone,
    joined_on: date(seed.joinedOffset),
    photo_url: null,
    preferred_channel: seed.preferred,
    status: 'active',
    notes: seed.notes ?? null,
    deactivated_at: null,
    merged_into_member_id: null,
    created_at: at(date(seed.joinedOffset), '10:30'),
    updated_at: at(date(seed.joinedOffset), '10:30'),
  }));
  // Duplicate-mobile persona: an enquiry that reuses Aarav's number (family
  // phone), left for the admin to review or merge.
  members.push({
    ...members[0]!,
    id: uuid(2021),
    member_code: `RG-${Number(date(-3).slice(0, 4))}-0021`,
    auth_user_id: null,
    full_name: 'Aarav D. (enquiry)',
    email: null,
    date_of_birth: null,
    joined_on: date(-3),
    status: 'enquiry',
    notes: 'Walk-in enquiry using the same mobile number as RG member Aarav Deshmukh.',
    created_at: at(date(-3), '17:20'),
    updated_at: at(date(-3), '17:20'),
  });

  const invoiceCounters: Record<string, number> = {};
  const receiptCounters: Record<string, number> = {};
  const memberships: Membership[] = [];
  const invoices: Invoice[] = [];
  const payments: Payment[] = [];
  const receipts: Receipt[] = [];

  function nextInvoiceSequence(day: string): { fy: string; sequence: number } {
    const fy = financialYearFor(day);
    invoiceCounters[fy] = (invoiceCounters[fy] ?? 0) + 1;
    return { fy, sequence: invoiceCounters[fy] ?? 1 };
  }

  function nextReceiptSequence(day: string): { fy: string; sequence: number } {
    const fy = financialYearFor(day);
    receiptCounters[fy] = (receiptCounters[fy] ?? 0) + 1;
    return { fy, sequence: receiptCounters[fy] ?? 1 };
  }

  interface SeedMembershipOptions {
    memberIndex: number;
    planIndex: number;
    startOffset: number;
    discountMinor?: number;
    paidMinor?: number;
    mode?: Payment['mode'];
    paymentOffset?: number;
    status?: Membership['status'];
    notes?: string;
    disputed?: boolean;
  }

  function seedMembership(options: SeedMembershipOptions, sequence: number): Membership {
    const member = members[options.memberIndex];
    const plan = plans[options.planIndex];
    if (!member || !plan) throw new Error('Invalid demo seed reference');
    const start = date(options.startOffset);
    const end = computeMembershipEndDate(start, plan);
    const totals = computeInvoiceTotals({
      priceMinor: plan.price_minor,
      discountMinor: options.discountMinor ?? 0,
      taxRateBps: plan.tax_rate_bps,
      taxInclusive: plan.tax_inclusive,
    });
    const membershipId = uuid(5000 + sequence);
    const invoiceId = uuid(6000 + sequence);
    const invoiceDate = start > today ? today : start;
    const { fy, sequence: invoiceSeq } = nextInvoiceSequence(invoiceDate);
    const paid = Math.min(totals.totalMinor, options.paidMinor ?? totals.totalMinor);
    const balance = totals.totalMinor - paid;

    const invoice: Invoice = {
      id: invoiceId,
      gym_id: GYM_ID,
      member_id: member.id,
      membership_id: membershipId,
      invoice_no: invoiceNumber(fy, invoiceSeq),
      financial_year: fy,
      invoice_date: invoiceDate,
      status: 'finalised',
      member_name_snapshot: member.full_name,
      member_phone_snapshot: member.phone,
      member_address_snapshot: member.address,
      plan_name_snapshot: plan.name,
      service_period_start: start,
      service_period_end: end,
      taxable_minor: totals.taxableMinor,
      discount_minor: totals.discountMinor,
      tax_rate_bps: plan.tax_rate_bps,
      tax_minor: totals.taxMinor,
      total_minor: totals.totalMinor,
      amount_paid_minor: paid,
      balance_minor: balance,
      due_date: start,
      pdf_path: null,
      finalised_at: at(invoiceDate, '11:00'),
      cancelled_at: null,
      cancellation_reason: null,
      created_at: at(invoiceDate, '11:00'),
      member_code: member.member_code,
    };

    let receiptNo: string | null = null;
    if (paid > 0) {
      const receiptDate = date(options.startOffset + (options.paymentOffset ?? 0));
      const { fy: rfy, sequence: rseq } = nextReceiptSequence(receiptDate);
      receiptNo = receiptNumber(rfy, rseq);
      const paymentId = uuid(7000 + sequence);
      const payment: Payment = {
        id: paymentId,
        gym_id: GYM_ID,
        member_id: member.id,
        membership_id: membershipId,
        invoice_id: invoiceId,
        receipt_no: receiptNo,
        amount_minor: paid,
        mode: options.mode ?? 'upi',
        reference: options.mode === 'cash' ? null : `TXN${String(880000 + sequence)}`,
        status: 'paid',
        dispute_status: options.disputed ? 'open' : null,
        dispute_reason: options.disputed ? 'Member says the UPI debit was reversed by the bank.' : null,
        dispute_flagged_at: options.disputed ? at(date(-3), '11:00') : null,
        dispute_resolved_at: null,
        dispute_resolution_note: null,
        received_at: at(receiptDate, '12:15'),
        notes: options.disputed ? 'Member has raised a query with the bank.' : null,
        recorded_by: uuid(1001),
        recorded_by_name: 'Rangade Owner',
        reversed_at: null,
        reversal_reason: null,
        created_at: at(receiptDate, '12:15'),
        member_name: member.full_name,
        member_code: member.member_code,
        membership_plan_name: plan.name,
      };
      payments.push(payment);
      receipts.push({
        id: uuid(8000 + sequence),
        receipt_no: receiptNo,
        payment_id: paymentId,
        member_id: member.id,
        invoice_id: invoiceId,
        amount_minor: paid,
        issued_at: at(receiptDate, '12:15'),
        member_name: member.full_name,
        pdf_path: null,
      });
    }

    invoices.push(invoice);
    const status = options.status ?? 'active';
    const membership: Membership = {
      id: membershipId,
      gym_id: GYM_ID,
      member_id: member.id,
      plan_id: plan.id,
      plan_name: plan.name,
      start_date: start,
      end_date: end,
      due_date: start,
      price_minor: plan.price_minor,
      discount_minor: totals.discountMinor,
      tax_minor: totals.taxMinor,
      total_minor: totals.totalMinor,
      status,
      freeze_start: null,
      freeze_end: null,
      extension_days: 0,
      grace_days: plan.grace_days,
      renewed_from_id: null,
      notes: options.notes ?? null,
      created_at: at(start, '10:45'),
      updated_at: at(start, '10:45'),
      member_name: member.full_name,
      member_code: member.member_code,
      invoice,
      paid_minor: paid,
      outstanding_minor: balance,
      days_remaining: null,
      effective_status: status,
    };
    memberships.push(membership);
    return membership;
  }

  seedMembership({ memberIndex: 0, planIndex: 0, startOffset: -25, mode: 'upi' }, 1);
  seedMembership({ memberIndex: 1, planIndex: 1, startOffset: -80, paidMinor: 250_000, mode: 'cash', paymentOffset: 2 }, 2);
  seedMembership({ memberIndex: 2, planIndex: 1, startOffset: -60, mode: 'upi' }, 3);
  seedMembership({ memberIndex: 3, planIndex: 0, startOffset: -35, paidMinor: 0, mode: 'cash' }, 4);
  seedMembership({ memberIndex: 4, planIndex: 3, startOffset: -200, mode: 'bank_transfer' }, 5);
  seedMembership({ memberIndex: 5, planIndex: 0, startOffset: -40, mode: 'upi', disputed: true }, 6);
  seedMembership({ memberIndex: 6, planIndex: 2, startOffset: -30, paidMinor: 500_000, mode: 'card', paymentOffset: 1 }, 7);
  seedMembership({ memberIndex: 7, planIndex: 0, startOffset: 5, mode: 'upi', status: 'upcoming', paymentOffset: -1 }, 8);
  seedMembership({ memberIndex: 8, planIndex: 0, startOffset: -10, mode: 'cash' }, 9);
  seedMembership({ memberIndex: 9, planIndex: 1, startOffset: -60, mode: 'upi', status: 'on_hold', notes: 'Member requested a temporary hold while travelling.' }, 10);
  seedMembership({ memberIndex: 10, planIndex: 0, startOffset: -50, mode: 'cash' }, 11);
  seedMembership({ memberIndex: 12, planIndex: 3, startOffset: -330, mode: 'bank_transfer' }, 12);
  seedMembership({ memberIndex: 13, planIndex: 0, startOffset: -28, paidMinor: 0, mode: 'upi' }, 13);
  seedMembership({ memberIndex: 14, planIndex: 2, startOffset: -170, mode: 'card' }, 14);
  seedMembership({ memberIndex: 15, planIndex: 0, startOffset: -28, mode: 'upi' }, 15);
  seedMembership({ memberIndex: 16, planIndex: 0, startOffset: -33, paidMinor: 0, mode: 'cash' }, 16);
  seedMembership({ memberIndex: 17, planIndex: 0, startOffset: -15, mode: 'upi' }, 17);
  seedMembership({ memberIndex: 18, planIndex: 0, startOffset: -5, mode: 'cash' }, 18);
  seedMembership({ memberIndex: 19, planIndex: 1, startOffset: -2, mode: 'upi' }, 19);
  // Earlier cycles (appended last so notification fixtures keep their indexes):
  // members with more than one membership on record.
  seedMembership({ memberIndex: 0, planIndex: 0, startOffset: -56, mode: 'upi' }, 20);
  seedMembership({ memberIndex: 1, planIndex: 1, startOffset: -171, mode: 'cash' }, 21);
  seedMembership({ memberIndex: 4, planIndex: 2, startOffset: -390, mode: 'bank_transfer' }, 22);

  // Member 12 remains an enquiry; member 15 is cancelled.
  members[11]!.status = 'enquiry';
  members[14]!.status = 'cancelled';
  members[14]!.notes = 'Cancelled at member request. No refund applicable under the current policy.';

  const health: HealthDeclaration[] = [
    {
      id: uuid(9001),
      member_id: members[2]!.id,
      version: 1,
      injuries: 'Mild lower-back tightness after long periods of sitting.',
      physical_limitations: 'Avoid heavy axial loading on flare-up days.',
      allergies: 'None disclosed.',
      ongoing_conditions: 'None disclosed.',
      medical_clearance_note: null,
      emergency_contact_name: members[2]!.emergency_contact_name,
      emergency_contact_phone: members[2]!.emergency_contact_phone,
      privacy_acknowledged: true,
      acknowledgement_version: 'health-notice-v1',
      submitted_at: at(date(-180), '11:10'),
      submitted_by: uuid(1004),
      is_current: true,
      // Owner-review persona: flagged at submission, still awaiting the owner.
      requires_owner_review: true,
      flag_reason: 'Declaration mentions an injury, limitation or ongoing condition.',
      flagged_at: at(date(-180), '11:10'),
    },
    {
      id: uuid(9002),
      member_id: members[0]!.id,
      version: 1,
      injuries: 'Old ankle sprain (2023), fully recovered.',
      physical_limitations: null,
      allergies: 'Dust allergy.',
      ongoing_conditions: null,
      medical_clearance_note: null,
      emergency_contact_name: members[0]!.emergency_contact_name,
      emergency_contact_phone: members[0]!.emergency_contact_phone,
      privacy_acknowledged: true,
      acknowledgement_version: 'health-notice-v1',
      submitted_at: at(date(-250), '11:10'),
      submitted_by: uuid(1001),
      is_current: false,
    },
    {
      id: uuid(9003),
      member_id: members[0]!.id,
      version: 2,
      injuries: 'Old ankle sprain, no current restriction.',
      physical_limitations: 'Prefers low-impact warm-up.',
      allergies: 'Dust allergy.',
      ongoing_conditions: null,
      medical_clearance_note: 'Doctor clearance note on file (validated by owner).',
      emergency_contact_name: members[0]!.emergency_contact_name,
      emergency_contact_phone: members[0]!.emergency_contact_phone,
      privacy_acknowledged: true,
      acknowledgement_version: 'health-notice-v1',
      submitted_at: at(date(-120), '18:40'),
      submitted_by: uuid(1001),
      is_current: true,
    },
    {
      id: uuid(9004),
      member_id: members[7]!.id,
      version: 1,
      injuries: null,
      physical_limitations: null,
      allergies: 'Penicillin.',
      ongoing_conditions: 'Asthma — inhaler kept in bag.',
      medical_clearance_note: null,
      emergency_contact_name: members[7]!.emergency_contact_name,
      emergency_contact_phone: members[7]!.emergency_contact_phone,
      privacy_acknowledged: true,
      acknowledgement_version: 'health-notice-v1',
      submitted_at: at(date(-85), '10:00'),
      submitted_by: uuid(1001),
      is_current: true,
    },
  ];

  const preferences: NotificationPreferences[] = members.map((member, index) => ({
    member_id: member.id,
    whatsapp_enabled: index !== 3,
    email_enabled: Boolean(member.email) && index !== 8,
    service_updates: true,
    payment_reminders: true,
    rejoining_marketing: index !== 10,
    paused_until: index === 9 ? date(7) : null,
    pause_reason: index === 9 ? 'Member is travelling; reminders paused by admin.' : null,
  }));
  // Opted-out persona: Omkar Wagh withdrew all messaging consent.
  const optedOut = preferences[16];
  if (optedOut) {
    optedOut.whatsapp_enabled = false;
    optedOut.email_enabled = false;
    optedOut.service_updates = false;
    optedOut.payment_reminders = false;
    optedOut.rejoining_marketing = false;
  }
  const consentRecords: ConsentRecord[] = preferences.flatMap((pref, index) => {
    const entries = [
      ['notification_channel', 'whatsapp', pref.whatsapp_enabled],
      ['notification_channel', 'email', pref.email_enabled],
      ['service_updates', 'all', pref.service_updates],
      ['payment_reminders', 'all', pref.payment_reminders],
      ['rejoining_marketing', 'all', pref.rejoining_marketing],
    ] as const;
    return entries.map(([purpose, channel, choice], choiceIndex) => ({
      id: uuid(9700 + index * entries.length + choiceIndex), gym_id: GYM_ID,
      subject_id: members[index]!.id, purpose, channel, choice,
      wording_version: 'demo-fixture-v1', captured_at: at(date(-30), '10:00'), source: 'demo_fixture',
    }));
  });

  const templates = buildTemplates(today);
  const rules: ReminderRule[] = DEFAULT_REMINDER_RULES.map((rule, index) => ({
    id: uuid(9100 + index),
    ...rule,
  }));

  const outbox: NotificationOutboxItem[] = [];
  const attempts: NotificationAttempt[] = [];

  function seedNotification(input: {
    memberIndex: number;
    membershipIndex: number;
    category: NotificationOutboxItem['category'];
    channel: NotificationOutboxItem['channel'];
    offset: number;
    status: NotificationOutboxItem['status'];
    error?: string;
    deliveredOffset?: number;
  }, sequence: number): NotificationOutboxItem {
    const member = members[input.memberIndex]!;
    const membership = memberships[input.membershipIndex]!;
    const cycleKey = `${membership.id}:${membership.end_date}`;
    const id = uuid(9200 + sequence);
    const scheduled = at(date(input.offset), input.channel === 'email' ? '10:05' : '10:02');
    const item: NotificationOutboxItem = {
      id,
      member_id: member.id,
      member_name: member.full_name,
      member_code: member.member_code,
      membership_id: membership.id,
      category: input.category,
      channel: input.channel,
      template_key: `${input.channel}_${input.category}`,
      scheduled_at: scheduled,
      status: input.status,
      attempts: input.status === 'failed' ? 2 : input.status === 'scheduled' ? 0 : 1,
      max_attempts: 3,
      provider_message_id: input.status === 'sent' || input.status === 'delivered' ? `demo-${sequence}` : null,
      last_error: input.error ?? null,
      sent_at: ['sent', 'delivered'].includes(input.status) ? scheduled : null,
      delivered_at: input.status === 'delivered' ? at(date(input.deliveredOffset ?? input.offset), '10:04') : null,
      cancelled_at: input.status === 'cancelled' ? at(date(input.offset), '09:00') : null,
      cancel_reason: input.status === 'cancelled' ? 'Payment recorded for this billing cycle.' : null,
      cycle_key: cycleKey,
      idempotency_key: buildIdempotencyKey({
        gymId: GYM_ID,
        memberId: member.id,
        membershipId: membership.id,
        cycleStart: membership.start_date,
        trigger: input.category,
        anchor: membership.end_date,
        channel: input.channel,
        templateVersion: 1,
      }),
      anchor_kind: 'expiry',
      anchor_date: membership.end_date,
      created_at: at(date(input.offset - 1), '22:00'),
    };
    outbox.push(item);
    if (input.status !== 'scheduled') {
      attempts.push({
        id: uuid(9300 + sequence),
        outbox_id: id,
        provider: 'demo-simulator',
        attempt_number: 1,
        attempted_at: scheduled,
        result: input.status === 'failed' ? 'failed' : input.status === 'suppressed' ? 'suppressed' : 'accepted',
        error_code: input.error ? 'PROVIDER_TEMPORARY' : null,
        error_message: input.error ?? null,
        provider_message_id: item.provider_message_id,
      });
    }
    if (input.status === 'failed') {
      attempts.push({
        id: uuid(9350 + sequence),
        outbox_id: id,
        provider: 'demo-simulator',
        attempt_number: 2,
        attempted_at: at(date(input.offset), '10:12'),
        result: 'failed',
        error_code: 'PROVIDER_TEMPORARY',
        error_message: input.error ?? 'Provider timeout',
        provider_message_id: null,
      });
    }
    return item;
  }

  seedNotification({ memberIndex: 13, membershipIndex: 12, category: 'membership_due_4d', channel: 'whatsapp', offset: -1, status: 'delivered', deliveredOffset: -1 }, 1);
  seedNotification({ memberIndex: 13, membershipIndex: 12, category: 'membership_due_3d', channel: 'whatsapp', offset: 0, status: 'scheduled' }, 2);
  seedNotification({ memberIndex: 0, membershipIndex: 0, category: 'membership_due_4d', channel: 'whatsapp', offset: 1, status: 'scheduled' }, 3);
  seedNotification({ memberIndex: 0, membershipIndex: 0, category: 'membership_due_4d', channel: 'email', offset: 1, status: 'scheduled' }, 4);
  seedNotification({ memberIndex: 3, membershipIndex: 3, category: 'membership_expired', channel: 'whatsapp', offset: -5, status: 'delivered', deliveredOffset: -5 }, 5);
  seedNotification({ memberIndex: 3, membershipIndex: 3, category: 'membership_overdue', channel: 'whatsapp', offset: -2, status: 'failed', error: 'Provider returned HTTP 503. Retry scheduled.' }, 6);
  seedNotification({ memberIndex: 10, membershipIndex: 10, category: 'membership_rejoin_7d', channel: 'whatsapp', offset: -13, status: 'suppressed' }, 7);
  seedNotification({ memberIndex: 2, membershipIndex: 2, category: 'payment_receipt', channel: 'whatsapp', offset: -60, status: 'delivered', deliveredOffset: -60 }, 8);
  seedNotification({ memberIndex: 1, membershipIndex: 1, category: 'membership_due_4d', channel: 'email', offset: 1, status: 'scheduled' }, 9);
  seedNotification({ memberIndex: 16, membershipIndex: 15, category: 'membership_overdue', channel: 'email', offset: -1, status: 'sent' }, 10);
  seedNotification({ memberIndex: 15, membershipIndex: 14, category: 'payment_receipt', channel: 'email', offset: -28, status: 'delivered', deliveredOffset: -28 }, 11);
  seedNotification({ memberIndex: 5, membershipIndex: 5, category: 'membership_due_4d', channel: 'whatsapp', offset: -1, status: 'cancelled' }, 12);

  const attendance: AttendanceRecord[] = [];
  const corrections: AttendanceCorrection[] = [];
  const staffMembers = staff.filter((person) => person.employment_status === 'active');
  let attendanceSequence = 1;

  for (let dayOffset = -12; dayOffset <= 0; dayOffset += 1) {
    const day = date(dayOffset);
    const weekday = new Date(`${day}T00:00:00`).getDay();
    if (weekday === gym.settings.weekly_off_day) continue;
    for (const person of staffMembers) {
      if (dayOffset === -9 && person.staff_code === 'RG-ST-0003') continue; // leave below
      if (dayOffset === 0 && person.staff_code === 'RG-ST-0002') continue; // not checked in yet
      const late = person.staff_code === 'RG-ST-0003' || (person.staff_code === 'RG-ST-0002' && dayOffset % 3 === 0);
      const inTime = late ? '09:24' : '08:56';
      const outTime = dayOffset === -4 && person.staff_code === 'RG-ST-0002' ? null : '18:05';
      const record: AttendanceRecord = {
        id: uuid(9400 + attendanceSequence),
        gym_id: GYM_ID,
        staff_id: person.id,
        staff_name: person.full_name,
        staff_code: person.staff_code,
        attendance_date: day,
        check_in_at: at(day, inTime),
        check_out_at: outTime ? at(day, outTime) : null,
        status: late ? 'late' : 'present',
        worked_minutes: outTime ? (late ? 8 * 60 + 41 : 9 * 60 + 9) : null,
        is_corrected: false,
        correction_note: null,
        notes: null,
      };
      attendance.push(record);
      attendanceSequence += 1;
    }
  }
  const leaveDay = date(-9);
  attendance.push({
    id: uuid(9450),
    gym_id: GYM_ID,
    staff_id: staff[2]!.id,
    staff_name: staff[2]!.full_name,
    staff_code: staff[2]!.staff_code,
    attendance_date: leaveDay,
    check_in_at: null,
    check_out_at: null,
    status: 'leave',
    worked_minutes: null,
    is_corrected: false,
    correction_note: null,
    notes: 'Approved paid leave.',
  });
  const corrected = attendance.find((record) => record.attendance_date === date(-2) && record.staff_id === staff[2]!.id);
  if (corrected) {
    corrected.status = 'half_day';
    corrected.check_out_at = at(date(-2), '13:30');
    corrected.worked_minutes = 4 * 60 + 6;
    corrected.is_corrected = true;
    corrected.correction_note = 'Left early due to a family emergency; approved by owner.';
    corrections.push({
      id: uuid(9460),
      attendance_id: corrected.id,
      old_values: { status: 'present', check_out_at: at(date(-2), '18:05') },
      new_values: { status: 'half_day', check_out_at: at(date(-2), '13:30') },
      reason: 'Left early due to a family emergency; approved by owner.',
      corrected_by: uuid(1001),
      created_at: at(date(-1), '10:00'),
    });
  }

  const tasks: Task[] = [
    {
      id: uuid(9501),
      gym_id: GYM_ID,
      member_id: members[3]!.id,
      member_name: members[3]!.full_name,
      member_code: members[3]!.member_code,
      membership_id: memberships[3]!.id,
      assigned_to: uuid(1002),
      assignee_name: 'Suresh Kadam',
      task_type: 'renewal_follow_up',
      title: 'Follow up on expired membership and outstanding fee',
      description: 'Membership expired 5 days ago with ₹1,500 outstanding. Call after 6 pm.',
      due_date: date(0),
      status: 'open',
      priority: 'high',
      created_at: at(date(-5), '09:00'),
      completed_at: null,
    },
    {
      id: uuid(9502),
      gym_id: GYM_ID,
      member_id: members[2]!.id,
      member_name: members[2]!.full_name,
      member_code: members[2]!.member_code,
      membership_id: memberships[2]!.id,
      assigned_to: uuid(1002),
      assignee_name: 'Suresh Kadam',
      task_type: 'support_request',
      title: 'Member asked about a quarterly renewal',
      description: 'Rohan would like to know whether the quarterly plan can start next week. Reply with renewal options.',
      due_date: date(1),
      status: 'in_progress',
      priority: 'normal',
      created_at: at(date(-1), '17:20'),
      completed_at: null,
    },
    {
      id: uuid(9503),
      gym_id: GYM_ID,
      member_id: members[10]!.id,
      member_name: members[10]!.full_name,
      member_code: members[10]!.member_code,
      membership_id: memberships[10]!.id,
      assigned_to: uuid(1003),
      assignee_name: 'Nikita Pawar',
      task_type: 'renewal_follow_up',
      title: 'Rejoining follow-up for opted-out member',
      description: 'Member has opted out of marketing messages. Do not send WhatsApp follow-up; call only if operationally necessary.',
      due_date: date(2),
      status: 'open',
      priority: 'low',
      created_at: at(date(-3), '09:00'),
      completed_at: null,
    },
    {
      id: uuid(9504),
      gym_id: GYM_ID,
      member_id: members[1]!.id,
      member_name: members[1]!.full_name,
      member_code: members[1]!.member_code,
      membership_id: memberships[1]!.id,
      assigned_to: uuid(1002),
      assignee_name: 'Suresh Kadam',
      task_type: 'payment_follow_up',
      title: 'Collect pending balance before renewal',
      description: '₹1,500 remains on the current quarterly membership.',
      due_date: date(3),
      status: 'open',
      priority: 'normal',
      created_at: at(date(-2), '09:00'),
      completed_at: null,
    },
    {
      id: uuid(9505),
      gym_id: GYM_ID,
      member_id: members[0]!.id,
      member_name: members[0]!.full_name,
      member_code: members[0]!.member_code,
      membership_id: memberships[0]!.id,
      assigned_to: uuid(1002),
      assignee_name: 'Suresh Kadam',
      task_type: 'general',
      title: 'Confirm next month’s training slot',
      description: 'Member requested an evening slot after 7 pm.',
      due_date: date(-1),
      status: 'completed',
      priority: 'low',
      created_at: at(date(-6), '09:00'),
      completed_at: at(date(-1), '18:00'),
    },
  ];

  const audit: AuditLog[] = [
    {
      id: uuid(9601),
      actor_id: uuid(1001),
      actor_name: 'Rangade Owner',
      actor_role: 'admin',
      action: 'member.created',
      entity_type: 'member',
      entity_id: members[19]!.id,
      reason: null,
      context: { member_code: members[19]!.member_code },
      created_at: at(date(-2), '10:32'),
    },
    {
      id: uuid(9602),
      actor_id: uuid(1001),
      actor_name: 'Rangade Owner',
      actor_role: 'admin',
      action: 'payment.recorded',
      entity_type: 'payment',
      entity_id: payments[payments.length - 1]?.id ?? uuid(7000),
      reason: null,
      context: { amount_minor: payments[payments.length - 1]?.amount_minor ?? 0 },
      created_at: at(date(-2), '10:50'),
    },
    {
      id: uuid(9603),
      actor_id: uuid(1001),
      actor_name: 'Rangade Owner',
      actor_role: 'admin',
      action: 'attendance.corrected',
      entity_type: 'attendance_record',
      entity_id: corrected?.id ?? uuid(9400),
      reason: 'Left early due to a family emergency; approved by owner.',
      context: { original_status: 'present', new_status: 'half_day' },
      created_at: at(date(-1), '10:00'),
    },
    {
      id: uuid(9604),
      actor_id: uuid(1001),
      actor_name: 'Rangade Owner',
      actor_role: 'admin',
      action: 'report.exported',
      entity_type: 'report',
      entity_id: null,
      reason: null,
      context: { report: 'outstanding_fees', format: 'csv' },
      created_at: at(date(-1), '19:10'),
    },
    {
      id: uuid(9605),
      actor_id: uuid(1001),
      actor_name: 'Rangade Owner',
      actor_role: 'admin',
      action: 'health_declaration.viewed',
      entity_type: 'health_declaration',
      entity_id: health[2]!.id,
      reason: 'Reviewing medical clearance note before programme assignment.',
      context: { member_id: members[0]!.id },
      created_at: at(date(-120), '18:45'),
    },
    {
      id: uuid(9606),
      actor_id: uuid(1002),
      actor_name: 'Suresh Kadam',
      actor_role: 'staff',
      action: 'attendance.checked_in',
      entity_type: 'attendance_record',
      entity_id: attendance[0]?.id ?? uuid(9400),
      reason: null,
      context: {},
      created_at: at(date(0), '08:56'),
    },
  ];

  // Credit note on Sneha Joshi's pending invoice (goodwill for a closed week).
  const creditInvoice = invoices.find((invoice) => invoice.member_id === members[3]!.id && invoice.status === 'finalised');
  const creditFy = financialYearFor(date(-6));
  const adjustments: InvoiceAdjustment[] = creditInvoice
    ? [{
        id: uuid(9801),
        gym_id: GYM_ID,
        invoice_id: creditInvoice.id,
        invoice_no: creditInvoice.invoice_no,
        member_id: creditInvoice.member_id,
        member_name: members[3]!.full_name,
        member_code: members[3]!.member_code,
        adjustment_type: 'credit_note',
        adjustment_no: `RG/CN/${creditFy}/00001`,
        amount_minor: 25_000,
        reason: 'Gym closed for 5 days for floor repairs; pro-rata credit approved by owner.',
        balance_before_minor: creditInvoice.total_minor,
        balance_after_minor: creditInvoice.total_minor - 25_000,
        created_by: uuid(1001),
        created_by_name: 'Rangade Owner',
        created_at: at(date(-6), '12:00'),
      }]
    : [];

  const memberNotes: MemberNote[] = [
    {
      id: uuid(9811), gym_id: GYM_ID, member_id: members[0]!.id, category: 'front_desk',
      body: 'Prefers the 6:30 pm batch. Locker 14 assigned.', created_by: uuid(1005), created_by_name: 'Ganesh Shinde',
      created_at: at(date(-20), '18:40'), archived_at: null, archived_by: null, archive_reason: null,
    },
    {
      id: uuid(9812), gym_id: GYM_ID, member_id: members[2]!.id, category: 'follow_up',
      body: 'Asked about the quarterly plan price for renewal; call back next week.', created_by: uuid(1002), created_by_name: 'Suresh Kadam',
      created_at: at(date(-4), '10:15'), archived_at: null, archived_by: null, archive_reason: null,
    },
  ];

  const privacyRequests: PrivacyRequest[] = [
    {
      id: uuid(9821), gym_id: GYM_ID, member_id: members[2]!.id, member_name: members[2]!.full_name,
      member_code: members[2]!.member_code, request_type: 'correction',
      details: 'Please update my emergency contact phone number; the old one is no longer in use.',
      status: 'open', source: 'member_portal', submitted_at: at(date(-2), '21:05'), due_by: date(28),
      resolved_at: null, resolved_by_name: null, resolution_note: null,
    },
  ];

  const healthAccessLog: HealthAccessLogEntry[] = [
    {
      id: uuid(9831), member_id: members[0]!.id, member_name: members[0]!.full_name, member_code: members[0]!.member_code,
      accessed_by: uuid(1001), accessed_by_name: 'Rangade Owner', actor_role: 'admin', access_kind: 'profile_view',
      accessed_at: at(date(-120), '18:45'),
    },
    {
      id: uuid(9832), member_id: members[0]!.id, member_name: members[0]!.full_name, member_code: members[0]!.member_code,
      accessed_by: uuid(1003), accessed_by_name: 'Nikita Pawar', actor_role: 'staff', access_kind: 'history_view',
      accessed_at: at(date(-5), '07:30'),
    },
  ];

  const securityEvents: SecurityEvent[] = [
    {
      id: uuid(9841), event_type: 'login_failed', user_id: uuid(1007), display_name: 'Mahesh Gore',
      email: 'mahesh@rangadegym.in', reason: 'invalid_credentials', context: null, created_at: at(date(-1), '06:42'),
    },
    {
      id: uuid(9842), event_type: 'account_status_changed', user_id: uuid(1007), display_name: 'Mahesh Gore',
      email: 'mahesh@rangadegym.in', reason: null, context: { old_status: 'active', new_status: 'suspended' },
      created_at: at(date(-2), '20:10'),
    },
  ];

  const db: DemoDb = {
    version: 2,
    seeded_on: today,
    gym,
    profiles,
    members,
    staff,
    plans,
    memberships,
    payments,
    invoices,
    receipts,
    health,
    preferences,
    consent_records: consentRecords,
    templates,
    rules,
    outbox,
    attempts,
    attendance,
    corrections,
    tasks,
    audit,
    counters: {
      member_year: year,
      member_sequence: members.length,
      invoice: invoiceCounters,
      receipt: receiptCounters,
      credit_note: adjustments.length ? { [creditFy]: 1 } : {},
      debit_note: {},
    },
    session_email: null,
    adjustments,
    member_notes: memberNotes,
    privacy_requests: privacyRequests,
    health_access_log: healthAccessLog,
    security_events: securityEvents,
    attendance_settings: {
      shift_start: '06:00',
      late_after: gym.settings.attendance_late_after,
      split_shifts_enabled: gym.settings.split_shifts_enabled,
      second_shift_start: '16:00',
      second_shift_late_after: '16:15',
      half_day_hours: gym.settings.attendance_half_day_hours,
      weekly_off_day: gym.settings.weekly_off_day,
    },
  };

  refreshDerived(db);
  return db;
}

export function refreshDerived(db: DemoDb): void {
  const today = gymToday();
  const expiringDays = db.gym.settings.expiring_soon_days;

  // Mirrors invoice_recompute_balance(): balance = total + debit - credit - paid.
  for (const invoice of db.invoices) {
    const paid = db.payments
      .filter((payment) => payment.invoice_id === invoice.id && payment.status === 'paid')
      .reduce((total, payment) => total + payment.amount_minor, 0);
    const adjustments = (db.adjustments ?? []).filter((adjustment) => adjustment.invoice_id === invoice.id);
    const credit = adjustments.filter((a) => a.adjustment_type === 'credit_note').reduce((t, a) => t + a.amount_minor, 0);
    const debit = adjustments.filter((a) => a.adjustment_type === 'debit_note').reduce((t, a) => t + a.amount_minor, 0);
    const net = invoice.total_minor + debit - credit;
    invoice.amount_paid_minor = paid;
    invoice.credit_minor = credit;
    invoice.debit_minor = debit;
    if (invoice.status === 'cancelled') {
      invoice.balance_minor = 0;
      invoice.refund_due_minor = paid;
    } else {
      invoice.balance_minor = Math.max(0, net - paid);
      invoice.refund_due_minor = Math.max(0, paid - net);
    }
  }

  for (const membership of db.memberships) {
    const invoice = db.invoices.find((candidate) => candidate.membership_id === membership.id && candidate.status !== 'cancelled');
    if (invoice) {
      membership.invoice = invoice;
      membership.paid_minor = invoice.amount_paid_minor;
      membership.outstanding_minor = invoice.balance_minor;
    } else {
      membership.invoice = null;
      membership.paid_minor = 0;
      membership.outstanding_minor = 0;
    }
    const derived = deriveMembershipStatus({
      startDate: membership.start_date,
      endDate: membership.end_date,
      graceDays: membership.grace_days,
      expiringSoonDays: expiringDays,
      today,
      freezeStart: membership.freeze_start,
      freezeEnd: membership.freeze_end,
      onHold: membership.status === 'on_hold',
      cancelled: membership.status === 'cancelled',
    });
    membership.effective_status = derived.status;
    membership.days_remaining = derived.daysRemaining;
    if (!['on_hold', 'cancelled'].includes(membership.status)) {
      membership.status = derived.status;
    }
  }

  for (const member of db.members) {
    if (member.status === 'cancelled' || member.status === 'enquiry') continue;
    const memberMemberships = db.memberships
      .filter((membership) => membership.member_id === member.id && membership.status !== 'cancelled')
      .sort((a, b) => b.end_date.localeCompare(a.end_date));
    const current = memberMemberships[0];
    if (!current) {
      member.status = 'enquiry';
      continue;
    }
    if (current.status === 'on_hold') {
      member.status = 'on_hold';
    } else if (current.effective_status === 'expired') {
      member.status = 'expired';
    } else if (current.effective_status === 'expiring_soon') {
      member.status = 'expiring_soon';
    } else if (current.effective_status === 'upcoming') {
      member.status = member.status === 'expired' ? 'expired' : 'active';
    } else {
      member.status = 'active';
    }
  }

  for (const person of db.staff) {
    const profile = db.profiles.find((candidate) => candidate.staff_id === person.id);
    person.account_status = profile?.account_status ?? 'deactivated';
  }
}

function buildTemplates(today: string): NotificationTemplate[] {
  const created = new Date(`${today}T09:00:00+05:30`).toISOString();
  const definitions: Array<{
    key: NotificationTemplate['template_key'];
    name: string;
    whatsapp: string;
    subject: string;
    email: string;
    marketing?: boolean;
  }> = [
    {
      key: 'welcome',
      name: 'Welcome message',
      whatsapp: 'Hello {{member_name}}, welcome to {{gym_name}}. Your member ID is {{member_code}}. We are glad to have you with us.',
      subject: 'Welcome to Rangade Gymnasium',
      email: 'Hello {{member_name}},\n\nWelcome to {{gym_name}}. Your member ID is {{member_code}}.\n\nYour member account gives you access to your membership details, payments and receipts. If you need anything, contact us at {{gym_phone}}.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'membership_due_4d',
      name: '4 days before expiry',
      whatsapp: 'Hello {{member_name}}, your membership at {{gym_name}} is due to expire on {{expiry_date}}. Outstanding balance: {{balance}}. Please contact {{gym_phone}} to renew.',
      subject: 'Your Rangade Gymnasium membership expires in 4 days',
      email: 'Hello {{member_name}},\n\nYour membership at {{gym_name}} is due to expire on {{expiry_date}}.\n\nOutstanding balance: {{balance}}\n\nPlease contact the gym on {{gym_phone}} to complete your renewal or payment.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'membership_due_3d',
      name: '3 days before expiry',
      whatsapp: 'Hello {{member_name}}, a reminder that your {{gym_name}} membership expires on {{expiry_date}}. Balance due: {{balance}}. Call {{gym_phone}} for help with renewal.',
      subject: 'Reminder: membership expires in 3 days',
      email: 'Hello {{member_name}},\n\nThis is a reminder that your membership at {{gym_name}} expires on {{expiry_date}}.\n\nOutstanding balance: {{balance}}\n\nPlease contact us on {{gym_phone}} if you would like help with renewal.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'membership_due_date',
      name: 'Fee due date',
      whatsapp: 'Hello {{member_name}}, your membership fee is due today at {{gym_name}}. Outstanding balance: {{balance}}. Please contact {{gym_phone}} to complete the payment.',
      subject: 'Membership fee due today',
      email: 'Hello {{member_name}},\n\nYour membership fee is due today at {{gym_name}}.\n\nOutstanding balance: {{balance}}\n\nPlease contact the gym on {{gym_phone}} to complete your payment.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'membership_overdue',
      name: 'Overdue balance reminder',
      whatsapp: 'Hello {{member_name}}, our records show an outstanding balance of {{balance}} on your {{gym_name}} membership that expired on {{expiry_date}}. Please contact {{gym_phone}} to settle or renew.',
      subject: 'Outstanding membership balance',
      email: 'Hello {{member_name}},\n\nOur records show an outstanding balance of {{balance}} on your membership that ended on {{expiry_date}}.\n\nIf you have already paid, please share the payment reference with us. Otherwise, contact {{gym_phone}} to settle the balance or discuss renewal.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'membership_expired',
      name: 'Membership expiry notice',
      whatsapp: 'Hello {{member_name}}, your membership at {{gym_name}} expired on {{expiry_date}}. We would be happy to help you renew. Call {{gym_phone}}.',
      subject: 'Your membership has expired',
      email: 'Hello {{member_name}},\n\nYour membership at {{gym_name}} expired on {{expiry_date}}.\n\nWe would be happy to welcome you back. Contact us on {{gym_phone}} to renew your membership.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'membership_rejoin_7d',
      name: 'Rejoining follow-up (7 days)',
      whatsapp: 'Hello {{member_name}}, we hope you are doing well. Your membership at {{gym_name}} ended on {{expiry_date}}. Would you like to restart? Call {{gym_phone}}. Reply STOP to opt out of renewal messages.',
      subject: 'Would you like to restart your membership?',
      email: 'Hello {{member_name}},\n\nWe hope you are doing well. Your membership at {{gym_name}} ended on {{expiry_date}}.\n\nWould you like to restart? Contact us on {{gym_phone}} and we will help you choose a plan.\n\nIf you do not wish to receive renewal messages, reply to this email and let us know.\n\nThank you,\n{{gym_name}}',
      marketing: true,
    },
    {
      key: 'membership_rejoin_final',
      name: 'Final rejoining follow-up (21 days)',
      whatsapp: 'Hello {{member_name}}, a final note from {{gym_name}}. If you would like to restart your membership, call {{gym_phone}}. Reply STOP to opt out.',
      subject: 'A final note from Rangade Gymnasium',
      email: 'Hello {{member_name}},\n\nThis is a final note from {{gym_name}}. If you would like to restart your membership, contact us on {{gym_phone}} and we will be glad to help.\n\nIf you do not wish to receive renewal messages, reply to this email and let us know.\n\nThank you,\n{{gym_name}}',
      marketing: true,
    },
    {
      key: 'payment_receipt',
      name: 'Payment receipt',
      whatsapp: 'Hello {{member_name}}, we have received {{amount_paid}} for your {{gym_name}} membership. Receipt: {{receipt_no}}. Thank you.',
      subject: 'Payment receipt from Rangade Gymnasium',
      email: 'Hello {{member_name}},\n\nWe have received {{amount_paid}} for your membership at {{gym_name}}.\n\nReceipt number: {{receipt_no}}\n\nYou can view and download your receipt from your member account.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'invoice_ready',
      name: 'Invoice available',
      whatsapp: 'Hello {{member_name}}, your invoice {{invoice_no}} from {{gym_name}} is ready. Open your member account to download it.',
      subject: 'Your invoice is available',
      email: 'Hello {{member_name}},\n\nYour invoice {{invoice_no}} from {{gym_name}} is ready.\n\nYou can view and download it securely from your member account.\n\nThank you,\n{{gym_name}}',
    },
    {
      key: 'renewal_confirmed',
      name: 'Renewal confirmed',
      whatsapp: 'Hello {{member_name}}, your membership at {{gym_name}} has been renewed until {{expiry_date}}. Thank you for training with us.',
      subject: 'Membership renewed',
      email: 'Hello {{member_name}},\n\nYour membership at {{gym_name}} has been renewed until {{expiry_date}}.\n\nThank you for training with us.\n\n{{gym_name}}',
    },
    {
      key: 'renewal_request',
      name: 'Renewal request received',
      whatsapp: 'Hello {{member_name}}, we have received your renewal request. The {{gym_name}} team will contact you shortly.',
      subject: 'We received your renewal request',
      email: 'Hello {{member_name}},\n\nWe have received your renewal request. The {{gym_name}} team will contact you shortly.\n\nThank you,\n{{gym_name}}',
    },
  ];

  const templates: NotificationTemplate[] = [];
  let sequence = 0;
  for (const definition of definitions) {
    for (const channel of ['whatsapp', 'email'] as const) {
      sequence += 1;
      templates.push({
        id: uuid(9700 + sequence),
        channel,
        template_key: definition.key,
        name: `${definition.name} (${channel === 'whatsapp' ? 'WhatsApp' : 'Email'})`,
        provider_template_name: channel === 'whatsapp' ? `rangade_${definition.key}` : null,
        language: 'en',
        subject: channel === 'email' ? definition.subject : null,
        body: channel === 'whatsapp' ? definition.whatsapp : definition.email,
        version: 1,
        is_active: true,
        approved_at: channel === 'whatsapp' ? null : created,
      });
    }
  }
  return templates;
}

export function formatSeedDate(value: string): string {
  return formatDate(value, 'dd MMM yyyy');
}

export function seedIdempotencyKey(
  membership: Membership,
  memberId: string,
  category: NotificationOutboxItem['category'],
  channel: NotificationOutboxItem['channel'],
): string {
  return buildIdempotencyKey({
    gymId: GYM_ID,
    memberId,
    membershipId: membership.id,
    cycleStart: membership.start_date,
    trigger: category,
    anchor: membership.end_date,
    channel,
    templateVersion: 1,
  });
}
