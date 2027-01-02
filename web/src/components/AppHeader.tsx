import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Activity, BookOpen, Code2, FolderKanban, LogOut, Menu, Moon, Sun, X } from 'lucide-react';
import { useApiClient } from '../api/api-context';
import { defaultHomePathForRole, useAuth } from '../auth/auth-context-core';
import { cn } from '../lib/cn';
import { useTheme } from './theme-context';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';

export function AppHeader() {
  const api = useApiClient();
  const { session, logout } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const navItems = session
    ? session.user.role === 'ADMIN'
      ? [
          { to: '/admin/classes', label: 'Quản lý Lớp học', icon: FolderKanban },
          { to: '/admin/observability', label: 'Giám sát & Chi phí LLM', icon: Activity },
        ]
      : session.user.role === 'OBSERVER'
        ? [{ to: '/admin/observability', label: 'Giám sát hệ thống (Chỉ đọc)', icon: Activity }]
        : session.user.role === 'TA'
          ? [{ to: '/ta/classes', label: 'Lớp & Bài Lab (TA)', icon: FolderKanban }]
          : [{ to: '/student/labs', label: 'Bài Lab của tôi', icon: BookOpen }]
    : [{ to: '/login', label: 'Đăng nhập', icon: Code2 }];

  const homePath = session ? defaultHomePathForRole(session.user.role) : '/login';
  const initials = session
    ? session.user.displayName
        .replace(/\([^)]*\)/g, '')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(-2)
        .map((part) => part[0]?.toUpperCase() ?? '')
        .join('') || 'LK'
    : 'LK';

  return (
    <header className="sticky top-0 z-30 border-b border-line-subtle bg-surface/95 shadow-sm backdrop-blur">
      <a href="#main-content" className="skip-link">
        Chuyển tới nội dung chính
      </a>
      <div className="mx-auto flex min-h-[56px] max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-2 lg:px-6">
        {/* Brand + Mode */}
        <div className="flex items-center gap-2.5">
          <Link
            to={homePath}
            className="inline-flex items-center gap-2 font-extrabold tracking-tight text-ink-primary no-underline hover:no-underline"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-sm bg-brand-600 text-brand-on shadow-sm">
              <Code2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="text-[1.05rem]">LeeTKOB</span>
          </Link>
          <span
            className="mono hidden rounded-full border border-line-subtle bg-subtle px-2 py-0.5 text-[11px] font-semibold text-ink-secondary sm:inline-flex"
            title="Chế độ lớp dữ liệu hiện tại"
          >
            {api.mode === 'mock' ? 'MOCK API' : 'LIVE HTTP'}
          </span>
        </div>

        {/* Desktop Primary Nav */}
        <nav
          id="primary-nav"
          aria-label="Điều hướng chính"
          className={cn(
            'order-3 w-full border-t border-line-subtle pt-2 md:order-2 md:w-auto md:border-t-0 md:pt-0',
            mobileMenuOpen ? 'block' : 'hidden md:block',
          )}
        >
          <ul className="m-0 flex list-none flex-col gap-1 p-0 md:flex-row md:items-center">
            {navItems.map((item) => {
              const isActive = pathname === item.to || pathname.startsWith(`${item.to}/`);
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => setMobileMenuOpen(false)}
                    className={cn(
                      'inline-flex w-full items-center gap-1.5 rounded-sm px-3 py-1.5 text-sm font-semibold no-underline transition-colors hover:no-underline md:w-auto',
                      isActive
                        ? 'bg-brand-soft text-brand-700'
                        : 'text-ink-secondary hover:bg-subtle hover:text-ink-primary',
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Right Utility Actions */}
        <div className="order-2 flex items-center gap-1.5 md:order-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={toggleTheme}
            aria-label="Chuyển đổi giao diện sáng và tối"
            title={resolvedTheme === 'dark' ? 'Chuyển sang Chế độ Sáng' : 'Chuyển sang Chế độ Tối'}
            className="px-2"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )}
            <span className="hidden xl:inline">
              {resolvedTheme === 'dark' ? 'Chế độ Sáng' : 'Chế độ Tối'}
            </span>
          </Button>

          {session && (
            <div className="flex items-center gap-2 border-l border-line-subtle pl-2">
              <span
                className="hidden h-7 w-7 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand-700 sm:inline-flex"
                aria-hidden="true"
              >
                {initials}
              </span>
              <Badge variant="info" className="mono px-2 py-0.5 text-[11px]">
                {session.user.role}
              </Badge>
              <span className="hidden max-w-[160px] truncate text-xs font-medium text-ink-secondary lg:inline">
                {session.user.displayName}
              </span>
              <Button variant="default" size="sm" onClick={handleLogout}>
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Đăng xuất</span>
              </Button>
            </div>
          )}

          <Button
            variant="outline"
            size="sm"
            className="px-2 md:hidden"
            aria-expanded={mobileMenuOpen}
            aria-controls="primary-nav"
            aria-label={mobileMenuOpen ? 'Đóng menu điều hướng' : 'Mở menu điều hướng'}
            onClick={() => setMobileMenuOpen((prev) => !prev)}
          >
            {mobileMenuOpen ? (
              <X className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Menu className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
        </div>
      </div>
    </header>
  );
}
