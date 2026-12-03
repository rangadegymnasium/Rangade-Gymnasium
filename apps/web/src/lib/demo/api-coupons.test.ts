import { beforeEach, describe, expect, it } from 'vitest';
import { demoApi, resetDemoDb } from '@/lib/demo';

async function signIn(email: string, password: string) {
  await demoApi.auth.signIn(email, password);
}

describe('demo coupons adapter', () => {
  beforeEach(async () => {
    resetDemoDb();
    await signIn('admin@rangadegym.in', 'Admin@123');
  });

  it('seeds three coupons and lists them for admins', async () => {
    const page = await demoApi.coupons.list({});
    expect(page.rows.map((c) => c.code).sort()).toEqual(['FESTIVE15', 'RENEW500', 'WELCOME10']);
  });

  it('applies a coupon on membership creation and enforces per-member limits', async () => {
    const plans = await demoApi.plans.list(false);
    const plan = plans[0]!;
    const members = await demoApi.members.list({});
    const member = members.rows.find((m) => m.status === 'enquiry') ?? members.rows[0]!;
    const quote = await demoApi.coupons.quote({ code: 'welcome10', plan_id: plan.id, member_id: member.id, kind: 'new' });
    expect(quote.valid).toBe(true);
    expect(quote.discount_minor).toBe(Math.min(Math.floor(plan.price_minor / 10), 100000));

    const saved = await demoApi.coupons.save({ code: 'ONCEONLY', kind: 'flat', amount_minor: 10000, applies_to: 'both', per_member_limit: 1 });
    expect(saved.status).toBe('active');
    const far = '2030-01-01';
    const membership = await demoApi.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: far, coupon_code: 'onceonly' });
    expect(membership.discount_minor).toBe(10000);
    const again = await demoApi.coupons.quote({ code: 'ONCEONLY', plan_id: plan.id, member_id: member.id, kind: 'new' });
    expect(again).toMatchObject({ valid: false, reason_code: 'per_member_limit_reached' });
    expect(await demoApi.coupons.redemptions(saved.id)).toHaveLength(1);

    await expect(
      demoApi.memberships.create({ member_id: member.id, plan_id: plan.id, start_date: '2031-01-01', coupon_code: 'WELCOME10', discount_minor: 100 }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('blocks staff from managing coupons but allows quotes', async () => {
    await signIn('staff@rangadegym.in', 'Staff@123');
    await expect(demoApi.coupons.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(demoApi.coupons.save({ code: 'NOPE1', kind: 'flat', amount_minor: 100, applies_to: 'both' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const plan = (await demoApi.plans.list(false))[0]!;
    const quote = await demoApi.coupons.quote({ code: 'WELCOME10', plan_id: plan.id, kind: 'new' });
    expect(quote.valid).toBe(true);
  });
});
