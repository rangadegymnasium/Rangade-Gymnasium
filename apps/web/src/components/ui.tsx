/**
 * Rangade Gymnasium UI kit — single import path for pages: `import { Button, DataTable, … } from '@/components/ui'`.
 * See scratchpad contracts/UI_KIT.md for props and examples.
 * Legacy exports (Card, DarkCard, Button, Input, Select, Label, PageTitle, Empty, StatCard, cn) keep working.
 */
export { cn } from './cn';
export { Button, IconButton, Spinner, buttonStyles } from './button';
export type { ButtonProps, ButtonVariant, ButtonSize, IconButtonProps } from './button';
export {
  Label,
  Field,
  FieldError,
  Input,
  DateInput,
  Textarea,
  Select,
  Checkbox,
  Switch,
  Fieldset,
  RadioGroup,
  FormGrid,
  FormActions,
  fullRow,
  controlStyles,
  useFieldIds,
} from './form';
export type { FieldProps, FieldBaseProps, FieldControlProps, InputProps, DateInputProps, TextareaProps, SelectProps, SelectOption, CheckboxProps, SwitchProps, RadioGroupProps } from './form';
export { Card, DarkCard, AccentCard, MetricCard, StatCard, SectionHeader, DescriptionList, CardGrid } from './card';
export type { CardProps, CardGridProps, MetricCardProps, MetricTrend, SectionHeaderProps, Tone } from './card';
export { ProgressRing, ProgressBar, daysRemainingTone } from './progress';
export type { ProgressRingProps, ProgressBarProps } from './progress';
export { StatusChip, Chip, resolveStatus, humaniseStatus } from './status-chip';
export type { StatusChipProps, StatusKind, ChipTone } from './status-chip';
export { DataTable, Pagination } from './data-table';
export type { DataTableColumn, DataTableProps, DataTablePagination, DataTableRowAction, SortState, SortDirection } from './data-table';
export { FilterBar, SearchInput, ChipRow } from './filter-bar';
export type { FilterBarProps, SearchInputProps } from './filter-bar';
export { Tabs, TabsRoot, TabsList, TabsTrigger, TabsContent } from './tabs';
export type { TabsProps, TabItem } from './tabs';
export { Dialog, Sheet, ConfirmDialog, useKeyboardInset } from './dialog';
export type { DialogProps, SheetProps, ConfirmDialogProps } from './dialog';
export { Skeleton, LoadingState, EmptyState, Empty, ErrorState, PermissionDenied, OfflineBanner, Notice, QueryState } from './feedback';
export type { EmptyStateProps, ErrorStateProps, QueryStateProps } from './feedback';
export { PageHeader, PageTitle, GreetingHeader, greeting } from './page-header';
export type { PageHeaderProps, Breadcrumb } from './page-header';
export { Avatar, initials } from './avatar';
export type { AvatarProps } from './avatar';
export { ListItem, IconBubble, QuickAction } from './list-item';
export type { ListItemProps } from './list-item';
export { Timeline } from './timeline';
export type { TimelineItem } from './timeline';
export { Toaster, toast, notify } from './toast';
