import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, MessageCircle, SkipForward, Zap } from 'lucide-react';
import { useAuth } from '@/app/auth-context';
import { api } from '@/lib/api/client';
import { userMessageForError } from '@/lib/api/errors';
import { formatDate, formatTime } from '@/lib/dates';
import { displayPhone } from '@/lib/phone';
import { WHATSAPP_CATEGORY_LABEL, buildWhatsappLink, canSendWhatsapp, handleWhatsappLinkClick, openWhatsappUrl } from '@/lib/whatsapp';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { T, hasKey, getLanguage, translateIn, useT } from '@/lib/i18n';
import {
  Button,
  Card,
  Chip,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  PageHeader,
  Pagination,
  PermissionDenied,
  SearchInput,
  Select,
  buttonStyles,
  cn,
  toast,
} from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { whatsappQueueKey } from '@/components/whatsapp/queue-summary';
import type { NotificationCategory } from '@/types/domain';
import type { WhatsappQueueActionResult, WhatsappQueueItem } from '@/types/whatsapp';

const PAGE_SIZE = 100;

function categoryText(category: NotificationCategory): string {
  const key = `adminComms.queue.categories.${category}`;
  return hasKey(key) ? translateIn(getLanguage(), key) : WHATSAPP_CATEGORY_LABEL[category] ?? category;
}

/**
 * WhatsApp queue (owner decision 1, mode own_click). Shared by /admin/whatsapp and /staff/whatsapp.
 * Each message is opened in the gym's own WhatsApp with wa.me (a person presses Send there), then
 * marked sent or skipped here. The server re-checks opt-out, pause and payment before listing and
 * again on "Mark sent"; a message that is no longer allowed is cancelled with the reason.
 */
export default function WhatsappQueuePage() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const isAdminArea = pathname.startsWith('/admin');
  const online = useOnlineStatus();
  const qc = useQueryClient();
  const t = useT();
  const allowed = canSendWhatsapp(user);
  const [category, setCategory] = useState<NotificationCategory | 'all'>('all');
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search, 300);
  const [page, setPage] = useState(1);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [skipTarget, setSkipTarget] = useState<WhatsappQueueItem | null>(null);
  const [focusMode, setFocusMode] = useState(false);

  useEffect(() => { setPage(1); }, [category, debounced]);

  const queue = useQuery({
    queryKey: [...whatsappQueueKey, 'list', { category, search: debounced, page }],
    queryFn: () => api.whatsapp.queue({ group: 'all', category, search: debounced || undefined, page, page_size: PAGE_SIZE }),
    enabled: allowed,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: whatsappQueueKey });
  const afterAction = (item: WhatsappQueueItem, result: WhatsappQueueActionResult, action: 'sent' | 'skipped') => {
    setOpened((prev) => { const next = new Set(prev); next.delete(item.id); return next; });
    if (action === 'sent' && result.status === 'cancelled') {
      toast.warning(t('adminComms.queue.notRecorded', { name: item.member_name }), {
        description: t('adminComms.queue.removedFromQueue', { reason: result.reason ?? t('adminComms.queue.noLongerAllowed') }),
        duration: 8000,
      });
    } else if (action === 'sent') {
      toast.success(t('adminComms.queue.markedSent', { name: item.member_name }));
    } else {
      toast.success(t('adminComms.queue.skipped', { name: item.member_name }));
    }
    refresh();
  };

  const markSent = useMutation({
    meta: { silentError: true },
    mutationFn: (item: WhatsappQueueItem) => api.whatsapp.markSent(item.id),
    onSuccess: (result, item) => afterAction(item, result, 'sent'),
    onError: (e) => { toast.error(t('adminComms.queue.markFailed'), { description: userMessageForError(e) }); refresh(); },
  });

  const rows = useMemo(() => queue.data?.rows ?? [], [queue.data]);
  const overdue = rows.filter((r) => r.group === 'overdue');
  const today = rows.filter((r) => r.group === 'today');
  const next = rows.find((r) => !(markSent.isPending && markSent.variables?.id === r.id)) ?? null;

  const open = (item: WhatsappQueueItem) => {
    setOpened((prev) => new Set(prev).add(item.id));
  };

  // Keyboard flow for "Send next": O = open WhatsApp, S = mark sent, K = skip.
  useEffect(() => {
    if (!focusMode || !next) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || skipTarget) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === 'o') {
        const link = buildWhatsappLink(next.phone, next.text);
        if (link) { e.preventDefault(); open(next); openWhatsappUrl(link.url); }
      } else if (key === 's' && !markSent.isPending && online) {
        e.preventDefault();
        markSent.mutate(next);
      } else if (key === 'k') {
        e.preventDefault();
        setSkipTarget(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusMode, next, markSent, online, skipTarget]);

  if (!allowed) {
    return (
      <PermissionDenied
        description={t('adminComms.queue.denied')}
        backTo={isAdminArea ? '/admin' : '/staff'}
      />
    );
  }

  const data = queue.data;
  const counts = data?.counts;
  const settingsLink = isAdminArea && user?.role === 'admin' ? '/admin/settings?section=whatsapp' : null;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('adminComms.queue.title')}
        description={t('adminComms.queue.description')}
        actions={rows.length > 0 ? (
          <Button variant={focusMode ? 'secondary' : 'primary'} leftIcon={<Zap aria-hidden className="size-4" />} onClick={() => setFocusMode((v) => !v)}>
            {focusMode ? t('adminComms.queue.showFull') : t('adminComms.queue.sendNext')}
          </Button>
        ) : undefined}
      />

      {data && data.mode !== 'own_click' && (
        <Notice tone="info" title={data.mode === 'cloud_api' ? t('adminComms.queue.autoTitle') : t('adminComms.queue.offTitle')}>
          {data.mode === 'cloud_api' ? t('adminComms.queue.autoBody') : t('adminComms.queue.offBody')}
          {settingsLink && <> <Link className="inline-flex min-h-11 items-center font-semibold underline" to={settingsLink}>{t('adminComms.queue.changeInSettings')}</Link></>}
        </Notice>
      )}
      {data && data.mode === 'own_click' && !data.own_number && (
        <Notice tone="warn" title={t('adminComms.queue.noNumberTitle')}>
          {t('adminComms.queue.noNumberBody')} {settingsLink ? <Link className="inline-flex min-h-11 items-center font-semibold underline" to={settingsLink}>{t('adminComms.queue.addNumber')}</Link> : t('adminComms.queue.askOwner')}
        </Notice>
      )}
      {data?.own_number && (
        <p className="text-sm text-muted"><T k="adminComms.queue.sendFrom" values={{ number: <span className="font-semibold tabular text-fg">{displayPhone(data.own_number)}</span> }} /></p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={counts && counts.overdue > 0 ? 'warn' : 'neutral'}>{t('adminComms.queue.overdue')} <span className="tabular">{counts?.overdue ?? 0}</span></Chip>
        <Chip tone="info">{t('adminComms.queue.today')} <span className="tabular">{counts?.today ?? 0}</span></Chip>
        <div className="ml-auto grid w-full grid-cols-1 gap-2 sm:flex sm:w-auto">
          <SearchInput value={search} onChange={setSearch} label={t('adminComms.queue.searchLabel')} placeholder={t('adminComms.queue.searchPlaceholder')} className="sm:w-64" />
          <Select
            aria-label={t('adminComms.queue.messageType')}
            value={category}
            onChange={(e) => setCategory(e.target.value as NotificationCategory | 'all')}
            options={[{ value: 'all', label: t('adminComms.queue.allTypes') }, ...Object.keys(WHATSAPP_CATEGORY_LABEL).map((value) => ({ value, label: categoryText(value as NotificationCategory) }))]}
            className="sm:w-52"
          />
        </div>
      </div>

      {queue.isPending ? (
        <LoadingState variant="list" label={t('adminComms.queue.loading')} />
      ) : queue.isError ? (
        <ErrorState error={queue.error} onRetry={() => void queue.refetch()} retrying={queue.isRefetching} title={t('adminComms.queue.loadFailed')} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<MessageCircle />}
          title={debounced || category !== 'all' ? t('adminComms.queue.noMatch') : t('adminComms.queue.caughtUp')}
          description={debounced || category !== 'all' ? t('adminComms.queue.noMatchHint') : t('adminComms.queue.caughtUpHint')}
        />
      ) : focusMode && next ? (
        <SendNextCard
          item={next}
          remaining={data?.total ?? rows.length}
          opened={opened.has(next.id)}
          onOpen={() => open(next)}
          onSent={() => markSent.mutate(next)}
          onSkip={() => setSkipTarget(next)}
          sending={markSent.isPending}
          online={online}
        />
      ) : (
        <>
          {overdue.length > 0 && (
            <QueueSection title={t('adminComms.queue.overdue')} description={t('adminComms.queue.overdueHint')}>
              {overdue.map((item) => (
                <QueueRow key={item.id} item={item} opened={opened.has(item.id)} onOpen={() => open(item)}
                  onSent={() => markSent.mutate(item)} onSkip={() => setSkipTarget(item)}
                  sending={markSent.isPending && markSent.variables?.id === item.id} disabled={!online || markSent.isPending} />
              ))}
            </QueueSection>
          )}
          {today.length > 0 && (
            <QueueSection title={t('adminComms.queue.today')}>
              {today.map((item) => (
                <QueueRow key={item.id} item={item} opened={opened.has(item.id)} onOpen={() => open(item)}
                  onSent={() => markSent.mutate(item)} onSkip={() => setSkipTarget(item)}
                  sending={markSent.isPending && markSent.variables?.id === item.id} disabled={!online || markSent.isPending} />
              ))}
            </QueueSection>
          )}
          {(data?.total ?? 0) > PAGE_SIZE && (
            <Pagination page={page} pageSize={PAGE_SIZE} total={data?.total ?? 0} onPageChange={setPage} />
          )}
        </>
      )}

      {skipTarget && (
        <ConfirmDialog
          open
          onOpenChange={(o) => { if (!o) setSkipTarget(null); }}
          title={t('adminComms.queue.skipTitle', { name: skipTarget.member_name })}
          description={t('adminComms.queue.skipDescription')}
          confirmLabel={t('adminComms.queue.skipConfirm')}
          requireReason
          minReasonLength={3}
          reasonLabel={t('adminComms.queue.skipReason')}
          reasonPlaceholder={t('adminComms.queue.skipPlaceholder')}
          onConfirm={async (reason) => {
            try {
              const result = await api.whatsapp.skip(skipTarget.id, reason);
              afterAction(skipTarget, result, 'skipped');
            } catch (error) {
              toast.error(t('adminComms.queue.skipFailed'), { description: userMessageForError(error) });
              refresh();
              throw error;
            }
          }}
        />
      )}
    </div>
  );
}

function QueueSection({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="font-display text-base font-semibold text-fg">{title}</h2>
      {description && <p className="text-xs text-muted">{description}</p>}
      <ul className="space-y-2">{children}</ul>
    </section>
  );
}

interface RowProps {
  item: WhatsappQueueItem;
  opened: boolean;
  onOpen: () => void;
  onSent: () => void;
  onSkip: () => void;
  sending: boolean;
  disabled: boolean;
}

function QueueRow({ item, opened, onOpen, onSent, onSkip, sending, disabled }: RowProps) {
  const link = buildWhatsappLink(item.phone, item.text);
  return (
    <li>
      <Card padding="sm" className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="font-semibold text-fg">{item.member_name} <span className="text-xs font-normal text-muted tabular">{item.member_code}</span></p>
            <p className="text-xs text-muted tabular">{displayPhone(item.phone)} · {item.group === 'overdue' ? formatDate(item.scheduled_at) : formatTime(item.scheduled_at)}</p>
          </div>
          <Chip tone={item.group === 'overdue' ? 'warn' : 'info'}>{categoryText(item.category)}</Chip>
        </div>
        <p className="line-clamp-3 whitespace-pre-line text-sm text-muted">{item.text}</p>
        <RowActions link={link?.url ?? null} opened={opened} onOpen={onOpen} onSent={onSent} onSkip={onSkip} sending={sending} disabled={disabled} name={item.member_name} />
      </Card>
    </li>
  );
}

function RowActions({ link, opened, onOpen, onSent, onSkip, sending, disabled, name, large }: {
  link: string | null; opened: boolean; onOpen: () => void; onSent: () => void; onSkip: () => void;
  sending: boolean; disabled: boolean; name: string; large?: boolean;
}) {
  const size = large ? 'lg' : 'sm';
  const t = useT();
  return (
    <div className="flex flex-wrap gap-2">
      {link ? (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => { onOpen(); handleWhatsappLinkClick(e, link); }}
          // Accessible names start with the visible text (WCAG 2.5.3 label in name).
          aria-label={opened ? t('adminComms.queue.openAgainAria', { name }) : t('adminComms.queue.openAria', { name })}
          className={buttonStyles({ variant: opened ? 'secondary' : 'primary', size })}
        >
          <ExternalLink aria-hidden className="size-4" /> {opened ? t('adminComms.queue.openAgain') : t('adminComms.queue.open')}
        </a>
      ) : (
        <span className="text-xs text-danger-fg">{t('adminComms.queue.badNumber')}</span>
      )}
      <Button size={size} variant={opened ? 'primary' : 'secondary'} loading={sending} disabled={disabled} leftIcon={<Check aria-hidden className="size-4" />} onClick={onSent} aria-label={t('adminComms.queue.markSentAria', { name })}>
        {t('adminComms.queue.markSent')}
      </Button>
      <Button size={size} variant="ghost" disabled={disabled} leftIcon={<SkipForward aria-hidden className="size-4" />} onClick={onSkip} aria-label={t('adminComms.queue.skipAria', { name })}>
        {t('adminComms.queue.skip')}
      </Button>
    </div>
  );
}

function SendNextCard({ item, remaining, opened, onOpen, onSent, onSkip, sending, online }: {
  item: WhatsappQueueItem; remaining: number; opened: boolean; onOpen: () => void; onSent: () => void; onSkip: () => void;
  sending: boolean; online: boolean;
}) {
  const link = buildWhatsappLink(item.phone, item.text);
  const t = useT();
  return (
    <Card as="section" aria-label={t('adminComms.queue.sendNextLabel')} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted"><T k="adminComms.queue.left" values={{ count: <span className="font-semibold tabular text-fg">{remaining}</span> }} /></p>
        <Chip tone={item.group === 'overdue' ? 'warn' : 'info'}>{categoryText(item.category)}</Chip>
      </div>
      <div>
        <p className="font-display text-xl font-bold text-fg">{item.member_name}</p>
        <p className="text-sm text-muted tabular">{item.member_code} · {displayPhone(item.phone)}</p>
      </div>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-line bg-surface-sunken p-3 font-sans text-sm text-fg">{item.text}</pre>
      {link?.truncated && <Notice tone="info">{t('adminComms.queue.shortened')}</Notice>}
      <RowActions link={link?.url ?? null} opened={opened} onOpen={onOpen} onSent={onSent} onSkip={onSkip}
        sending={sending} disabled={!online || sending} name={item.member_name} large />
      <p className={cn('text-xs text-muted', 'hidden sm:block')}>
        <T k="adminComms.queue.keyboard" values={{
          o: <kbd className="rounded border border-line px-1">O</kbd>,
          s: <kbd className="rounded border border-line px-1">S</kbd>,
          k: <kbd className="rounded border border-line px-1">K</kbd>,
        }} />
      </p>
    </Card>
  );
}
