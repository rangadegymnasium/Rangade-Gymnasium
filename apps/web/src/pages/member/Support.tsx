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
import { T, translate, useT } from '@/lib/i18n';
import { displayPhone, whatsappRecipient } from '@/lib/phone';
import { useSingleFlight } from '@/hooks/useSingleFlight';
import { Button, Card, Input, Notice, PageHeader, RadioGroup, SectionHeader, Skeleton, StatusChip, Textarea, toast } from '@/components/ui';
import { RequestList, hasOpenRenewal } from './requests';
import { glowCta, memberKeys, useGymContact, useMemberRequests, usePortalSummary } from './shared';
import { SectionTitle } from '@/components/member-ui';

const schema = z
  .object({
    kind: z.enum(['renewal', 'support']),
    subject: z.string().trim().max(120, { error: () => translate('member.support.subjectTooLong') }),
    message: z.string().trim().max(1000, { error: () => translate('member.requests.messageTooLong') }),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'support' && v.subject.length < 3) ctx.addIssue({ code: 'custom', path: ['subject'], message: translate('member.support.subjectRequired') });
    if (v.kind === 'support' && v.message.length < 10) ctx.addIssue({ code: 'custom', path: ['message'], message: translate('member.support.messageTooShort') });
    if (v.kind === 'renewal' && v.message.length < 3) ctx.addIssue({ code: 'custom', path: ['message'], message: translate('member.requests.messageTooShort') });
  });
type Values = z.infer<typeof schema>;

export default function MemberSupport() {
  const t = useT();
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
      toast.success(v.kind === 'renewal' ? t('member.requests.renewalSent') : t('member.support.messageSent'), { description: t('member.support.sentHint') });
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
      <PageHeader title={t('member.support.title')} description={t('member.support.description')} />

      {/* lg+: request form on the left; plan, contact options and request status on the right. */}
      <div className="space-y-6 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="min-w-0 space-y-6 lg:order-2">
      {/* Expiry context */}
      {summary.isPending ? (
        <Skeleton className="h-24 rounded-[28px]" />
      ) : m ? (
        <div className="flex items-center gap-4 rounded-[28px] border border-white/5 bg-surface p-5">
          <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-surface-raised text-brand"><CalendarClock className="size-6" /></span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-display text-lg font-semibold">{m.plan_name}</p>
            <p className="text-sm text-muted"><T k={(m.days_remaining ?? 0) < 0 ? 'member.support.endedOn' : 'member.membership.endsOn'} values={{ date: <span className="tabular text-fg">{formatDate(m.end_date)}</span> }} /></p>
          </div>
          <StatusChip status={m.effective_status} kind="membership" />
        </div>
      ) : null}

      {/* Contact options */}
      <section aria-labelledby="contact-gym">
        <SectionTitle id="contact-gym">{t('member.membership.contactGym')}</SectionTitle>
        {gym.isPending ? (
          <Skeleton className="h-20 rounded-[24px]" />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <ContactTile href={phone ? `tel:${phone}` : undefined} icon={<Phone className="text-brand" />} label={t('member.support.call')} detail={phone ? displayPhone(phone) : t('member.support.notListed')} />
            <ContactTile href={wa ? `https://wa.me/${wa}` : undefined} icon={<MessageCircle className="text-glow-mint" />} label="WhatsApp" detail={wa ? t('member.support.chat') : t('member.support.notListed')} external />
            <ContactTile href={email ? `mailto:${email}` : undefined} icon={<Mail className="text-teal" />} label={t('member.shared.channel.email')} detail={email ?? t('member.support.notListed')} />
          </div>
        )}
      </section>

      </div>
      {/* Request form */}
      <section aria-labelledby="send-request" className="min-w-0 lg:order-1 lg:row-span-2">
        <SectionHeader title={<span id="send-request">{t('member.support.sendRequest')}</span>} description={t('member.support.sendRequestHint')} />
        <Card className="rounded-[28px] border-white/5">
          <form noValidate onSubmit={handleSubmit((v) => once(() => send.mutateAsync(v)))} className="space-y-4">
            <RadioGroup
              name="request-kind"
              label={t('member.support.whatNeed')}
              required
              value={kind}
              onChange={(v) => setValue('kind', v as Values['kind'], { shouldValidate: false })}
              options={[
                { value: 'renewal', label: t('member.support.kindRenewal'), description: t('member.support.kindRenewalHint') },
                { value: 'support', label: t('member.support.kindOther'), description: t('member.support.kindOtherHint') },
              ]}
            />
            {kind === 'renewal' && openRenewal && (
              <Notice tone="info" icon={<RefreshCcw />} title={t('member.support.openRenewal')}>
                <T k="member.support.openRenewalBody" values={{ date: <span className="tabular">{formatDate(openRenewal.created_at)}</span> }} />
              </Notice>
            )}
            {kind === 'support' && <Input label={t('member.support.subject')} required {...register('subject')} error={errors.subject?.message} />}
            <Textarea
              label={kind === 'renewal' ? t('member.requests.messageLabel') : t('member.support.howHelp')}
              required
              rows={4}
              placeholder={kind === 'renewal' ? t('member.requests.messagePlaceholder') : t('member.support.describe')}
              hint={t('member.support.noHealth')}
              {...register('message')}
              error={errors.message?.message}
            />
            {send.isError && <Notice tone="danger" title={t('member.support.notSent')}>{t('member.support.nothingRecorded', { error: userMessageForError(send.error) })}</Notice>}
            <Button type="submit" size="lg" fullWidth className={glowCta} loading={send.isPending} loadingText={t('member.requests.sending')}>
              {kind === 'renewal' ? t('member.support.sendRenewal') : t('member.support.sendMessage')}
            </Button>
          </form>
        </Card>
      </section>

      <section aria-labelledby="request-status" className="min-w-0 lg:order-3">
        <SectionTitle id="request-status">{t('member.membership.yourRequests')}</SectionTitle>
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
      <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-surface-raised text-fg [&>svg]:size-[1.375rem]">{icon}</span>
      <span className="mt-2 block text-sm font-semibold">{label}</span>
      <span className="block w-full truncate text-[11px] text-muted tabular">{detail}</span>
    </>
  );
  const cls = 'focus-ring flex min-h-28 min-w-0 flex-col items-center justify-center rounded-[24px] border border-white/5 bg-surface p-3 text-center';
  if (!href) return <div className={`${cls} opacity-60`} aria-disabled>{body}</div>;
  return (
    <a href={href} className={`${cls} transition-colors hover:bg-surface-raised`} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
      {body}
    </a>
  );
}
