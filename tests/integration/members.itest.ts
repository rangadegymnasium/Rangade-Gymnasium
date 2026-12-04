import { beforeAll, describe, expect, it } from 'vitest';
import { supabaseApi as api } from '@/lib/api/supabase';
import { ApiError } from '@/lib/api/errors';
import { createMember, createMemberWithLogin, createPlan, createStaffWithLogin, memberInput } from './fixtures';
import { signInAs, signInAsOwner, sql, today } from './harness';

describe('members', () => {
  beforeAll(() => signInAsOwner());

  it('creates a member and reports duplicates by phone', async () => {
    signInAsOwner();
    const input = memberInput({ full_name: 'Duplicate Source', email: 'dup.source@it.test' });
    const first = await api.members.create(input);
    expect(first.member.id).toBeTruthy();
    expect(first.member.member_code).toMatch(/\S/);
    expect(first.member.full_name).toBe('Duplicate Source');
    expect(first.duplicates).toEqual([]);

    const dupes = await api.members.duplicates(input.phone);
    expect(dupes.map((d) => d.id)).toContain(first.member.id);
    expect(dupes[0]).toHaveProperty('match_reason');

    const err = await api.members.create({ ...input, full_name: 'Duplicate Again' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('DUPLICATE_MEMBER');

    const forced = await api.members.create({ ...input, full_name: 'Duplicate Forced', allow_duplicate: true, duplicate_override_reason: 'Sibling shares the family phone' });
    expect(forced.member.id).not.toBe(first.member.id);
    expect(forced.duplicates.map((d) => d.id)).toContain(first.member.id);
  });

  it('lists with filters, search, sort and paging', async () => {
    const a = await createMember({ full_name: 'Zed Filterable' });
    await createMember({ full_name: 'Amy Filterable' });
    const page = await api.members.list({ search: 'Filterable', sort: 'name', page: 1, page_size: 1 });
    expect(page.total).toBe(2);
    expect(page.rows).toHaveLength(1);
    expect(page.page_size).toBe(1);
    expect(page.rows[0]!.full_name).toBe('Amy Filterable');
    const byPhone = await api.members.list({ search: a.phone.slice(-6) });
    expect(byPhone.rows.map((r) => r.id)).toContain(a.id);
    const none = await api.members.list({ search: 'Filterable', membership_state: 'active' });
    expect(none.total).toBe(0);
    const statusAll = await api.members.list({ status: 'all', search: 'Filterable' });
    expect(statusAll.total).toBe(2);
    const row = page.rows[0]!;
    for (const key of ['id', 'member_code', 'full_name', 'phone', 'status', 'joined_on', 'outstanding_minor', 'auth_linked'] as const) {
      expect(row).toHaveProperty(key);
    }
  });

  it('returns member detail with memberships, payments and invoices', async () => {
    const member = await createMember({ full_name: 'Detail Member' });
    const plan = await createPlan();
    await api.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    const detail = await api.members.get(member.id);
    expect(detail.id).toBe(member.id);
    expect(detail.memberships).toHaveLength(1);
    expect(detail.current_membership?.plan_id).toBe(plan.id);
    expect(detail.invoices).toHaveLength(1);
    expect(detail.outstanding_minor).toBe(150000);
    expect(Array.isArray(detail.payments)).toBe(true);
    expect(Array.isArray(detail.tasks)).toBe(true);
  });

  it('updates, notes and deactivates', async () => {
    const member = await createMember({ full_name: 'Update Me' });
    const updated = await api.members.update(member.id, { full_name: 'Updated Name', address: 'Flat 1' });
    expect(updated.full_name).toBe('Updated Name');
    const note = await api.members.addNote(member.id, 'Prefers evening slots', 'front_desk');
    expect(note.body).toBe('Prefers evening slots');
    expect((await api.members.notes(member.id)).map((n) => n.id)).toContain(note.id);
    const archived = await api.members.archiveNote(note.id, 'Outdated');
    expect(archived.id).toBe(note.id);
    expect(await api.members.notes(member.id)).toHaveLength(0);
    await api.members.deactivate(member.id, 'Moved away from the city');
    expect((await api.members.get(member.id)).status).toBe('cancelled');
  });

  it('merges a duplicate into the surviving record', async () => {
    const plan = await createPlan();
    const source = await createMember({ full_name: 'Merge Source' });
    const target = await createMember({ full_name: 'Merge Target' });
    await api.memberships.create({ member_id: source.id, plan_id: plan.id, start_date: today(), create_invoice: true });
    await api.members.merge(source.id, target.id, 'Same person registered twice');
    const merged = await api.members.get(target.id);
    expect(merged.memberships).toHaveLength(1);
    expect(merged.invoices).toHaveLength(1);
    const old = await api.members.get(source.id);
    expect(old.status).toBe('cancelled');
    expect(old.merged_into_member_id).toBe(target.id);
  });

  it('member login created through the adapter links and bootstraps as member', async () => {
    const { member, userId } = await createMemberWithLogin('Linked Member');
    expect(sql(`select auth_user_id from members where id = '${member.id}'`)).toBe(userId);
    signInAs(userId);
    const state = await api.bootstrap();
    expect(state.user?.role).toBe('member');
    expect(state.member?.id).toBe(member.id);
  });

  it('staff sees the staff-safe summary but not member detail finance', async () => {
    const member = await createMember({ full_name: 'Staff View Member' });
    const { userId } = await createStaffWithLogin('Viewer Staff');
    signInAs(userId);
    const summary = await api.members.staffSummary(member.id);
    expect(summary).toBeTruthy();
    expect(JSON.stringify(summary)).not.toMatch(/outstanding_minor|total_paid_minor/);
    const list = await api.members.list({ search: 'Staff View Member' });
    expect(list.total).toBe(1);
    signInAsOwner();
  });
});
