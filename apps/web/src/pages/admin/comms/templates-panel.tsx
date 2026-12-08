import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Eye, Mail, MessageCircle, Pencil, Plus, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
import { getLanguage, translate, translateIn, useT, type TKey } from '@/lib/i18n';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { whatsappModeOf } from '@/lib/whatsapp';
import { gymQueryKey } from '../settings/gym-settings';
import {
  Button,
  Card,
  Checkbox,
  Chip,
  Dialog,
  Input,
  LoadingState,
  Notice,
  QueryState,
  Textarea,
  toast,
} from '@/components/ui';
import type { NotificationChannel, NotificationTemplate } from '@/types/domain';
import {
  REQUIRED_SPEC_KEYS,
  SUPPORTED_TOKENS,
  TEMPLATE_KEYS,
  categoryLabel,
  categoryPurpose,
  healthTokens,
  healthWordsInText,
  renderPreview,
  unknownTokens,
  type TemplateKeyInfo,
} from './template-utils';
import { integrationsQueryKey, useIntegrations } from './integration-status';

export const templatesQueryKey = ['notification-templates'] as const;

/** Cloud API sends need the provider template name; the own-WhatsApp queue (own_click) does not. */
const msg = (key: TKey) => ({ error: () => translateIn(getLanguage(), key) });

function templateSchemaFor(needsProviderName: boolean) {
  return z
  .object({
    channel: z.enum(['whatsapp', 'email']),
    name: z.string().trim().min(3, msg('adminComms.templates.nameShort')).max(80, msg('adminComms.shared.nameMax80')),
    language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, msg('adminComms.templates.languageCode')),
    provider_template_name: z.string().trim().max(120),
    subject: z.string().trim().max(150, msg('adminComms.templates.subjectLong')),
    body: z.string().trim().min(10, msg('adminComms.templates.bodyShort')).max(1024, msg('adminComms.templates.bodyLong')),
    is_active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const blocked = healthTokens(v.body);
    if (blocked.length) ctx.addIssue({ code: 'custom', path: ['body'], message: translate('adminComms.templates.healthTokens', { tokens: blocked.join(', ') }) });
    else if (healthWordsInText(v.body)) ctx.addIssue({ code: 'custom', path: ['body'], message: translate('adminComms.templates.healthWords') });
    if (needsProviderName && v.channel === 'whatsapp' && v.is_active && !v.provider_template_name) ctx.addIssue({ code: 'custom', path: ['provider_template_name'], message: translate('adminComms.templates.providerNameNeeded') });
    if (v.channel === 'email' && !v.subject) ctx.addIssue({ code: 'custom', path: ['subject'], message: translate('adminComms.templates.subjectNeeded') });
  });
}

type TemplateForm = z.infer<ReturnType<typeof templateSchemaFor>>;

/**
 * True when WhatsApp goes out from the gym's own WhatsApp (own_click, the default): templates are just
 * the message text, no Meta approval exists. Unknown mode (settings not loaded) is treated as own_click.
 */
function useOwnClickMode(): boolean {
  const gym = useQuery({ queryKey: gymQueryKey, queryFn: () => api.settings.gym(), staleTime: 60_000 });
  return whatsappModeOf(gym.data?.settings) === 'own_click';
}

export function TemplatesPanel() {
  const q = useQuery({ queryKey: templatesQueryKey, queryFn: () => api.notifications.templates() });
  const [editing, setEditing] = useState<NotificationTemplate | null>(null);
  const [previewing, setPreviewing] = useState<NotificationTemplate | null>(null);
  const ownClick = useOwnClickMode();
  const t = useT();

  function startNew(info: TemplateKeyInfo, channel: NotificationChannel) {
    setEditing({
      id: '', channel, template_key: info.category, name: info.label, provider_template_name: null, language: 'en',
      subject: channel === 'email' ? `${info.label} — {{gym_name}}` : null,
      body: '', version: 1, is_active: false, approved_at: null,
    });
  }

  const ordered = [...TEMPLATE_KEYS].sort((a, b) => Number(REQUIRED_SPEC_KEYS.includes(b.specKey)) - Number(REQUIRED_SPEC_KEYS.includes(a.specKey)));

  return (
    <div className="space-y-4">
      <Notice tone="info" title={t('adminComms.templates.rulesTitle')}>
        {ownClick ? t('adminComms.templates.rulesOwnClick') : t('adminComms.templates.rulesCloud')}{' '}
        {t('adminComms.templates.rulesBody')}{' '}
        <span className="tabular">{SUPPORTED_TOKENS.map((token) => `{{${token}}}`).join(' ')}</span>
      </Notice>
      <QueryState query={q} loading={<LoadingState variant="cards" label={t('adminComms.templates.loading')} />}>
        {(templates) => (
          <div className="grid gap-4 lg:grid-cols-2">
            {ordered.map((info) => (
              <Card key={info.category} as="section">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-semibold text-fg">{categoryLabel(info.category)}</h3>
                    <p className="text-xs text-muted"><span className="tabular">{info.specKey}</span> · {categoryPurpose(info.category)}</p>
                  </div>
                  <div className="flex gap-1">
                    {REQUIRED_SPEC_KEYS.includes(info.specKey) && <Chip tone="info">{t('adminComms.templates.core')}</Chip>}
                    {info.marketing && <Chip tone="warn">{t('adminComms.templates.marketing')}</Chip>}
                  </div>
                </div>
                <div className="space-y-2">
                  {(['whatsapp', 'email'] as const).map((channel) => {
                    const tpl = templates.find((x) => x.template_key === info.category && x.channel === channel);
                    return tpl ? (
                      <TemplateRow key={channel} template={tpl} ownClick={ownClick} onEdit={() => setEditing(tpl)} onPreview={() => setPreviewing(tpl)} />
                    ) : (
                      <div key={channel} className="flex items-center justify-between gap-2 rounded-2xl border border-dashed border-line p-3 text-sm">
                        <span className="flex items-center gap-2 text-muted">{channel === 'whatsapp' ? <MessageCircle aria-hidden className="size-4" /> : <Mail aria-hidden className="size-4" />}{channel === 'whatsapp' ? t('adminComms.templates.noWhatsapp') : t('adminComms.templates.noEmail')}</span>
                        <Button size="sm" variant="ghost" onClick={() => startNew(info, channel)} leftIcon={<Plus aria-hidden className="size-4" />}>{t('adminComms.shared.add')}</Button>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-muted">{t('adminComms.templates.suggested', { tokens: info.suggested.map((s) => `{{${s}}}`).join(', ') })}</p>
              </Card>
            ))}
          </div>
        )}
      </QueryState>
      <TemplateDialog template={editing} ownClick={ownClick} onClose={() => setEditing(null)} />
      <Dialog open={Boolean(previewing)} onOpenChange={(open) => { if (!open) setPreviewing(null); }} title={t('adminComms.templates.previewTitle')} description={t('adminComms.templates.previewDescription')}>
        {previewing && <PreviewBox channel={previewing.channel} subject={previewing.subject} body={previewing.body} />}
      </Dialog>
    </div>
  );
}

function TemplateRow({ template, ownClick, onEdit, onPreview }: { template: NotificationTemplate; ownClick: boolean; onEdit: () => void; onPreview: () => void }) {
  const qc = useQueryClient();
  const t = useT();
  const online = useOnlineStatus();
  const integrations = useIntegrations();
  const waConfigured = integrations.data?.whatsapp.configured ?? false;
  const verify = useMutation({
    mutationFn: () => api.notifications.verifyWhatsappTemplate(template.id),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success(t('adminComms.templates.approvalChecked'));
      void qc.invalidateQueries({ queryKey: templatesQueryKey });
      void qc.invalidateQueries({ queryKey: integrationsQueryKey });
    },
    onError: (error) => toast.error(t('adminComms.templates.approvalFailed'), { description: userMessageForError(error) }),
  });
  const unknown = unknownTokens(template.body);
  const isWa = template.channel === 'whatsapp';
  const needsApproval = isWa && !ownClick;
  return (
    <div className="rounded-2xl border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium text-fg">
          {isWa ? <MessageCircle aria-hidden className="size-4" /> : <Mail aria-hidden className="size-4" />}
          {isWa ? t('adminComms.shared.whatsapp') : t('adminComms.shared.email')} <span className="tabular text-xs text-muted">v{template.version} · {template.language}</span>
        </span>
        <div className="flex flex-wrap gap-1">
          <Chip tone={template.is_active ? 'positive' : 'neutral'}>{template.is_active ? t('adminComms.templates.active') : t('adminComms.templates.inactive')}</Chip>
          {needsApproval && (template.approved_at
            ? <Chip tone="positive"><BadgeCheck aria-hidden className="size-3" />{t('adminComms.templates.approved')}</Chip>
            : <Chip tone="warn"><ShieldAlert aria-hidden className="size-3" />{t('adminComms.templates.notApproved')}</Chip>)}
        </div>
      </div>
      <p className="mt-2 line-clamp-2 whitespace-pre-line text-muted">{template.body}</p>
      {needsApproval && template.approved_at && <p className="mt-1 text-xs text-muted">{t('adminComms.templates.approvalCheckedAt', { date: formatDateTime(template.approved_at) })}</p>}
      {needsApproval && template.is_active && !template.approved_at && <p className="mt-1 text-xs text-warn-fg">{t('adminComms.templates.activeNotApproved')}</p>}
      {isWa && ownClick && !template.is_active && <p className="mt-1 text-xs text-warn-fg">{t('adminComms.templates.switchedOff')}</p>}
      {unknown.length > 0 && <p className="mt-1 text-xs text-danger-fg">{t('adminComms.templates.unknownBlank', { tokens: unknown.join(', ') })}</p>}
      <div className="mt-2 flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" onClick={onPreview} leftIcon={<Eye aria-hidden className="size-4" />}>{t('adminComms.templates.preview')}</Button>
        <Button size="sm" variant="ghost" onClick={onEdit} leftIcon={<Pencil aria-hidden className="size-4" />}>{t('adminComms.shared.edit')}</Button>
        {needsApproval && (
          <Button size="sm" variant="secondary" onClick={() => verify.mutate()} loading={verify.isPending}
            disabled={!online || !template.provider_template_name || !waConfigured}
            title={!template.provider_template_name ? t('adminComms.templates.providerNameFirst') : !waConfigured ? t('adminComms.templates.waNotConfigured') : undefined}
            leftIcon={<BadgeCheck aria-hidden className="size-4" />}>
            {t('adminComms.templates.verify')}
          </Button>
        )}
      </div>
    </div>
  );
}

function PreviewBox({ channel, subject, body }: { channel: NotificationChannel; subject: string | null; body: string }) {
  const t = useT();
  return (
    <div className="rounded-2xl border border-line bg-surface-sunken p-4 text-sm">
      {channel === 'email' && subject && <p className="mb-2 font-semibold text-fg">{t('adminComms.templates.subject', { subject: renderPreview(subject) })}</p>}
      <p className="whitespace-pre-line text-fg">{body.trim() ? renderPreview(body) : <span className="text-muted">{t('adminComms.templates.nothingToPreview')}</span>}</p>
    </div>
  );
}

function TemplateDialog({ template, ownClick, onClose }: { template: NotificationTemplate | null; ownClick: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const t = useT();
  const online = useOnlineStatus();
  const { register, handleSubmit, reset, watch, formState: { errors } } = useForm<TemplateForm>({ resolver: zodResolver(templateSchemaFor(!ownClick)) });

  useEffect(() => {
    if (template) {
      reset({
        channel: template.channel,
        name: template.name,
        language: template.language,
        provider_template_name: template.provider_template_name ?? '',
        subject: template.subject ?? '',
        body: template.body,
        is_active: template.is_active,
      });
    }
  }, [template, reset]);

  const save = useMutation({
    mutationFn: (v: TemplateForm) => api.notifications.saveTemplate({
      ...template!,
      name: v.name,
      language: v.language,
      provider_template_name: v.channel === 'whatsapp' ? v.provider_template_name || null : null,
      subject: v.channel === 'email' ? v.subject : null,
      body: v.body,
      is_active: v.is_active,
    }),
    meta: { silentError: true },
    onSuccess: (saved) => {
      toast.success(t('adminComms.templates.saved'), { description: t('adminComms.templates.version', { n: saved.version }) });
      void qc.invalidateQueries({ queryKey: templatesQueryKey });
      onClose();
    },
  });

  const channel = watch('channel') ?? template?.channel ?? 'whatsapp';
  const body = watch('body') ?? '';
  const subject = watch('subject') ?? '';
  const unknown = unknownTokens(body);
  const info = template ? TEMPLATE_KEYS.find((k) => k.category === template.template_key) : undefined;

  return (
    <Dialog
      open={Boolean(template)}
      onOpenChange={(open) => { if (!open) onClose(); }}
      dismissible={!save.isPending}
      size="xl"
      title={template?.id ? t('adminComms.templates.editTitle') : t('adminComms.templates.newTitle')}
      description={info ? `${categoryLabel(info.category)} · ${channel === 'whatsapp' ? t('adminComms.shared.whatsapp') : t('adminComms.shared.email')}` : undefined}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={save.isPending}>{t('common.cancel')}</Button>
        <Button type="submit" form="template-form" loading={save.isPending} loadingText={t('adminComms.templates.saving')} disabled={!online}>{t('adminComms.templates.save')}</Button>
      </>}
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <form id="template-form" noValidate className="space-y-4" onSubmit={handleSubmit((v) => save.mutate(v))}>
          <input type="hidden" {...register('channel')} />
          <Input label={t('adminComms.templates.displayName')} required {...register('name')} error={errors.name?.message} />
          <Input label={t('adminComms.templates.language')} required hint={t('adminComms.templates.languageHint')} {...register('language')} error={errors.language?.message} />
          {channel === 'whatsapp' ? (
            <Input label={t('adminComms.templates.providerName')} optional={ownClick} hint={ownClick ? t('adminComms.templates.providerNameHintOwn') : t('adminComms.templates.providerNameHintCloud')} {...register('provider_template_name')} error={errors.provider_template_name?.message} />
          ) : (
            <Input label={t('adminComms.templates.emailSubject')} required {...register('subject')} error={errors.subject?.message} />
          )}
          <Textarea label={t('adminComms.templates.body')} required rows={8} hint={channel === 'whatsapp' ? (ownClick ? t('adminComms.templates.bodyHintOwn') : t('adminComms.templates.bodyHintCloud')) : t('adminComms.templates.bodyHintEmail')} {...register('body')} error={errors.body?.message} />
          <Checkbox label={t('adminComms.templates.active')} description={t('adminComms.templates.activeHint')} {...register('is_active')} />
          {template?.id && <p className="text-xs text-muted">{t('adminComms.templates.newVersion', { n: template.version + 1 })} {channel === 'whatsapp' && !ownClick ? t('adminComms.templates.reapproval') : ''}</p>}
          {save.isError && <Notice tone="danger">{userMessageForError(save.error)}</Notice>}
        </form>
        <div>
          <p className="mb-2 text-sm font-medium text-fg">{t('adminComms.templates.previewSample')}</p>
          <PreviewBox channel={channel} subject={subject} body={body} />
          {unknown.length > 0 && <Notice tone="warn" className="mt-3" title={t('adminComms.templates.unknownTitle')}>{t('adminComms.templates.unknownWillBeBlank', { tokens: unknown.map((token) => `{{${token}}}`).join(', ') })}</Notice>}
          {info && info.suggested.length > 0 && <p className="mt-3 text-xs text-muted">{t('adminComms.templates.suggestedFor', { tokens: info.suggested.map((s) => `{{${s}}}`).join(', ') })}</p>}
          {info?.marketing && <p className="mt-2 text-xs text-muted">{t('adminComms.templates.marketingNote')}</p>}
        </div>
      </div>
    </Dialog>
  );
}
