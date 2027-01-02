import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Code2, Trash2 } from 'lucide-react';
import { cn } from '../lib/cn';
import { formatKilobytes } from '../utils/utf8';
import { CopyButton } from './ui/CopyButton';
import styles from './CodeEditor.module.css';

export interface CodeEditorProps {
  id: string;
  label: string;
  value: string;
  onChange: (nextCode: string) => void;
  onBlur?: () => void;
  onShortcutSubmit?: () => void;
  byteCount: number;
  maxBytes: number;
  isOverLimit: boolean;
  invalid?: boolean;
  describedBy?: string;
  sizeHintId?: string;
  placeholder?: string;
  disabled?: boolean;
  fileName?: string;
  compilerFlags?: string;
  headerActions?: React.ReactNode;
}

function computeLineCol(text: string, selectionStart: number): { line: number; col: number } {
  const before = text.slice(0, Math.max(0, selectionStart));
  const lines = before.split('\n');
  const line = lines.length;
  const col = (lines[lines.length - 1]?.length ?? 0) + 1;
  return { line, col };
}

/**
 * Lightweight accessible C++17 IDE editor wrapping a native <textarea>.
 * Preserves full screen-reader, IME, mobile keyboard, and Vitest label semantics
 * while providing a dark IDE frame, scroll-synced line gutter, Tab/Shift+Tab
 * indentation, Ctrl/Cmd+Enter submit shortcut, and live UTF-8 byte counter.
 */
export function CodeEditor({
  id,
  label,
  value,
  onChange,
  onBlur,
  onShortcutSubmit,
  byteCount,
  maxBytes,
  isOverLimit,
  invalid = false,
  describedBy,
  sizeHintId,
  placeholder,
  disabled = false,
  fileName = 'main.cpp',
  compilerFlags = 'g++ -std=c++17 -O2',
  headerActions,
}: CodeEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const [cursor, setCursor] = useState<{ line: number; col: number }>({ line: 1, col: 1 });

  const lineCount = useMemo(() => {
    const count = value.split('\n').length;
    return Math.max(12, count);
  }, [value]);

  const syncCursor = useCallback((target?: HTMLTextAreaElement | null, textOverride?: string) => {
    const el = target ?? textareaRef.current;
    if (!el) return;
    const text = textOverride ?? el.value;
    setCursor(computeLineCol(text, el.selectionStart ?? 0));
  }, []);

  const handleScroll = useCallback(() => {
    if (textareaRef.current && gutterRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  }, []);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        if (onShortcutSubmit && !disabled) {
          event.preventDefault();
          onShortcutSubmit();
        }
        return;
      }

      if (event.key !== 'Tab') return;
      event.preventDefault();

      const el = event.currentTarget;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? start;
      const indent = '  ';

      if (event.shiftKey) {
        // Outdent current line (or all selected lines) by up to 2 leading spaces
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const selectedBlock = value.slice(lineStart, end);
        const lines = selectedBlock.split('\n');
        let removedFirst = 0;
        let removedTotal = 0;
        const nextLines = lines.map((line, index) => {
          const match = line.match(/^( {1,2}|\t)/);
          if (!match) return line;
          const len = match[0].length;
          if (index === 0) removedFirst = len;
          removedTotal += len;
          return line.slice(len);
        });
        if (removedTotal === 0) return;

        const nextValue = value.slice(0, lineStart) + nextLines.join('\n') + value.slice(end);
        const nextStart = Math.max(lineStart, start - removedFirst);
        const nextEnd = Math.max(nextStart, end - removedTotal);
        onChange(nextValue);
        window.requestAnimationFrame(() => {
          el.setSelectionRange(nextStart, nextEnd);
          syncCursor(el, nextValue);
        });
        return;
      }

      if (start === end) {
        const nextValue = value.slice(0, start) + indent + value.slice(end);
        const nextPos = start + indent.length;
        onChange(nextValue);
        window.requestAnimationFrame(() => {
          el.setSelectionRange(nextPos, nextPos);
          syncCursor(el, nextValue);
        });
        return;
      }

      // Multi-line Tab indent
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const selectedBlock = value.slice(lineStart, end);
      const lines = selectedBlock.split('\n');
      const nextBlock = lines.map((line) => indent + line).join('\n');
      const nextValue = value.slice(0, lineStart) + nextBlock + value.slice(end);
      const nextStart = start + indent.length;
      const nextEnd = end + indent.length * lines.length;
      onChange(nextValue);
      window.requestAnimationFrame(() => {
        el.setSelectionRange(nextStart, nextEnd);
        syncCursor(el, nextValue);
      });
    },
    [disabled, onChange, onShortcutSubmit, syncCursor, value],
  );

  const percentUsed = Math.min(100, Math.round((byteCount / Math.max(1, maxBytes)) * 100));

  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-semibold text-ink-primary">
          {label}
        </label>
        {!disabled && (
          <span className="text-xs text-ink-muted">
            <kbd className="rounded border border-line-subtle bg-subtle px-1 py-0.5 font-mono text-[11px]">
              Tab
            </kbd>{' '}
            thụt lề ·{' '}
            <kbd className="rounded border border-line-subtle bg-subtle px-1 py-0.5 font-mono text-[11px]">
              Ctrl+Enter
            </kbd>{' '}
            nộp nhanh
          </span>
        )}
      </div>

      <div className={cn(styles.shell, invalid && styles.shellInvalid)}>
        <div className={styles.chrome}>
          <div className="flex min-w-0 items-center gap-2.5">
            <span className={styles.fileTab}>
              <Code2 className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
              {fileName}
            </span>
            <span className={styles.compilerHint}>{compilerFlags}</span>
          </div>

          <div className="flex items-center gap-1.5">
            {headerActions}
            {value.length > 0 && (
              <>
                <CopyButton
                  value={value}
                  ariaLabel="Sao chép mã nguồn trong trình soạn thảo"
                  toastMessage="Đã sao chép mã nguồn C++17"
                  tone="dark"
                />
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => {
                      onChange('');
                      setCursor({ line: 1, col: 1 });
                      textareaRef.current?.focus();
                    }}
                    aria-label="Xóa mã nguồn trong trình soạn thảo"
                    title="Xóa mã nguồn"
                    className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-sm border border-slate-700 bg-slate-800/80 px-2 py-1 text-xs text-slate-300 transition-colors hover:border-red-500/60 hover:bg-red-950/70 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <div className={styles.body}>
          <div ref={gutterRef} className={styles.gutter} aria-hidden="true">
            {Array.from({ length: lineCount }, (_, idx) => {
              const ln = idx + 1;
              return (
                <span
                  key={ln}
                  className={cn(styles.gutterLine, cursor.line === ln && styles.gutterLineActive)}
                >
                  {ln}
                </span>
              );
            })}
          </div>

          <textarea
            ref={textareaRef}
            id={id}
            rows={12}
            disabled={disabled}
            className={styles.textarea}
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              syncCursor(e.target, e.target.value);
            }}
            onBlur={onBlur}
            onScroll={handleScroll}
            onKeyDown={handleKeyDown}
            onKeyUp={(e) => syncCursor(e.currentTarget)}
            onClick={(e) => syncCursor(e.currentTarget)}
            onSelect={(e) => syncCursor(e.currentTarget)}
            aria-invalid={invalid ? 'true' : undefined}
            aria-describedby={describedBy}
            placeholder={placeholder}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>

        <div id={sizeHintId} className={cn(styles.footer, isOverLimit && styles.footerOverLimit)}>
          <div className="flex flex-wrap items-center gap-3">
            <span>
              Ln {cursor.line}, Col {cursor.col}
            </span>
            <span>
              Dung lượng UTF-8: {formatKilobytes(byteCount)} / {formatKilobytes(maxBytes)} (
              {byteCount} bytes)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-slate-800 sm:inline-block"
              aria-hidden="true"
            >
              <span
                className={cn(
                  'block h-full rounded-full transition-all',
                  isOverLimit ? 'bg-red-400' : percentUsed > 80 ? 'bg-amber-400' : 'bg-blue-400',
                )}
                style={{ width: `${percentUsed}%` }}
              />
            </span>
            {isOverLimit && (
              <span className="rounded bg-red-950/90 px-1.5 py-0.5 text-[11px] font-semibold text-red-200">
                Vượt giới hạn 64 KB
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
