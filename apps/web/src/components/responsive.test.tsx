import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Button, DataTable, Dialog, FilterBar, Select, Tabs, type DataTableColumn } from '@/components/ui';

/** Pretend the window is `width` px wide: answers min-width / max-width media queries like a browser would. */
function setViewportWidth(width: number) {
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*([\d.]+)px/.exec(query);
    const max = /max-width:\s*([\d.]+)px/.exec(query);
    const matches = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1])) && Boolean(min || max);
    return { matches, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false };
  }) as typeof window.matchMedia;
}

const originalMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

type Row = { id: string; name: string; email: string; amount: number };
const rows: Row[] = [
  { id: 'a', name: 'Asha Patil', email: 'asha.patil.very.long.address@example.com', amount: 1200 },
  { id: 'b', name: 'Rohan Joshi', email: 'rohan@example.com', amount: 300 },
];
const onReverse = vi.fn();
const columns: DataTableColumn<Row>[] = [
  { id: 'email', header: 'Email', hideBelow: 'md' },
  { id: 'name', header: 'Member', primary: true },
  { id: 'amount', header: <span>Amount</span>, mobileLabel: 'Amount due', numeric: true, cell: (r) => `₹${r.amount}` },
  { id: 'internal', header: 'Internal', mobile: 'hidden' },
  { id: 'actions', header: <span className="sr-only">Actions</span>, cell: (r) => <Button size="sm" onClick={() => onReverse(r.id)}>Reverse</Button> },
];

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderTable(extra: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}) {
  return render(
    <MemoryRouter initialEntries={['/list']}>
      <Routes>
        <Route path="*" element={<><DataTable caption="Payments" columns={columns} rows={rows} getRowId={(r) => r.id} rowHref={(r) => `/members/${r.id}`} {...extra} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('DataTable responsive layout', () => {
  beforeEach(() => onReverse.mockReset());

  it('renders rows as stacked cards below md (title, labelled values, action row) and no table', () => {
    setViewportWidth(360);
    renderTable();
    expect(screen.queryByRole('table')).toBeNull();
    const list = screen.getByRole('list', { name: 'Payments' });
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    const first = within(cards[0]!);
    // primary column is the title even though it is not the first column
    expect(cards[0]!.querySelector('[data-row-card] > div')?.textContent).toContain('Asha Patil');
    // label/value pairs, using mobileLabel when the header is not plain text; hideBelow columns still shown in cards
    expect(first.getByText('Amount due')).toBeInTheDocument();
    expect(first.getByText('₹1200')).toBeInTheDocument();
    expect(first.getByText('Email')).toBeInTheDocument();
    expect(first.getByText('asha.patil.very.long.address@example.com')).toBeInTheDocument();
    // mobile: 'hidden' columns are omitted
    expect(first.queryByText('Internal')).toBeNull();
    // the actions column renders as a button row
    expect(first.getByRole('button', { name: 'Reverse' })).toBeInTheDocument();
  });

  it('cards keep row navigation (click + Enter) but buttons inside do not navigate', () => {
    setViewportWidth(360);
    renderTable();
    const card = screen.getAllByRole('listitem')[1]!.querySelector('[data-row-card]') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Reverse' }));
    expect(onReverse).toHaveBeenCalledWith('b');
    expect(screen.getByTestId('where')).toHaveTextContent('/list');
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(screen.getByTestId('where')).toHaveTextContent('/members/b');
  });

  it('keeps the table on phones when the page opts out, and on tablets/desktop', () => {
    setViewportWidth(360);
    const { unmount } = renderTable({ mobileLayout: 'table', minWidth: '48rem' });
    expect(screen.getByRole('table')).toBeInTheDocument();
    // explicitly wide: keyboard-focusable scroll region with edge shadows
    const region = screen.getByRole('region', { name: 'Payments' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region.className).toContain('scroll-shadow-x');
    expect(screen.getByRole('table')).toHaveStyle({ minWidth: '48rem' });
    unmount();

    setViewportWidth(1024);
    renderTable();
    expect(screen.getByRole('table')).toBeInTheDocument();
    // header is sticky only from md
    const th = screen.getAllByRole('columnheader')[0]!;
    expect(th.className).toContain('md:sticky');
    expect(th.className).not.toMatch(/(^|\s)sticky(\s|$)/);
  });

  it('renders the row overflow menu in both layouts', () => {
    setViewportWidth(1280);
    const { unmount } = renderTable({ rowActions: (r) => [{ label: `Void ${r.name}`, onSelect: () => {} }] });
    expect(screen.getAllByRole('button', { name: 'More actions' })).toHaveLength(2);
    unmount();
    setViewportWidth(360);
    renderTable({ rowActions: () => [{ label: 'Void', onSelect: () => {} }] });
    expect(screen.getAllByRole('button', { name: 'More actions' })).toHaveLength(2);
  });

  it('defaults to the table when the viewport is unknown (no matchMedia)', () => {
    // @ts-expect-error simulate an environment without matchMedia
    window.matchMedia = undefined;
    renderTable();
    expect(screen.getByRole('table')).toBeInTheDocument();
  });
});

describe('Dialog on phones', () => {
  it('is a bottom sheet with a scrolling body and a sticky, stacked full-width footer', () => {
    render(
      <Dialog open onOpenChange={() => {}} title="Record payment" footer={<><Button variant="secondary">Cancel</Button><Button>Save</Button></>}>
        <p>Body</p>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Record payment' });
    expect(dialog.className).toContain('bottom-[var(--kb-inset,0px)]');
    expect(dialog.className).toContain('max-h-[calc(92dvh-var(--kb-inset,0px))]');
    expect(dialog.className).toContain('sm:top-1/2');
    const body = screen.getByText('Body').parentElement!;
    expect(body.className).toContain('overflow-y-auto');
    const footer = dialog.querySelector('[data-dialog-footer]')!;
    expect(footer).not.toBeNull();
    expect(body.contains(footer)).toBe(false); // outside the scroller = always visible
    expect(footer.className).toContain('flex-col-reverse');
    expect(footer.className).toContain('[&>*]:w-full');
    expect(footer.className).toContain('sm:[&>*]:w-auto');
  });

  it('large dialogs take the full phone height', () => {
    render(<Dialog open onOpenChange={() => {}} title="Import" size="xl"><p>x</p></Dialog>);
    expect(screen.getByRole('dialog').className).toContain('h-[calc(100dvh');
  });

  it('lifts itself above the on-screen keyboard (visualViewport)', () => {
    const vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, width: 390 });
    const original = Object.getOwnPropertyDescriptor(window, 'visualViewport');
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    try {
      render(<Dialog open onOpenChange={() => {}} title="Add note"><input aria-label="Note" /></Dialog>);
      const dialog = screen.getByRole('dialog');
      expect(dialog).not.toHaveAttribute('data-keyboard-open');
      act(() => {
        vv.height = 460;
        vv.dispatchEvent(new Event('resize'));
      });
      expect(dialog).toHaveAttribute('data-keyboard-open', 'true');
      expect(dialog.style.getPropertyValue('--kb-inset')).toBe('340px');
      act(() => {
        vv.height = 800;
        vv.dispatchEvent(new Event('resize'));
      });
      expect(dialog).not.toHaveAttribute('data-keyboard-open');
    } finally {
      if (original) Object.defineProperty(window, 'visualViewport', original);
      else delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });
});

describe('FilterBar on phones', () => {
  it('collapses filter controls into a Filters sheet with clear + show results', () => {
    setViewportWidth(360);
    const onClear = vi.fn();
    render(
      <FilterBar search={{ value: '', onChange: () => {}, label: 'Search members' }} activeCount={2} onClear={onClear}>
        <Select aria-label="Status" options={[{ value: 'a', label: 'Active' }]} />
      </FilterBar>,
    );
    expect(screen.getByRole('searchbox', { name: 'Search members' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Filters (2)' }));
    const sheet = screen.getByRole('dialog', { name: 'Filters' });
    expect(within(sheet).getByRole('combobox', { name: 'Status' })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Clear all' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('shows controls inline from sm', () => {
    setViewportWidth(800);
    render(
      <FilterBar search={{ value: '', onChange: () => {} }}>
        <Select aria-label="Status" options={[{ value: 'a', label: 'Active' }]} />
      </FilterBar>,
    );
    expect(screen.getByRole('combobox', { name: 'Status' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
  });
});

describe('Tabs on very narrow screens', () => {
  const items = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((l) => ({ value: l.toLowerCase(), label: l, content: <p>{l} panel</p> }));

  it('becomes a labelled select when there are many tabs', () => {
    setViewportWidth(360);
    const onValueChange = vi.fn();
    render(<Tabs label="Sections" items={items} onValueChange={onValueChange} />);
    expect(screen.queryByRole('tablist')).toBeNull();
    const select = screen.getByRole('combobox', { name: 'Sections' });
    expect(screen.getByText('One panel')).toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'four' } });
    expect(onValueChange).toHaveBeenCalledWith('four');
    expect(screen.getByText('Four panel')).toBeInTheDocument();
  });

  it('keeps the scrollable tab strip otherwise', () => {
    setViewportWidth(768);
    render(<Tabs label="Sections" items={items} />);
    const list = screen.getByRole('tablist', { name: 'Sections' });
    expect(list.className).toContain('snap-x');
    expect(list.className).toContain('overflow-x-auto');
  });
});

describe('Avatar initials', () => {
  it('uses only letters/digits, skips punctuation and bracketed notes, max 2, Unicode-aware', async () => {
    const { initials } = await import('@/components/avatar');
    expect(initials('Aarav D. (enquiry)')).toBe('AD');
    expect(initials('Asha Patil')).toBe('AP');
    expect(initials('  rohan  ')).toBe('R');
    expect(initials('- . (x)')).toBe('?');
    expect(initials('')).toBe('?');
    expect(initials(null)).toBe('?');
    expect(initials('Mary-Jane O’Neil')).toBe('MO');
    expect(initials('"Sneha" Joshi')).toBe('SJ');
    expect(initials('9 Fitness Club')).toBe('9C');
    // Devanagari: keep the vowel sign with its consonant
    expect(initials('रोहन पाटील')).toBe('रोपा');
    expect(initials('रोहन पाटील').length).toBeLessThanOrEqual(4); // 2 graphemes
  });
});

describe('ListItem', () => {
  it('never truncates the subtitle by default (IDs stay whole); truncation is opt-in', async () => {
    const { ListItem } = await import('@/components/ui');
    const { rerender } = render(<ListItem title="Aarav" subtitle="RG-2026-00012 · Quarterly" trailing={<span>Expiring soon</span>} />);
    const sub = screen.getByText('RG-2026-00012 · Quarterly');
    expect(sub.className).not.toContain('truncate');
    expect(sub.className).toContain('break-words');
    rerender(<ListItem title="Aarav" subtitle="Free text note" subtitleOverflow="truncate" />);
    expect(screen.getByText('Free text note').className).toContain('truncate');
  });
});
