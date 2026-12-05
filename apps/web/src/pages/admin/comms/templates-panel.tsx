import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Eye, Mail, MessageCircle, Pencil, Plus, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDateTime } from '@/lib/dates';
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
  healthTokens,
  healthWordsInText,
  renderPreview,
  unknownTokens,
  type TemplateKeyInfo,
} from './template-utils';
import { integrationsQueryKey, useIntegrations } from './integration-status';

export const templatesQueryKey = ['notification-templates'] as const;

/** Cloud API sends need the provider template name; the own-WhatsApp queue (own_click) does not. */
function templateSchemaFor(needsProviderName: boolean) {
  return z
  .object({
    channel: z.enum(['whatsapp', 'email']),
    name: z.string().trim().min(3, 'Give the template a name').max(80, 'Keep the name under 80 characters'),
    language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'Use a language code like en, en_US, hi or mr'),
    provider_template_name: z.string().trim().max(120),
    subject: z.string().trim().max(150, 'Keep the subject under 150 characters'),
    body: z.string().trim().min(10, 'Write the message text').max(1024, 'WhatsApp templates are limited to 1024 characters'),
    is_active: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const blocked = healthTokens(v.body);
    if (blocked.length) ctx.addIssue({ code: 'custom', path: ['body'], message: `Remove health-related tokens: ${blocked.join(', ')}. Health information must never be sent in messages.` });
    else if (healthWordsInText(v.body)) ctx.addIssue({ code: 'custom', path: ['body'], message: 'This text mentions health or medical details. Reminders must not include health information.' });
    if (needsProviderName && v.channel === 'whatsapp' && v.is_active && !v.provider_template_name) ctx.addIssue({ code: 'custom', path: ['provider_template_name'], message: 'Enter the provider template name before activating' });
    if (v.channel === 'email' && !v.subject) ctx.addIssue({ code: 'custom', path: ['subject'], message: 'Email needs a subject' });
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
      <Notice tone="info" title="Template rules">
        {ownClick
          ? 'WhatsApp is sent from the gym’s own WhatsApp (one tap per message), so WhatsApp templates need no provider approval: switch on the ones you want and they are used for the WhatsApp queue. '
          : 'WhatsApp messages outside a conversation must use a template approved by the provider. '}
        Final wording must be approved by the gym. Messages never include health declarations, medical details, payment credentials or staff notes. Supported tokens:{' '}
        <span className="tabular">{SUPPORTED_TOKENS.map((t) => `{{${t}}}`).join(' ')}</span>
      </Notice>
      <QueryState query={q} loading={<LoadingState variant="cards" label="Loading templates" />}>
        {(templates) => (
          <div className="grid gap-4 lg:grid-cols-2">
            {ordered.map((info) => (
              <Card key={info.category} as="section">
                <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-semibold text-fg">{info.label}</h3>
                    <p className="text-xs text-muted"><span className="tabular">{info.specKey}</span> · {info.purpose}</p>
                  </div>
                  <div className="flex gap-1">
                    {REQUIRED_SPEC_KEYS.includes(info.specKey) && <Chip tone="info">Core</Chip>}
                    {info.marketing && <Chip tone="warn">Marketing</Chip>}
                  </div>
                </div>
                <div className="space-y-2">
                  {(['whatsapp', 'email'] as const).map((channel) => {
                    const t = templates.find((x) => x.template_key === info.category && x.channel === channel);
                    return t ? (
                      <TemplateRow key={channel} template={t} ownClick={ownClick} onEdit={() => setEditing(t)} onPreview={() => setPreviewing(t)} />
                    ) : (
                      <div key={channel} className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-line p-3 text-sm">
                        <span className="flex items-center gap-2 text-muted">{channel === 'whatsapp' ? <MessageCircle aria-hidden className="size-4" /> : <Mail aria-hidden className="size-4" />}No {channel === 'whatsapp' ? 'WhatsApp' : 'email'} template</span>
                        <Button size="sm" variant="ghost" onClick={() => startNew(info, channel)} leftIcon={<Plus aria-hidden className="size-4" />}>Add</Button>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-muted">Suggested tokens: {info.suggested.map((s) => `{{${s}}}`).join(', ')}</p>
              </Card>
            ))}
          </div>
        )}
      </QueryState>
      <TemplateDialog template={editing} ownClick={ownClick} onClose={() => setEditing(null)} />
      <Dialog open={Boolean(previewing)} onOpenChange={(open) => { if (!open) setPreviewing(null); }} title="Message preview" description="Filled with sample values. No member or health data is used.">
        {previewing && <PreviewBox channel={previewing.channel} subject={previewing.subject} body={previewing.body} />}
      </Dialog>
    </div>
  );
}

function TemplateRow({ template, ownClick, onEdit, onPreview }: { template: NotificationTemplate; ownClick: boolean; onEdit: () => void; onPreview: () => void }) {
  const qc = useQueryClient();
  const online = useOnlineStatus();
  const integrations = useIntegrations();
  const waConfigured = integrations.data?.whatsapp.configured ?? false;
  const verify = useMutation({
    mutationFn: () => api.notifications.verifyWhatsappTemplate(template.id),
    meta: { silentError: true },
    onSuccess: () => {
      toast.success('Approval status checked with WhatsApp provider');
      void qc.invalidateQueries({ queryKey: templatesQueryKey });
      void qc.invalidateQueries({ queryKey: integrationsQueryKey });
    },
    onError: (error) => toast.error('Couldn’t check approval', { description: userMessageForError(error) }),
  });
  const unknown = unknownTokens(template.body);
  const isWa = template.channel === 'whatsapp';
  const needsApproval = isWa && !ownClick;
  return (
    <div className="rounded-xl border border-line p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-medium text-fg">
          {isWa ? <MessageCircle aria-hidden className="size-4" /> : <Mail aria-hidden className="size-4" />}
          {isWa ? 'WhatsApp' : 'Email'} <span className="tabular text-xs text-muted">v{template.version} · {template.language}</span>
        </span>
        <div className="flex flex-wrap gap-1">
          <Chip tone={template.is_active ? 'positive' : 'neutral'}>{template.is_active ? 'Active' : 'Inactive'}</Chip>
          {needsApproval && (template.approved_at
            ? <Chip tone="positive"><BadgeCheck aria-hidden className="size-3" />Approved</Chip>
            : <Chip tone="warn"><ShieldAlert aria-hidden className="size-3" />Not approved</Chip>)}
        </div>
      </div>
      <p className="mt-2 line-clamp-2 whitespace-pre-line text-muted">{template.body}</p>
      {needsApproval && template.approved_at && <p className="mt-1 text-xs text-muted">Approval checked {formatDateTime(template.approved_at)}</p>}
      {needsApproval && template.is_active && !template.approved_at && <p className="mt-1 text-xs text-warn-fg">Active but not approved — WhatsApp sends will be skipped until approved.</p>}
      {isWa && ownClick && !template.is_active && <p className="mt-1 text-xs text-warn-fg">Switched off — this message is not added to the WhatsApp queue. Edit and tick Active to use it.</p>}
      {unknown.length > 0 && <p className="mt-1 text-xs text-danger-fg">Unknown tokens will be blank when sent: {unknown.join(', ')}</p>}
      <div className="mt-2 flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" onClick={onPreview} leftIcon={<Eye aria-hidden className="size-4" />}>Preview</Button>
        <Button size="sm" variant="ghost" onClick={onEdit} leftIcon={<Pencil aria-hidden className="size-4" />}>Edit</Button>
        {needsApproval && (
          <Button size="sm" variant="secondary" onClick={() => verify.mutate()} loading={verify.isPending}
            disabled={!online || !template.provider_template_name || !waConfigured}
            title={!template.provider_template_name ? 'Enter the provider template name first' : !waConfigured ? 'WhatsApp is not configured on the server' : undefined}
            leftIcon={<BadgeCheck aria-hidden className="size-4" />}>
            Verify approval
          </Button>
        )}
      </div>
    </div>
  );
}

function PreviewBox({ channel, subject, body }: { channel: NotificationChannel; subject: string | null; body: string }) {
  return (
    <div className="rounded-2xl border border-line bg-surface-sunken p-4 text-sm">
      {channel === 'email' && subject && <p className="mb-2 font-semibold text-fg">Subject: {renderPreview(subject)}</p>}
      <p className="whitespace-pre-line text-fg">{body.trim() ? renderPreview(body) : <span className="text-muted">Nothing to preview yet.</span>}</p>
    </div>
  );
}

function TemplateDialog({ template, ownClick, onClose }: { template: NotificationTemplate | null; ownClick: boolean; onClose: () => void }) {
  const qc = useQueryClient();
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
      toast.success('Template saved', { description: `Version ${saved.version}` });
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
      title={template?.id ? 'Edit message template' : 'New message template'}
      description={info ? `${info.label} · ${channel === 'whatsapp' ? 'WhatsApp' : 'Email'}` : undefined}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
        <Button type="submit" form="template-form" loading={save.isPending} loadingText="Saving…" disabled={!online}>Save template</Button>
      </>}
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <form id="template-form" noValidate className="space-y-4" onSubmit={handleSubmit((v) => save.mutate(v))}>
          <input type="hidden" {...register('channel')} />
          <Input label="Display name" required {...register('name')} error={errors.name?.message} />
          <Input label="Language code" required hint="Must match the provider template language" {...register('language')} error={errors.language?.message} />
          {channel === 'whatsapp' ? (
            <Input label="Provider template name" optional={ownClick} hint={ownClick ? 'Only needed for automatic sending through the WhatsApp Business Platform' : 'Exactly as approved by the WhatsApp provider'} {...register('provider_template_name')} error={errors.provider_template_name?.message} />
          ) : (
            <Input label="Email subject" required {...register('subject')} error={errors.subject?.message} />
          )}
          <Textarea label="Message text" required rows={8} hint={channel === 'whatsapp' ? (ownClick ? 'This exact text is prepared for the WhatsApp queue.' : 'Token order must match the approved provider template.') : 'Plain text; the gym name and contact should appear in the message.'} {...register('body')} error={errors.body?.message} />
          <Checkbox label="Active" description="Only active templates are used when sending." {...register('is_active')} />
          {template?.id && <p className="text-xs text-muted">Saving creates version {template.version + 1}. {channel === 'whatsapp' && !ownClick ? 'Changing approved wording may need provider re-approval.' : ''}</p>}
          {save.isError && <Notice tone="danger">{userMessageForError(save.error)}</Notice>}
        </form>
        <div>
          <p className="mb-2 text-sm font-medium text-fg">Preview (sample values)</p>
          <PreviewBox channel={channel} subject={subject} body={body} />
          {unknown.length > 0 && <Notice tone="warn" className="mt-3" title="Unknown tokens">{unknown.map((t) => `{{${t}}}`).join(', ')} will be blank when sent.</Notice>}
          {info && info.suggested.length > 0 && <p className="mt-3 text-xs text-muted">Suggested for this message: {info.suggested.map((s) => `{{${s}}}`).join(', ')}</p>}
          {info?.marketing && <p className="mt-2 text-xs text-muted">This is a marketing message. Include a clear way to opt out.</p>}
        </div>
      </div>
    </Dialog>
  );
}
