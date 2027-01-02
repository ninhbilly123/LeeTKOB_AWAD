import { cva, type VariantProps } from 'class-variance-authority';

export const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-tight',
  {
    variants: {
      variant: {
        neutral: 'border-line-subtle bg-subtle text-ink-secondary',
        brand: 'border-brand-600/30 bg-brand-soft text-brand-700',
        pass: 'border-status-pass-border/40 bg-status-pass-bg text-status-pass-text',
        fail: 'border-status-fail-border/40 bg-status-fail-bg text-status-fail-text',
        warn: 'border-status-warn-border/40 bg-status-warn-bg text-status-warn-text',
        compile: 'border-status-compile-border/40 bg-status-compile-bg text-status-compile-text',
        info: 'border-status-info-border/40 bg-status-info-bg text-status-info-text',
      },
    },
    defaultVariants: {
      variant: 'neutral',
    },
  },
);

export type BadgeVariantProps = VariantProps<typeof badgeVariants>;
