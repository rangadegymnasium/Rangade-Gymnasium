import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimetableEntry } from '@/types/timetable';
import { gymDayOfWeek } from '@/lib/timetable';
import MemberTimetable from './Timetable';
import StaffTimetable from '../staff/Timetable';

const timetable = { list: vi.fn(), save: vi.fn(), duplicate: vi.fn(), remove: vi.fn() };
vi.mock('@/lib/api/client', () => ({ api: { timetable: new Proxy({}, { get: (_t, key: string) => (timetable as Record<string, unknown>)[key] }) } }));
vi.mock('@/app/auth-context', () => ({ useAuth: () => ({ user: { role: 'staff', staff_id: 's1', display_name: 'Tara', permissions: {} } }) }));

const today = gymDayOfWeek();
const otherDay = (today + 1) % 7;
const entry = (over: Partial<TimetableEntry>): TimetableEntry => ({
  id: 'e1', gym_id: 'g', day_of_week: today, start_time: '07:00', end_time: '08:00', title: 'Chest & triceps', focus: 'Chest',
  reference_url: 'https://www.youtube.com/watch?v=abc', trainer_id: 's1', trainer_name: 'Tara Trainer', is_active: true, sort_order: 0, notes: null,
  exercises: [{ name: 'Bench press', sets: 4, reps: '10', notes: null, url: 'https://example.test/bench' }],
  created_at: '', updated_at: '', updated_by_name: null, ...over,
});

function renderWith(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
}

describe('Member timetable', () => {
  beforeEach(() => {
    for (const fn of Object.values(timetable)) fn.mockReset();
    timetable.list.mockResolvedValue({
      can_manage: false,
      entries: [entry({}), entry({ id: 'e2', day_of_week: otherDay, title: 'Cardio + core', reference_url: null, exercises: [] })],
    });
  });

  it('opens on today, shows trainer, exercises and external reference links, and switches days', async () => {
    renderWith(<MemberTimetable />);
    const card = await screen.findByRole('article', { name: /Chest & triceps/ });
    expect(within(card).getByText('Tara Trainer')).toBeInTheDocument();
    expect(within(card).getByText('Bench press')).toBeInTheDocument();
    expect(within(card).getByText('4 sets × 10')).toBeInTheDocument();
    const youtube = within(card).getByRole('link', { name: /Watch on YouTube: Chest & triceps/ });
    expect(youtube).toHaveAttribute('href', 'https://www.youtube.com/watch?v=abc');
    expect(youtube).toHaveAttribute('rel', 'noopener noreferrer');
    expect(youtube).toHaveAttribute('target', '_blank');
    expect(within(card).getByRole('link', { name: /Open reference: Bench press/ })).toHaveAttribute('href', 'https://example.test/bench');
    expect(screen.getByRole('button', { name: /today/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Cardio + core')).not.toBeInTheDocument();
    // no management tools for members
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][otherDay]}`) }));
    expect(await screen.findByText('Cardio + core')).toBeInTheDocument();
    expect(screen.queryByText('Chest & triceps')).not.toBeInTheDocument();
    expect(timetable.list).toHaveBeenCalledTimes(1);
  });

  it('never renders a non-http link', async () => {
    timetable.list.mockResolvedValue({ can_manage: false, entries: [entry({ reference_url: 'javascript:alert(1)', exercises: [] })] });
    renderWith(<MemberTimetable />);
    const card = await screen.findByRole('article', { name: /Chest & triceps/ });
    expect(within(card).queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows an empty state when the gym has no timetable yet', async () => {
    timetable.list.mockResolvedValue({ can_manage: false, entries: [] });
    renderWith(<MemberTimetable />);
    expect(await screen.findByText('No timetable yet')).toBeInTheDocument();
  });
});

describe('Staff timetable', () => {
  beforeEach(() => {
    for (const fn of Object.values(timetable)) fn.mockReset();
  });

  it('is view-only with the rule explained when the staff member cannot manage', async () => {
    timetable.list.mockResolvedValue({ can_manage: false, entries: [entry({})] });
    renderWith(<StaffTimetable />);
    await screen.findByRole('article', { name: /Chest & triceps/ });
    expect(screen.queryByRole('button', { name: /Edit Chest/ })).not.toBeInTheDocument();
    expect(screen.getByText(/trainers \(staff whose designation includes “trainer”\)/)).toBeInTheDocument();
  });

  it('lets a trainer add a session with an exercise and reference links', async () => {
    timetable.list.mockResolvedValue({ can_manage: true, entries: [] });
    timetable.save.mockResolvedValue(entry({ id: 'new' }));
    renderWith(<StaffTimetable />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add timetable entry' });
    fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: 'Leg day' } });
    fireEvent.change(within(dialog).getByLabelText(/^Reference link/), { target: { value: 'ftp://nope' } });
    fireEvent.change(within(dialog).getByLabelText('Exercise 1'), { target: { value: 'Squat' } });
    fireEvent.change(within(dialog).getByLabelText('Sets'), { target: { value: '5' } });
    fireEvent.change(within(dialog).getByLabelText('Reps / time'), { target: { value: '5' } });
    fireEvent.change(within(dialog).getByLabelText('Video / reference link'), { target: { value: 'https://youtu.be/squat' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add entry' }));
    expect(await within(dialog).findByText(/must start with http/)).toBeInTheDocument();
    expect(timetable.save).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/^Reference link/), { target: { value: ' https://www.youtube.com/watch?v=legs ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add entry' }));
    await waitFor(() => expect(timetable.save).toHaveBeenCalledTimes(1));
    expect(timetable.save.mock.calls[0]![0]).toMatchObject({
      day_of_week: today, title: 'Leg day', reference_url: 'https://www.youtube.com/watch?v=legs',
      exercises: [{ name: 'Squat', sets: 5, reps: '5', notes: null, url: 'https://youtu.be/squat' }],
    });
    expect(timetable.save.mock.calls[0]![0]).not.toHaveProperty('member_id');
    expect(timetable.save.mock.calls[0]![0]).not.toHaveProperty('branch');
  });
});
