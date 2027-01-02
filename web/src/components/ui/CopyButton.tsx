import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Copy } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useToast } from './toast-context';

let lastLiveAnnouncement = '';

function legacyCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export interface CopyButtonProps {
  value: string;
  ariaLabel: string;
  label?: string;
  toastMessage?: string;
  tone?: 'surface' | 'dark';
  className?: string;
}

/**
 * Accessible 1-click copy button following Modern Web Guidance (copy-button):
 * - Uses Async Clipboard API with focus-preserving legacy fallback.
 * - Never disables itself during feedback so focus stays intact and retries work.
 * - Announces status via an external live region (deduped for VoiceOver) + toast.
 */
export function CopyButton({
  value,
  ariaLabel,
  label,
  toastMessage,
  tone = 'surface',
  className,
}: CopyButtonProps) {
  const { pushToast } = useToast();
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [liveMessage, setLiveMessage] = useState('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const announce = useCallback((ok: boolean) => {
    let msg = ok ? 'Đã sao chép' : 'Không thể sao chép';
    if (msg === lastLiveAnnouncement) {
      msg += '\u00A0';
    }
    lastLiveAnnouncement = msg;
    setLiveMessage(msg);
  }, []);

  const handleCopy = useCallback(async () => {
    if (!value) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    let ok = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        ok = true;
      } else {
        ok = legacyCopyText(value);
      }
    } catch {
      ok = legacyCopyText(value);
    }

    setStatus(ok ? 'copied' : 'failed');
    announce(ok);
    pushToast(
      ok ? (toastMessage ?? `Đã sao chép ${value}`) : 'Không thể sao chép vào bộ nhớ tạm.',
      ok ? 'success' : 'error',
    );

    timerRef.current = window.setTimeout(() => {
      setStatus('idle');
      setLiveMessage('');
      timerRef.current = null;
    }, 2000);
  }, [announce, pushToast, toastMessage, value]);

  return (
    <span className="inline-flex items-center">
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={label ? undefined : ariaLabel}
        title={ariaLabel}
        data-copied={status === 'copied' ? '' : undefined}
        data-failed={status === 'failed' ? '' : undefined}
        className={cn(
          'inline-flex min-h-7 min-w-7 items-center justify-center gap-1.5 rounded-sm border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-1',
          tone === 'dark'
            ? 'border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-700 hover:text-white'
            : 'border-line-subtle bg-surface text-ink-secondary hover:bg-subtle hover:text-ink-primary',
          status === 'copied' &&
            (tone === 'dark'
              ? 'border-emerald-500/60 bg-emerald-950/80 text-emerald-300'
              : 'border-status-pass-border/60 bg-status-pass-bg text-status-pass-text'),
          status === 'failed' &&
            (tone === 'dark'
              ? 'border-red-500/60 bg-red-950/80 text-red-300'
              : 'border-status-fail-border/60 bg-status-fail-bg text-status-fail-text'),
          className,
        )}
      >
        {status === 'copied' ? (
          <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : status === 'failed' ? (
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        {label && <span>{status === 'copied' ? 'Đã chép' : label}</span>}
      </button>
      <span role="status" className="sr-only">
        {liveMessage}
      </span>
    </span>
  );
}
