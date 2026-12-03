import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { formatTime } from '@/lib/dates';
import { PageTitle, Card, Button } from '@/components/ui';

export default function StaffAttendance() {
  const qc = useQueryClient();
  const { data, refetch } = useQuery({ queryKey: ['attendance-today'], queryFn: () => api.attendance.today() });
  const checkIn = useMutation({ mutationFn: () => api.attendance.checkIn(), onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-today'] }); refetch(); } });
  const checkOut = useMutation({ mutationFn: () => api.attendance.checkOut(), onSuccess: () => { qc.invalidateQueries({ queryKey: ['attendance-today'] }); refetch(); } });

  const record = data?.record;
  return (
    <div>
      <PageTitle title="Attendance" subtitle="Check in and out" />
      <Card>
        <div className="space-y-3 text-sm">
          <div>Check-in: {formatTime(record?.check_in_at)}</div>
          <div>Check-out: {formatTime(record?.check_out_at)}</div>
          <div>Status: {record?.status ?? '—'}</div>
          <div className="flex gap-2">
            <Button onClick={() => checkIn.mutate()} disabled={!!record?.check_in_at || checkIn.isPending}>Check in</Button>
            <Button variant="secondary" onClick={() => checkOut.mutate()} disabled={!record?.check_in_at || !!record?.check_out_at || checkOut.isPending}>Check out</Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
