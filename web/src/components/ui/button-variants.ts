import { cva, type VariantProps } from 'class-variance-authority';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-55',
  {
    variants: {
      variant: {
        default: 'border border-line-strong bg-surface text-ink-primary hover:bg-hover shadow-sm',
        primary:
          'border border-brand-600 bg-brand-600 text-brand-on hover:bg-brand-700 hover:border-brand-700 shadow-sm',
        danger:
          'border border-status-fail-border bg-status-fail-bg text-status-fail-text hover:opacity-90',
        ghost:
          'border border-transparent bg-transparent text-ink-secondary hover:bg-subtle hover:text-ink-primary',
        outline: 'border border-line-subtle bg-transparent text-ink-primary hover:bg-subtle',
      },
      size: {
        sm: 'h-8 px-2.5 text-xs',
        md: 'h-9 px-3.5 text-sm',
        lg: 'h-10 px-4 text-sm',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'md',
    },
  },
);

export type ButtonVariantProps = VariantProps<typeof buttonVariants>;
