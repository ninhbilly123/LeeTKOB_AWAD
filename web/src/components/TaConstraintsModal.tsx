import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useApiClient } from '../api/api-context';
import { useAuth } from '../auth/auth-context-core';
import type {
  ConstraintRevisionItem,
  ConstraintType,
  TaLabDetail,
  UpdateLabConstraintItem,
} from '../types/lab';
import { isApiError, type Rfc9457ProblemDetails } from '../types/problem-details';
import { parseBanListFromConstraintText } from '../utils/constraints';
import { formatDateTimeVi } from '../utils/utf8';
import { ProblemBanner } from './ProblemBanner';
import { LoadingPanel } from './StatePanels';

interface TaConstraintsModalProps {
  labId: string;
  open: boolean;
  onClose: () => void;
  onSaved?: (recheckQueuedCount: number) => void;
}

interface EditableConstraintRow {
  key: string;
  id?: string;
  code: string;
  type: ConstraintType;
  description: string;
  originalDescription: string;
  originalPatterns: string[];
  deduction: string;
  originalDeduction: number | null;
}

const ACTION_LABELS: Record<ConstraintRevisionItem['action'], string> = {
  CREATE: 'THÊM (TRƯỚC MỞ)',
  UPDATE: 'CẬP NHẬT',
  DELETE: 'ĐÃ XÓA',
};

export function TaConstraintsModal({ labId, open, onClose, onSaved }: TaConstraintsModalProps) {
  const api = useApiClient();
  const { session } = useAuth();
  const headingId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const firstInvalidRef = useRef<HTMLInputElement | null>(null);

  const [lab, setLab] = useState<TaLabDetail | null>(null);
  const [rows, setRows] = useState<EditableConstraintRow[]>([]);
  const [revisions, setRevisions] = useState<ConstraintRevisionItem[]>([]);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [problem, setProblem] = useState<Rfc9457ProblemDetails | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadLabAndRevisions = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    setProblem(null);
    setNotice(null);
    setSubmitted(false);
    setTouched({});
    try {
      const [taLab, revRes] = await Promise.all([
        api.getTaLab(session.accessToken, labId),
        api.listLabConstraintRevisions
          ? api.listLabConstraintRevisions(session.accessToken, labId)
          : Promise.resolve({ labId, constraintsUpdatedAt: null, revisions: [] }),
      ]);
      setLab(taLab);
      setRevisions(revRes.revisions);
      setRows(
        taLab.constraints.map((c) => ({
          key: c.id,
          id: c.id,
          code: c.code,
          type: c.type,
          description: c.description,
          originalDescription: c.description,
          originalPatterns: [...c.patterns],
          deduction: String(c.deduction),
          originalDeduction: c.deduction,
        })),
      );
      setReason('');
    } catch (err) {
      if (isApiError(err)) {
        setProblem(err.problem);
      }
    } finally {
      setLoading(false);
    }
  }, [api, labId, session]);

  // Open/close native <dialog> via showModal() so focus containment, top-layer, and Esc work natively
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open && typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else if (!dialog.open) {
        dialog.setAttribute('open', '');
      }
      void loadLabAndRevisions();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [loadLabAndRevisions, open]);

  // Safari fallback for <dialog closedby="any"> using pointerdown + pointerup bounding-rect check
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };

    let pressedOutside = false;
    const handlePointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const handlePointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event) && dialog.open) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', handlePointerDown);
    dialog.addEventListener('pointerup', handlePointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', handlePointerDown);
      dialog.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  const isPublished = Boolean(lab?.publishedAt);
  const isPostOpen = lab ? Date.now() >= Date.parse(lab.openedAt) : true;
  const canEdit = Boolean(lab && !isPublished && api.updateLabConstraints);
  const canAddNew = canEdit && !isPostOpen;

  const getRowErrors = (row: EditableConstraintRow) => {
    const codeErr = !row.code.trim() ? 'Mã ràng buộc không được để trống.' : null;
    const descErr = !row.description.trim() ? 'Mô tả ràng buộc không được để trống.' : null;
    const num = Number(row.deduction);
    let deductErr: string | null = null;
    if (row.deduction.trim() === '' || !Number.isFinite(num) || num < 0 || num > 10) {
      deductErr = 'Mức trừ phải nằm trong khoảng 0 đến 10.';
    } else if (isPostOpen && row.originalDeduction !== null && num > row.originalDeduction) {
      deductErr = `Sau khi mở nhận bài không được tăng mức trừ quá ${row.originalDeduction} điểm.`;
    }
    return { codeErr, descErr, deductErr };
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session || !lab || !api.updateLabConstraints || isPublished) return;

    setSubmitted(true);
    setProblem(null);
    setNotice(null);

    const seenCodes = new Set<string>();
    for (const row of rows) {
      const { codeErr, descErr, deductErr } = getRowErrors(row);
      if (codeErr || descErr || deductErr) {
        firstInvalidRef.current?.focus();
        return;
      }
      const code = row.code.trim();
      if (seenCodes.has(code)) {
        setProblem({
          type: 'https://leetkob.edu.vn/errors/bad-request',
          title: 'Bad Request',
          status: 400,
          detail: `Mã ràng buộc '${code}' bị trùng lặp trong danh sách.`,
          instance: `/labs/${labId}/constraints`,
        });
        return;
      }
      seenCodes.add(code);
    }

    const payload: UpdateLabConstraintItem[] = rows.map((row) => {
      const trimmedDesc = row.description.trim();
      let patterns: string[] = [];
      if (row.type === 'BAN_LIST') {
        const parsed = parseBanListFromConstraintText(trimmedDesc);
        patterns =
          parsed.length > 0
            ? parsed
            : trimmedDesc === row.originalDescription.trim()
              ? row.originalPatterns
              : [];
      }
      return {
        ...(row.id ? { id: row.id } : {}),
        code: row.code.trim(),
        type: row.type,
        description: trimmedDesc,
        patterns,
        deduction: Number(row.deduction),
      };
    });

    setSaving(true);
    try {
      const result = await api.updateLabConstraints(
        session.accessToken,
        labId,
        payload,
        reason.trim() ? reason.trim() : null,
      );
      setLab(result.lab);
      setRows(
        result.lab.constraints.map((c) => ({
          key: c.id,
          id: c.id,
          code: c.code,
          type: c.type,
          description: c.description,
          originalDescription: c.description,
          originalPatterns: [...c.patterns],
          deduction: String(c.deduction),
          originalDeduction: c.deduction,
        })),
      );
      if (api.listLabConstraintRevisions) {
        const latestRevs = await api.listLabConstraintRevisions(session.accessToken, labId);
        setRevisions(latestRevs.revisions);
      } else if (result.revisions.length > 0) {
        setRevisions((prev) => [...result.revisions, ...prev]);
      }
      setReason('');
      setSubmitted(false);
      setTouched({});
      setNotice(
        result.revisions.length === 0
          ? 'Không có thay đổi nào cần lưu.'
          : `Đã lưu ${result.revisions.length} thay đổi ràng buộc.${result.recheckQueuedCount > 0 ? ` Đã hủy đề xuất cũ và xếp lại hàng chờ soát cho ${result.recheckQueuedCount} bài AC.` : ''}`,
      );
      onSaved?.(result.recheckQueuedCount);
    } catch (err) {
      if (isApiError(err)) {
        setProblem(err.problem);
      }
    } finally {
      setSaving(false);
    }
  };

  firstInvalidRef.current = null;

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog"
      style={{ maxWidth: 'min(820px, 95vw)', maxHeight: '88vh', overflowY: 'auto' }}
      aria-labelledby={headingId}
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '0.75rem',
          marginBottom: '0.75rem',
        }}
      >
        <h2 id={headingId} style={{ margin: 0, fontSize: '1.15rem' }}>
          Quản lý &amp; Sửa ràng buộc
        </h2>
        <button type="button" className="btn" autoFocus onClick={() => dialogRef.current?.close()}>
          Đóng
        </button>
      </div>

      {loading ? (
        <LoadingPanel message="Đang tải danh sách ràng buộc và lịch sử sửa..." />
      ) : (
        <>
          {lab && (
            <div className="notice-box" role="status" style={{ marginBottom: '0.85rem' }}>
              {isPublished ? (
                <span>
                  <strong>Đã công bố điểm:</strong> Không thể sửa ràng buộc nữa. Bạn chỉ có thể xem
                  lịch sử sửa bên dưới hoặc xử lý khiếu nại / chỉnh điểm từng bài.
                </span>
              ) : isPostOpen ? (
                <span>
                  <strong>Lab đang mở nhận bài:</strong> <strong>Không được thêm</strong> ràng buộc
                  mới và <strong>không được tăng</strong> mức trừ. Chỉ được sửa câu chữ cho rõ hơn
                  (không đổi ý nghĩa), giảm mức trừ hoặc xóa hẳn; hệ thống sẽ lưu lịch sử sửa và
                  soát lại các bài AC.
                </span>
              ) : (
                <span>
                  <strong>Trước thời điểm mở nhận bài ({formatDateTimeVi(lab.openedAt)}):</strong>{' '}
                  TA được thêm, sửa, thay đổi mức trừ và xóa ràng buộc tự do.
                </span>
              )}
            </div>
          )}

          {problem && <ProblemBanner problem={problem} />}
          {notice && (
            <div className="notice-box" role="status" style={{ marginBottom: '0.85rem' }}>
              {notice}
            </div>
          )}

          {lab && (
            <form onSubmit={handleSubmit} noValidate>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.5rem',
                  marginBottom: '0.75rem',
                  flexWrap: 'wrap',
                }}
              >
                <div className="field-hint">
                  Tổng số ràng buộc hiện tại: <strong>{rows.length}</strong>
                  {lab.constraintsUpdatedAt
                    ? ` • Cập nhật gần nhất: ${formatDateTimeVi(lab.constraintsUpdatedAt)}`
                    : ''}
                </div>
                {canAddNew && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      setRows((prev) => [
                        ...prev,
                        {
                          key: `new_${Date.now()}_${prev.length}`,
                          code: `C${prev.length + 1}`,
                          type: 'SEMANTIC_LLM',
                          description: '',
                          originalDescription: '',
                          originalPatterns: [],
                          deduction: '2',
                          originalDeduction: null,
                        },
                      ])
                    }
                  >
                    + Thêm ràng buộc mới
                  </button>
                )}
              </div>

              {rows.length === 0 ? (
                <p className="field-hint" style={{ marginBottom: '1rem' }}>
                  Lab hiện không còn ràng buộc nào (bài đạt AC sẽ được 10 điểm nếu lưu danh sách
                  rỗng).
                </p>
              ) : (
                <div style={{ display: 'grid', gap: '0.75rem', marginBottom: '1rem' }}>
                  {rows.map((row, idx) => {
                    const { codeErr, descErr, deductErr } = getRowErrors(row);
                    const showCodeErr = Boolean(
                      (touched[`${row.key}:code`] || submitted) && codeErr,
                    );
                    const showDescErr = Boolean(
                      (touched[`${row.key}:desc`] || submitted) && descErr,
                    );
                    const showDeductErr = Boolean(
                      (touched[`${row.key}:deduction`] || submitted) && deductErr,
                    );
                    const deductHintId = `edit-con-deduct-hint-${row.key}`;
                    const deductErrId = `edit-con-deduct-err-${row.key}`;
                    const descErrId = `edit-con-desc-err-${row.key}`;

                    return (
                      <fieldset
                        key={row.key}
                        style={{
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 'var(--radius-sm)',
                          padding: '0.85rem',
                          margin: 0,
                        }}
                      >
                        <legend style={{ fontWeight: 700, padding: '0 0.35rem' }}>
                          Ràng buộc {row.code || `#${idx + 1}`}
                        </legend>
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
                            gap: '0.65rem',
                            alignItems: 'start',
                          }}
                        >
                          <div className="field" style={{ marginBottom: '0.5rem' }}>
                            <label htmlFor={`edit-con-code-${row.key}`}>Mã ràng buộc</label>
                            <input
                              id={`edit-con-code-${row.key}`}
                              className="mono"
                              value={row.code}
                              disabled={!canEdit || (isPostOpen && Boolean(row.id))}
                              aria-invalid={showCodeErr ? 'true' : 'false'}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((item) =>
                                    item.key === row.key ? { ...item, code: e.target.value } : item,
                                  ),
                                )
                              }
                              onBlur={() =>
                                setTouched((prev) => ({ ...prev, [`${row.key}:code`]: true }))
                              }
                            />
                            {showCodeErr && <span className="field-error">{codeErr}</span>}
                          </div>

                          <div className="field" style={{ marginBottom: '0.5rem' }}>
                            <label htmlFor={`edit-con-type-${row.key}`}>Cơ chế</label>
                            <select
                              id={`edit-con-type-${row.key}`}
                              value={row.type}
                              disabled={!canEdit}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((item) =>
                                    item.key === row.key
                                      ? { ...item, type: e.target.value as ConstraintType }
                                      : item,
                                  ),
                                )
                              }
                            >
                              <option value="BAN_LIST">Quy tắc cứng (AST)</option>
                              <option value="SEMANTIC_LLM">Ngữ nghĩa (LLM)</option>
                            </select>
                          </div>

                          <div className="field" style={{ marginBottom: '0.5rem' }}>
                            <label htmlFor={`edit-con-deduct-${row.key}`}>Mức trừ (0–10)</label>
                            <input
                              ref={(el) => {
                                if (showDeductErr && !firstInvalidRef.current) {
                                  firstInvalidRef.current = el;
                                }
                              }}
                              id={`edit-con-deduct-${row.key}`}
                              type="number"
                              step="0.25"
                              min={0}
                              max={
                                isPostOpen && row.originalDeduction !== null
                                  ? row.originalDeduction
                                  : 10
                              }
                              className="mono"
                              disabled={!canEdit}
                              value={row.deduction}
                              aria-invalid={showDeductErr ? 'true' : 'false'}
                              aria-describedby={
                                showDeductErr ? `${deductHintId} ${deductErrId}` : deductHintId
                              }
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((item) =>
                                    item.key === row.key
                                      ? { ...item, deduction: e.target.value }
                                      : item,
                                  ),
                                )
                              }
                              onBlur={() =>
                                setTouched((prev) => ({
                                  ...prev,
                                  [`${row.key}:deduction`]: true,
                                }))
                              }
                            />
                            <span id={deductHintId} className="field-hint">
                              {isPostOpen && row.originalDeduction !== null
                                ? `Chỉ được giữ hoặc giảm (≤ ${row.originalDeduction}đ)`
                                : 'Từ 0 đến 10 điểm'}
                            </span>
                            {showDeductErr && (
                              <span id={deductErrId} className="field-error">
                                {deductErr}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="field" style={{ marginBottom: '0.5rem' }}>
                          <label htmlFor={`edit-con-desc-${row.key}`}>
                            Nội dung ràng buộc hiển thị cho sinh viên
                          </label>
                          <input
                            ref={(el) => {
                              if (showDescErr && !firstInvalidRef.current) {
                                firstInvalidRef.current = el;
                              }
                            }}
                            id={`edit-con-desc-${row.key}`}
                            disabled={!canEdit}
                            value={row.description}
                            aria-invalid={showDescErr ? 'true' : 'false'}
                            aria-describedby={showDescErr ? descErrId : undefined}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((item) =>
                                  item.key === row.key
                                    ? { ...item, description: e.target.value }
                                    : item,
                                ),
                              )
                            }
                            onBlur={() =>
                              setTouched((prev) => ({ ...prev, [`${row.key}:desc`]: true }))
                            }
                          />
                          {showDescErr && (
                            <span id={descErrId} className="field-error">
                              {descErr}
                            </span>
                          )}
                        </div>

                        {row.type === 'BAN_LIST' &&
                          (() => {
                            const parsedSymbols = parseBanListFromConstraintText(row.description);
                            return (
                              <div className="mb-2 rounded-sm border border-line-subtle bg-subtle/60 px-3 py-2 text-xs">
                                {parsedSymbols.length > 0 ? (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-semibold text-ink-secondary">
                                      AST tự động chặn ({parsedSymbols.length}):
                                    </span>
                                    {parsedSymbols.map((sym) => (
                                      <code
                                        key={sym}
                                        className="mono rounded border border-line-subtle bg-surface px-1.5 py-0.5 text-[11px] font-semibold text-ink-primary"
                                      >
                                        {sym}
                                      </code>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-ink-muted">
                                    Chưa nhận diện ký hiệu AST — muốn checker chạy luật cứng, hãy
                                    bắt đầu bằng <code>Do not use</code> hoặc{' '}
                                    <code>Do not call</code> và đặt tên hàm/header bị cấm trong cặp
                                    dấu <code>`...`</code> (ví dụ: <code>`std::sort`</code>); nếu
                                    không, checker sẽ chuyển sang chấm bằng LLM.
                                  </span>
                                )}
                              </div>
                            );
                          })()}

                        {canEdit && (
                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="btn btn-danger"
                              onClick={() =>
                                setRows((prev) => prev.filter((item) => item.key !== row.key))
                              }
                            >
                              Xóa ràng buộc {row.code}
                            </button>
                          </div>
                        )}
                      </fieldset>
                    );
                  })}
                </div>
              )}

              {canEdit && (
                <>
                  <div className="field">
                    <label htmlFor="edit-con-reason">
                      Lý do chỉnh sửa ràng buộc (lưu lịch sử cho sinh viên đối chiếu)
                    </label>
                    <input
                      id="edit-con-reason"
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Ví dụ: Làm rõ câu chữ và giảm mức trừ C1 từ 3 xuống 2 điểm."
                    />
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'flex-end',
                      gap: '0.6rem',
                      marginBottom: '1rem',
                    }}
                  >
                    <button
                      type="button"
                      className="btn"
                      onClick={() => dialogRef.current?.close()}
                    >
                      Hủy
                    </button>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={saving}
                      aria-busy={saving}
                    >
                      {saving ? 'Đang lưu & xếp soát lại...' : 'Lưu thay đổi ràng buộc'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          <section
            style={{
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: '0.85rem',
            }}
            aria-label="Lịch sử sửa ràng buộc"
          >
            <h3 style={{ margin: '0 0 0.5rem', fontSize: '1rem' }}>
              Lịch sử sửa ràng buộc ({revisions.length})
            </h3>
            {revisions.length === 0 ? (
              <p className="field-hint" style={{ margin: 0 }}>
                Chưa có lần chỉnh sửa ràng buộc nào được ghi nhận cho bài Lab này.
              </p>
            ) : (
              <ul
                style={{
                  listStyle: 'none',
                  padding: 0,
                  margin: 0,
                  display: 'grid',
                  gap: '0.55rem',
                }}
              >
                {revisions.map((rev) => (
                  <li
                    key={rev.id}
                    style={{
                      border: '1px solid var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                      padding: '0.6rem 0.75rem',
                      fontSize: '0.85rem',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <strong className="mono">
                        {rev.constraintCode} — {ACTION_LABELS[rev.action]}
                      </strong>
                      <span className="field-hint mono">{formatDateTimeVi(rev.createdAt)}</span>
                    </div>
                    <div className="mono" style={{ marginTop: '0.2rem' }}>
                      Mức trừ: -{rev.previousDeduction}đ &rarr; -{rev.newDeduction}đ
                    </div>
                    {rev.previousText && (
                      <div className="field-hint">
                        <strong>Trước:</strong> {rev.previousText}
                      </div>
                    )}
                    {rev.newText && (
                      <div>
                        <strong>Sau:</strong> {rev.newText}
                      </div>
                    )}
                    {rev.reason && (
                      <div className="field-hint">
                        <strong>Lý do TA:</strong> {rev.reason}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </dialog>
  );
}
