import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Code2,
  FolderKanban,
  LogOut,
  Menu,
  Moon,
  ShieldCheck,
  Sun,
  X,
} from 'lucide-react';
import { useApiClient } from '../api/api-context';
import { defaultHomePathForRole, useAuth } from '../auth/auth-context-core';
import { cn } from '../lib/cn';
import { useTheme } from './theme-context';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';

/**
 * Unified responsive SaaS sidebar for ADMIN & OBSERVER routes.
 * Renders a single semantic <nav> and single set of controls (horizontal topbar on < lg,
 * fixed 256px left sidebar on >= lg) so there are zero duplicate ARIA landmarks or links.
 */
export function AppSidebar() {
  const api = useApiClient();
  const { session, logout } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  if (!session) return null;

  const isObserver = session.user.role === 'OBSERVER';
  const homePath = defaultHomePathForRole(session.user.role);

  const navItems = isObserver
    ? [{ to: '/admin/observability', label: 'Giám sát hệ thống (Chỉ đọc)', icon: Activity }]
    : [
        { to: '/admin/classes', label: 'Quản lý Lớp học', icon: FolderKanban },
        { to: '/admin/observability', label: 'Giám sát & Chi phí LLM', icon: Activity },
      ];

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <aside className="sticky top-0 z-30 flex w-full shrink-0 flex-col border-b border-line-subtle bg-surface lg:h-screen lg:w-64 lg:border-b-0 lg:border-r">
      <a href="#main-content" className="skip-link">
        Chuyển tới nội dung chính
      </a>

      {/* Brand Header */}
      <div className="flex h-14 items-center justify-between gap-2 px-4 lg:border-b lg:border-line-subtle lg:px-5">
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
          <Badge variant={isObserver ? 'compile' : 'info'} className="mono px-2 py-0.5 text-[10px]">
            {session.user.role}
          </Badge>
        </div>

        <Button
          variant="outline"
          size="sm"
          className="px-2 lg:hidden"
          aria-expanded={mobileMenuOpen}
          aria-controls="admin-sidebar-nav"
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

      {/* Navigation + Footer Controls */}
      <div
        id="admin-sidebar-nav"
        className={cn(
          'flex-1 flex-col justify-between border-t border-line-subtle p-3 lg:flex lg:border-t-0',
          mobileMenuOpen ? 'flex' : 'hidden lg:flex',
        )}
      >
        <div className="space-y-4">
          {isObserver && (
            <div className="flex items-start gap-2 rounded-sm border border-status-compile-border/40 bg-status-compile-bg px-3 py-2 text-xs text-status-compile-text">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Chế độ Chỉ đọc (OBSERVER): mọi thao tác ghi đều bị khóa phía máy chủ.</span>
            </div>
          )}

          <nav aria-label="Điều hướng quản trị">
            <div className="mb-1.5 px-2.5 text-[11px] font-bold uppercase tracking-wider text-ink-muted">
              Không gian hệ thống
            </div>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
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
                        'flex items-center gap-2.5 rounded-sm px-3 py-2 text-sm font-semibold no-underline transition-colors hover:no-underline',
                        isActive
                          ? 'bg-brand-soft text-brand-700'
                          : 'text-ink-secondary hover:bg-subtle hover:text-ink-primary',
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>

        {/* User + Theme + Logout Footer */}
        <div className="mt-4 space-y-2.5 border-t border-line-subtle pt-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-ink-primary">
                {session.user.displayName}
              </div>
              <div className="mono text-[11px] text-ink-muted">
                {api.mode === 'mock' ? 'MOCK API' : 'LIVE HTTP'}
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleTheme}
              aria-label="Chuyển đổi giao diện sáng và tối"
              title={
                resolvedTheme === 'dark' ? 'Chuyển sang Chế độ Sáng' : 'Chuyển sang Chế độ Tối'
              }
              className="px-2"
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Moon className="h-4 w-4" aria-hidden="true" />
              )}
            </Button>
          </div>

          <Button variant="default" size="sm" onClick={handleLogout} className="w-full">
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Đăng xuất</span>
          </Button>
        </div>
      </div>
    </aside>
  );
}
