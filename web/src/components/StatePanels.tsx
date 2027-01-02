import React from 'react';
import { Link } from 'react-router-dom';
import { defaultHomePathForRole, useAuth } from '../auth/auth-context-core';

export function LoadingPanel({ message = 'Đang tải dữ liệu...' }: { message?: string }) {
  return (
    <div className="card" role="status" aria-live="polite" aria-busy="true">
      <p className="m-0 font-medium text-ink-secondary">{message}</p>
    </div>
  );
}

interface EmptyPanelProps {
  title: string;
  description: string;
  action?: React.ReactNode;
}

export function EmptyPanel({ title, description, action }: EmptyPanelProps) {
  return (
    <div className="card px-5 py-8 text-center">
      <h2 className="mt-0 text-[1.1rem]">{title}</h2>
      <p className={`text-ink-secondary ${action ? 'mb-5' : 'mb-0'}`}>{description}</p>
      {action}
    </div>
  );
}

interface ForbiddenPanelProps {
  status?: number;
  message?: string;
}

/**
 * Handles both 403 Forbidden (PA#2/PA#3 contract) and 404 Not Found (Session 06 resource hiding)
 * cleanly without revealing details of another class's resources.
 */
export function ForbiddenPanel({
  status = 403,
  message = 'Bạn không có quyền truy cập vào tài nguyên này hoặc tài nguyên không thuộc lớp học của bạn.',
}: ForbiddenPanelProps) {
  const { session } = useAuth();
  const home = session ? defaultHomePathForRole(session.user.role) : '/login';

  return (
    <section className="container-page" aria-labelledby="forbidden-heading">
      <div className="card mx-auto mt-8 max-w-[640px] border-status-fail-border" role="alert">
        <p className="mono m-0 font-bold text-status-fail-text">HTTP {status}</p>
        <h1 id="forbidden-heading" className="mb-3 mt-1.5 text-[1.35rem]">
          {status === 404 ? 'Không tìm thấy hoặc không có quyền truy cập' : 'Truy cập bị từ chối'}
        </h1>
        <p className="mb-5 text-ink-secondary">{message}</p>
        <Link to={home} className="btn btn-primary">
          Quay về trang chính
        </Link>
      </div>
    </section>
  );
}
