import type React from 'react';
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Mail, MessageCircle, Phone, RefreshCcw } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate } from '@/lib/dates';
import { displayPhone, whatsappRecipient } from '@/lib/phone';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { Button, Card, Input, Notice, PageHeader, RadioGroup, SectionHeader, Skeleton, StatusChip, Textarea, toast } from '@/components/ui';
import { RequestList, hasOpenRenewal } from './requests';
import { memberKeys, useGymContact, useMemberRequests, usePortalSummary } from './shared';

const schema = z
  .object({
    kind: z.enum(['renewal', 'support']),
    subject: z.string().trim().max(120, 'Keep the subject under 120 characters'),
    message: z.string().trim().max(1000, 'Keep it under 1000 characters'),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'support' && v.subject.length < 3) ctx.addIssue({ code: 'custom', path: ['subject'], message: 'Add a short subject' });
    if (v.kind === 'support' && v.message.length < 10) ctx.addIssue({ code: 'custom', path: ['message'], message: 'Tell us a little more (at least 10 characters)' });
    if (v.kind === 'renewal' && v.message.length < 3) ctx.addIssue({ code: 'custom', path: ['message'], message: 'Tell us which plan you are interested in' });
  });
type Values = z.infer<typeof schema>;

export default function MemberSupport() {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const once = useSingleFlight();
  const summary = usePortalSummary();
  const gym = useGymContact();
  const requests = useMemberRequests();
  const openRenewal = hasOpenRenewal(requests.data);

  const { register, handleSubmit, watch, setValue, reset, formState: { errors } } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { kind: params.get('type') === 'renewal' ? 'renewal' : 'support', subject: '', message: '' },
  });
  const kind = watch('kind');

  useEffect(() => {
    if (params.get('type') === 'renewal') setValue('kind', 'renewal');
  }, [params, setValue]);

  const send = useMutation({
    mutationFn: (v: Values) => (v.kind === 'renewal' ? api.memberPortal.requestRenewal(v.message.trim()) : api.memberPortal.supportRequest(v.subject.trim(), v.message.trim())),
    meta: { silentError: true },
    onSuccess: (_task, v) => {
      toast.success(v.kind === 'renewal' ? 'Renewal request sent' : 'Message sent', { description: 'The gym team will get back to you soon.' });
      reset({ kind: v.kind, subject: '', message: '' });
      void qc.invalidateQueries({ queryKey: memberKeys.requests });
      void qc.invalidateQueries({ queryKey: memberKeys.notifications });
    },
  });

  const m = summary.data?.membership;
  const phone = gym.data?.settings?.support_phone || gym.data?.phone;
  const email = gym.data?.settings?.support_email || gym.data?.email;
  const wa = phone ? whatsappRecipient(phone) : null;

  return (
    <div className="space-y-6">
      <PageHeader title="Renewal & support" description="Ask the gym for a renewal or help with anything" />

      {/* lg+: request form on the left; plan, contact options and request status on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="min-w-0 space-y-6 lg:order-2">
      {/* Expiry context */}
      {summary.isPending ? (
        <Skeleton className="h-24 rounded-[28px]" />
      ) : m ? (
        <div className="flex items-center gap-4 rounded-[28px] border border-white/5 bg-surface p-5">
          <span aria-hidden className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-brand/15 text-brand"><CalendarClock className="size-6" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-lg font-semibold">{m.plan_name}</p>
            <p className="text-sm text-muted">{(m.days_remaining ?? 0) < 0 ? 'Ended' : 'Ends'} <span className="tabular text-fg">{formatDate(m.end_date)}</span></p>
          </div>
          <StatusChip status={m.effective_status} kind="membership" />
        </div>
      ) : null}

      {/* Contact options */}
      <section aria-labelledby="contact-gym">
        <SectionHeader title={<span id="contact-gym">Contact the gym</span>} />
        {gym.isPending ? (
          <Skeleton className="h-20 rounded-[24px]" />
        ) : (
          <div className="grid grid-cols-3 gap-3">
            <ContactTile href={phone ? `tel:${phone}` : undefined} icon={<Phone />} label="Call" detail={phone ? displayPhone(phone) : 'Not listed'} />
            <ContactTile href={wa ? `https://wa.me/${wa}` : undefined} icon={<MessageCircle />} label="WhatsApp" detail={wa ? 'Chat' : 'Not listed'} external />
            <ContactTile href={email ? `mailto:${email}` : undefined} icon={<Mail />} label="Email" detail={email ?? 'Not listed'} />
          </div>
        )}
      </section>

      </div>
      {/* Request form */}
      <section aria-labelledby="send-request" className="min-w-0 lg:order-1 lg:row-span-2">
        <SectionHeader title={<span id="send-request">Send a request</span>} description="This creates a follow-up for the gym team. Payments are made at the gym." />
        <Card className="rounded-[28px] border-white/5">
          <form noValidate onSubmit={handleSubmit((v) => once(() => send.mutateAsync(v)))} className="space-y-4">
            <RadioGroup
              name="request-kind"
              label="What do you need?"
              required
              value={kind}
              onChange={(v) => setValue('kind', v as Values['kind'], { shouldValidate: false })}
              options={[
                { value: 'renewal', label: 'Renew my membership', description: 'We’ll confirm the plan and fee with you.' },
                { value: 'support', label: 'Something else', description: 'Questions about fees, timings or your account.' },
              ]}
            />
            {kind === 'renewal' && openRenewal && (
              <Notice tone="info" icon={<RefreshCcw />} title="You already have a renewal request open">
                Sent on <span className="tabular">{formatDate(openRenewal.created_at)}</span>. You can still add another note if something has changed.
              </Notice>
            )}
            {kind === 'support' && <Input label="Subject" required {...register('subject')} error={errors.subject?.message} />}
            <Textarea
              label={kind === 'renewal' ? 'Message to the gym' : 'How can we help?'}
              required
              rows={4}
              placeholder={kind === 'renewal' ? 'e.g. I’d like to renew the quarterly plan from next month.' : 'Describe your question.'}
              hint="Please don’t include health details here."
              {...register('message')}
              error={errors.message?.message}
            />
            {send.isError && <Notice tone="danger" title="Not sent">{userMessageForError(send.error)} Nothing was recorded — please try again.</Notice>}
            <Button type="submit" size="lg" fullWidth loading={send.isPending} loadingText="Sending…">
              {kind === 'renewal' ? 'Send renewal request' : 'Send message'}
            </Button>
          </form>
        </Card>
      </section>

      <section aria-labelledby="request-status" className="min-w-0 lg:order-3">
        <SectionHeader title={<span id="request-status">Your requests</span>} />
        <Card padding="none" className="overflow-hidden rounded-[28px] border-white/5">
          <RequestList />
        </Card>
      </section>
      </div>
    </div>
  );
}

function ContactTile({ href, icon, label, detail, external }: { href?: string; icon: React.ReactNode; label: string; detail: string; external?: boolean }) {
  const body = (
    <>
      <span aria-hidden className="flex size-10 items-center justify-center rounded-full bg-surface-raised text-fg [&>svg]:size-5">{icon}</span>
      <span className="mt-2 block text-sm font-semibold">{label}</span>
      <span className="block w-full truncate text-[11px] text-muted tabular">{detail}</span>
    </>
  );
  const cls = 'focus-ring flex min-h-24 flex-col items-center justify-center rounded-[24px] border border-white/5 bg-surface p-3 text-center';
  if (!href) return <div className={`${cls} opacity-60`} aria-disabled>{body}</div>;
  return (
    <a href={href} className={`${cls} transition-colors hover:bg-surface-raised`} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      {body}
    </a>
  );
}
