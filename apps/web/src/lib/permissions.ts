import type { RolePermissions, UserRole } from '@/types/domain';

export const ADMIN_PERMISSIONS: RolePermissions = {
  health_access: true,
  export_reports: true,
  manage_payments: true,
  reverse_payments: true,
  manage_staff: true,
  manage_settings: true,
  manage_roles: true,
  manage_coupons: true,
  send_whatsapp: true,
  import_data: true,
  verify_upi_payments: true,
};

export const STAFF_PERMISSIONS: RolePermissions = {
  health_access: false,
  export_reports: false,
  manage_payments: false,
  reverse_payments: false,
  manage_staff: false,
  manage_settings: false,
  manage_roles: false,
  manage_coupons: false,
  send_whatsapp: false,
  import_data: false,
  verify_upi_payments: false,
};

export const MEMBER_PERMISSIONS: RolePermissions = {
  health_access: false,
  export_reports: false,
  manage_payments: false,
  reverse_payments: false,
  manage_staff: false,
  manage_settings: false,
  manage_roles: false,
  manage_coupons: false,
  send_whatsapp: false,
  import_data: false,
  verify_upi_payments: false,
};

export function defaultPermissionsForRole(role: UserRole): RolePermissions {
  switch (role) {
    case 'admin':
      return { ...ADMIN_PERMISSIONS };
    case 'staff':
      return { ...STAFF_PERMISSIONS };
    case 'member':
      return { ...MEMBER_PERMISSIONS };
  }
}

export type AppAction =
  | 'member:create'
  | 'member:edit'
  | 'member:delete'
  | 'member:merge'
  | 'member:view_financials'
  | 'health:view'
  | 'health:submit_own'
  | 'plan:manage'
  | 'membership:manage'
  | 'payment:record'
  | 'payment:reverse'
  | 'invoice:finalise'
  | 'invoice:cancel'
  | 'attendance:own'
  | 'attendance:correct'
  | 'staff:manage'
  | 'reports:view'
  | 'reports:export'
  | 'settings:manage'
  | 'roles:manage'
  | 'audit:view'
  | 'task:create'
  | 'task:manage_all'
  | 'reminders:manage';

const MATRIX: Record<UserRole, AppAction[]> = {
  admin: [
    'member:create',
    'member:edit',
    'member:delete',
    'member:merge',
    'member:view_financials',
    'health:view',
    'health:submit_own',
    'plan:manage',
    'membership:manage',
    'payment:record',
    'payment:reverse',
    'invoice:finalise',
    'invoice:cancel',
    'attendance:own',
    'attendance:correct',
    'staff:manage',
    'reports:view',
    'reports:export',
    'settings:manage',
    'roles:manage',
    'audit:view',
    'task:create',
    'task:manage_all',
    'reminders:manage',
  ],
  staff: ['member:create', 'member:edit', 'attendance:own', 'task:create', 'task:manage_all'],
  member: ['health:submit_own'],
};

export function can(role: UserRole | null | undefined, action: AppAction): boolean {
  if (!role) return false;
  return MATRIX[role].includes(action);
}

export function canViewHealth(role: UserRole | null | undefined, permissions?: RolePermissions | null): boolean {
  if (role === 'admin' && permissions?.health_access !== false) return true;
  return Boolean(permissions?.health_access);
}

export const ROLE_LABEL: Record<UserRole, string> = {
  admin: 'Admin / Owner',
  staff: 'Staff',
  member: 'Member',
};

export function homeRouteForRole(role: UserRole): string {
  switch (role) {
    case 'admin':
      return '/admin';
    case 'staff':
      return '/staff';
    case 'member':
      return '/member';
  }
}
