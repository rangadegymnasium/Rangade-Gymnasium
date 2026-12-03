import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatDateTime } from '@/lib/dates';
import { PageTitle, Card, Button, Empty, Input, Label, Select } from '@/components/ui';
import type { NotificationCategory, NotificationOutboxItem, NotificationTemplate, ReminderRule } from '@/types/domain';

const categories: NotificationCategory[] = [
  'welcome', 'membership_due_4d', 'membership_due_3d', 'membership_due_date', 'membership_overdue',
  'membership_expired', 'membership_rejoin_7d', 'membership_rejoin_final', 'payment_receipt',
  'invoice_ready', 'renewal_confirmed', 'renewal_request',
];

const defaultTemplate = (): NotificationTemplate => ({
  id: '', channel: 'whatsapp', template_key: 'membership_due_4d', name: '',
  provider_template_name: null, language: 'en_US', subject: null, body: '', version: 1,
  is_active: false, approved_at: null,
});

const defaultRule = (): ReminderRule => ({
  id: '', trigger_key: 'membership_due_4d', label: '', offset_days: -4,
  channel_whatsapp: true, channel_email: false, enabled: false,
  send_time: '10:00', is_marketing: false, sort_order: 1,
});

export default function AdminNotifications() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'outbox' | 'templates' | 'rules'>('outbox');
  const [templateForm, setTemplateForm] = useState<NotificationTemplate | null>(null);
  const [ruleForm, setRuleForm] = useState<ReminderRule | null>(null);
  const { data: outbox } = useQuery({ queryKey: ['outbox'], queryFn: () => api.notifications.list({ page_size: 100 }) });
  const { data: templates } = useQuery({ queryKey: ['templates'], queryFn: () => api.notifications.templates() });
  const { data: rules } = useQuery({ queryKey: ['rules'], queryFn: () => api.notifications.rules() });

  const refreshOutbox = () => qc.invalidateQueries({ queryKey: ['outbox'] });
  const runScheduler = useMutation({ mutationFn: () => api.notifications.runScheduler(), onSuccess: refreshOutbox });
  const dispatch = useMutation({ mutationFn: () => api.notifications.dispatchDue(), onSuccess: refreshOutbox });
  const retry = useMutation({ mutationFn: (id: string) => api.notifications.retry(id), onSuccess: refreshOutbox });
  const cancel = useMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => api.notifications.cancel(id, reason), onSuccess: refreshOutbox });
  const saveTemplate = useMutation({
    mutationFn: (template: NotificationTemplate) => api.notifications.saveTemplate(template),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['templates'] }); setTemplateForm(null); },
  });
  const verifyTemplate = useMutation({
    mutationFn: (id: string) => api.notifications.verifyWhatsappTemplate(id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['templates'] }); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
  });
  const saveRule = useMutation({
    mutationFn: (rule: ReminderRule) => api.notifications.saveRule(rule),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['rules'] }); setRuleForm(null); },
  });

  function editTemplate(template: NotificationTemplate) {
    setTemplateForm({ ...template, subject: template.subject ?? '', provider_template_name: template.provider_template_name ?? '' });
  }

  function editRule(rule: ReminderRule) {
    setRuleForm({ ...rule });
  }

  function cancelScheduled(item: NotificationOutboxItem) {
    const reason = window.prompt('Reason for cancelling this notification');
    if (reason) cancel.mutate({ id: item.id, reason });
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PageTitle title="Notifications" subtitle="Reminder rules, approved templates and delivery history" />
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => runScheduler.mutate()} disabled={runScheduler.isPending}>Run scheduler</Button>
          <Button onClick={() => dispatch.mutate()} disabled={dispatch.isPending}>Dispatch due</Button>
        </div>
      </div>
      {(runScheduler.isError || dispatch.isError) && <p role="alert" className="mb-3 text-sm text-danger">{(runScheduler.error ?? dispatch.error as Error).message}</p>}
      {(runScheduler.isSuccess || dispatch.isSuccess) && <p role="status" className="mb-3 text-sm text-adminmuted">{runScheduler.isSuccess ? `Scheduler queued ${runScheduler.data?.queued ?? 0}, cancelled ${runScheduler.data?.cancelled ?? 0}, suppressed ${runScheduler.data?.suppressed ?? 0}. ` : ''}{dispatch.isSuccess ? `Dispatch sent ${dispatch.data?.sent ?? 0}, failed ${dispatch.data?.failed ?? 0}, suppressed ${dispatch.data?.suppressed ?? 0}.` : ''}</p>}
      <div className="mb-4 flex gap-2">
        {(['outbox', 'templates', 'rules'] as const).map((value) => (
          <button key={value} onClick={() => setTab(value)} className={`rounded-xl px-3 py-1.5 text-sm ${tab === value ? 'bg-ink text-white' : 'bg-white text-adminmuted'}`}>{value}</button>
        ))}
      </div>

      {tab === 'outbox' && (
        <Card>
          {!outbox?.rows?.length ? <Empty message="No outbox items yet. Configure rules and templates to start reminders." /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b border-adminline text-left text-xs text-adminmuted">
                  <th className="py-2">Member</th><th className="py-2">Category</th><th className="py-2">Channel</th><th className="py-2">Scheduled</th><th className="py-2">Status</th><th className="py-2"></th>
                </tr></thead>
                <tbody>
                  {outbox.rows.map((item) => (
                    <tr key={item.id} className="border-b border-adminline/60">
                      <td className="py-2">{item.member_name} <span className="text-xs text-adminmuted">{item.member_code}</span>{item.last_error && <div className="max-w-sm text-xs text-danger">{item.last_error}</div>}</td>
                      <td className="py-2">{item.category}</td>
                      <td className="py-2">{item.channel}</td>
                      <td className="py-2">{formatDateTime(item.scheduled_at)}</td>
                      <td className="py-2">{item.status}</td>
                      <td className="py-2 text-right">
                        {item.status === 'failed' && <Button variant="ghost" onClick={() => retry.mutate(item.id)} disabled={retry.isPending}>Retry</Button>}
                        {item.status === 'scheduled' && <Button variant="danger" onClick={() => cancelScheduled(item)}>Cancel</Button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(retry.isError || cancel.isError) && <p role="alert" className="mt-3 text-sm text-danger">{(retry.error ?? cancel.error as Error).message}</p>}
        </Card>
      )}

      {tab === 'templates' && (
        <div className="space-y-4">
          <div className="flex justify-end"><Button onClick={() => { saveTemplate.reset(); verifyTemplate.reset(); setTemplateForm(defaultTemplate()); }}>New template</Button></div>
          <Card>
            <p className="mb-3 text-xs text-adminmuted">Supported message tokens: {'{{member_name}}'}, {'{{member_code}}'}, {'{{gym_name}}'}, {'{{plan_name}}'}, {'{{due_date}}'}, {'{{expiry_date}}'}, {'{{outstanding_amount}}'}, {'{{payment_amount}}'}, {'{{receipt_no}}'}, {'{{support_phone}}'}, {'{{support_email}}'}. WhatsApp token order must match the approved provider template.</p>
            {!templates?.length ? <Empty message="No message templates. Add only copy approved by the gym and messaging provider." /> : (
              <div className="space-y-3">
                {templates.map((template) => (
                  <div key={template.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-adminline p-3 text-sm">
                    <div>
                      <div className="font-semibold">{template.name} <span className="text-xs font-normal text-adminmuted">({template.channel} · {template.template_key})</span></div>
                      <div className="mt-1 text-adminmuted">{template.body}</div>
                      <div className="mt-1 text-xs text-adminmuted">{template.is_active ? 'Active' : 'Inactive'} · v{template.version} · {template.channel === 'whatsapp' ? template.approved_at ? 'Provider approved' : 'Not provider approved' : 'Email template'}</div>
                    </div>
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={() => editTemplate(template)}>Edit</Button>
                      {template.channel === 'whatsapp' && <Button variant="secondary" onClick={() => verifyTemplate.mutate(template.id)} disabled={!template.provider_template_name || verifyTemplate.isPending}>Check provider approval</Button>}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {verifyTemplate.isError && <p role="alert" className="mt-3 text-sm text-danger">{(verifyTemplate.error as Error).message}</p>}
            {verifyTemplate.isSuccess && <p role="status" className="mt-3 text-sm text-adminmuted">WhatsApp approval was checked with the configured provider.</p>}
          </Card>
        </div>
      )}

      {tab === 'rules' && (
        <div className="space-y-4">
          <div className="flex justify-end"><Button onClick={() => { saveRule.reset(); setRuleForm(defaultRule()); }}>New reminder rule</Button></div>
          <Card>
            <p className="mb-3 text-xs text-adminmuted">Offsets are measured from the membership due date, except expiry and rejoining categories, which use the membership end date. Times use Asia/Kolkata. New rules are disabled until the owner enables them.</p>
            {!rules?.length ? <Empty message="No reminder rules are configured. Add only timings approved by the gym owner." /> : (
              <div className="space-y-2">
                {rules.map((rule) => (
                  <div key={rule.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-adminline p-3 text-sm">
                    <div>
                      <div className="font-semibold">{rule.label}</div>
                      <div className="text-xs text-adminmuted">{rule.trigger_key} · offset {rule.offset_days}d · {rule.send_time} · WhatsApp {rule.channel_whatsapp ? 'on' : 'off'} · Email {rule.channel_email ? 'on' : 'off'} · {rule.is_marketing ? 'marketing' : 'service'}</div>
                    </div>
                    <div className="flex items-center gap-3"><span className="text-xs">{rule.enabled ? 'Enabled' : 'Disabled'}</span><Button variant="secondary" onClick={() => editRule(rule)}>Edit</Button></div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {templateForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/40 p-4">
          <div className="my-4 w-full max-w-2xl rounded-2xl bg-white p-6">
            <h2 className="mb-4 font-display text-xl font-bold">{templateForm.id ? 'Edit message template' : 'New message template'}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><Label>Channel</Label><Select disabled={Boolean(templateForm.id)} value={templateForm.channel} onChange={(event) => setTemplateForm({ ...templateForm, channel: event.target.value as NotificationTemplate['channel'], subject: event.target.value === 'email' ? templateForm.subject : null })}><option value="whatsapp">WhatsApp</option><option value="email">Email</option></Select></div>
              <div><Label>Message category</Label><Select disabled={Boolean(templateForm.id)} value={templateForm.template_key} onChange={(event) => setTemplateForm({ ...templateForm, template_key: event.target.value as NotificationCategory })}>{categories.map((category) => <option key={category} value={category}>{category}</option>)}</Select></div>
              <div><Label>Display name</Label><Input value={templateForm.name} onChange={(event) => setTemplateForm({ ...templateForm, name: event.target.value })} /></div>
              <div><Label>Language code</Label><Input value={templateForm.language} onChange={(event) => setTemplateForm({ ...templateForm, language: event.target.value })} placeholder="en_US" /></div>
              {templateForm.channel === 'whatsapp' && <div className="sm:col-span-2"><Label>Provider template name</Label><Input value={templateForm.provider_template_name ?? ''} onChange={(event) => setTemplateForm({ ...templateForm, provider_template_name: event.target.value })} /></div>}
              {templateForm.channel === 'email' && <div className="sm:col-span-2"><Label>Email subject</Label><Input value={templateForm.subject ?? ''} onChange={(event) => setTemplateForm({ ...templateForm, subject: event.target.value })} /></div>}
              <div className="sm:col-span-2"><Label>Message body</Label><textarea rows={6} value={templateForm.body} onChange={(event) => setTemplateForm({ ...templateForm, body: event.target.value })} className="w-full rounded-xl border border-adminline bg-white px-3 py-2 text-sm text-adminink outline-none focus:border-brand" /></div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={templateForm.is_active} onChange={(event) => setTemplateForm({ ...templateForm, is_active: event.target.checked })} />Active</label>
            </div>
            {saveTemplate.isError && <p role="alert" className="mt-3 text-sm text-danger">{(saveTemplate.error as Error).message}</p>}
            <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setTemplateForm(null)}>Close</Button><Button onClick={() => saveTemplate.mutate(templateForm)} disabled={saveTemplate.isPending}>{saveTemplate.isPending ? 'Saving…' : 'Save template'}</Button></div>
          </div>
        </div>
      )}

      {ruleForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/40 p-4">
          <div className="my-4 w-full max-w-lg rounded-2xl bg-white p-6">
            <h2 className="mb-4 font-display text-xl font-bold">{ruleForm.id ? 'Edit reminder rule' : 'New reminder rule'}</h2>
            <div className="grid gap-3">
              <div><Label>Message category</Label><Select disabled={Boolean(ruleForm.id)} value={ruleForm.trigger_key} onChange={(event) => { const trigger = event.target.value as NotificationCategory; setRuleForm({ ...ruleForm, trigger_key: trigger, is_marketing: ['membership_rejoin_7d', 'membership_rejoin_final'].includes(trigger) }); }}>{categories.map((category) => <option key={category} value={category}>{category}</option>)}</Select></div>
              <div><Label>Rule name</Label><Input value={ruleForm.label} onChange={(event) => setRuleForm({ ...ruleForm, label: event.target.value })} /></div>
              <div><Label>Offset in days</Label><Input type="number" min={-60} max={90} value={ruleForm.offset_days} onChange={(event) => setRuleForm({ ...ruleForm, offset_days: Number(event.target.value) })} /></div>
              <div><Label>Send time (Asia/Kolkata)</Label><Input type="time" value={ruleForm.send_time} onChange={(event) => setRuleForm({ ...ruleForm, send_time: event.target.value })} /></div>
              <div className="flex flex-wrap gap-4 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={ruleForm.channel_whatsapp} onChange={(event) => setRuleForm({ ...ruleForm, channel_whatsapp: event.target.checked })} />WhatsApp</label><label className="flex items-center gap-2"><input type="checkbox" checked={ruleForm.channel_email} onChange={(event) => setRuleForm({ ...ruleForm, channel_email: event.target.checked })} />Email</label><label className="flex items-center gap-2"><input type="checkbox" checked={ruleForm.is_marketing} onChange={(event) => setRuleForm({ ...ruleForm, is_marketing: event.target.checked })} />Marketing follow-up</label><label className="flex items-center gap-2"><input type="checkbox" checked={ruleForm.enabled} onChange={(event) => setRuleForm({ ...ruleForm, enabled: event.target.checked })} />Enabled</label></div>
            </div>
            {saveRule.isError && <p role="alert" className="mt-3 text-sm text-danger">{(saveRule.error as Error).message}</p>}
            <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setRuleForm(null)}>Close</Button><Button onClick={() => saveRule.mutate(ruleForm)} disabled={saveRule.isPending}>{saveRule.isPending ? 'Saving…' : 'Save rule'}</Button></div>
          </div>
        </div>
      )}
    </div>
  );
}
