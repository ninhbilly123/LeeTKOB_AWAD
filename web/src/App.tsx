import {
  BrowserRouter,
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router-dom';
import type { LeeTkobApiClient } from './api/client.interface';
import { ApiClientProvider } from './api/client-context';
import { defaultHomePathForRole, useAuth } from './auth/auth-context-core';
import { AuthProvider } from './auth/auth-context';
import { AppFooter } from './components/AppFooter';
import { AppHeader } from './components/AppHeader';
import { AppSidebar } from './components/AppSidebar';
import { ForbiddenPanel } from './components/StatePanels';
import { ThemeProvider } from './components/ThemeProvider';
import { ToastProvider } from './components/ui/Toast';
import { AdminClassesPage } from './pages/admin/AdminClassesPage';
import { AdminObservabilityPage } from './pages/admin/AdminObservabilityPage';
import { LoginPage } from './pages/LoginPage';
import { StudentLabsPage } from './pages/student/StudentLabsPage';
import { StudentLabSolvePage } from './pages/student/StudentLabSolvePage';
import { TaClassLabsPage } from './pages/ta/TaClassLabsPage';
import { TaCreateLabPage } from './pages/ta/TaCreateLabPage';
import { TaReviewQueuePage } from './pages/ta/TaReviewQueuePage';
import type { AuthSession, UserRole } from './types/auth';

function HomeRoute() {
  const { session } = useAuth();
  if (!session) {
    return <LoginPage />;
  }
  return <Navigate to={defaultHomePathForRole(session.user.role)} replace />;
}

function RequireRoles({ allowed, children }: { allowed: UserRole[]; children: JSX.Element }) {
  const { session } = useAuth();
  if (!session) {
    return <LoginPage />;
  }
  if (!allowed.includes(session.user.role)) {
    return (
      <ForbiddenPanel
        status={403}
        message={`Vai trò hiện tại (${session.user.role}) không có quyền truy cập trang này.`}
      />
    );
  }
  return children;
}

function TaClassLabsRoute() {
  const { classId } = useParams<{ classId?: string }>();
  return <TaClassLabsPage classId={classId} />;
}

function TaCreateLabRoute() {
  const { classId = '' } = useParams<{ classId: string }>();
  return <TaCreateLabPage classId={classId} />;
}

function TaReviewQueueRoute() {
  const { labId = '' } = useParams<{ labId: string }>();
  return <TaReviewQueuePage labId={labId} />;
}

function StudentLabSolveRoute() {
  const { labId = '' } = useParams<{ labId: string }>();
  return <StudentLabSolvePage labId={labId} />;
}

function NotFoundRoute() {
  const { session } = useAuth();
  if (!session) {
    return <LoginPage />;
  }
  return (
    <ForbiddenPanel
      status={404}
      message="Đường dẫn bạn truy cập không tồn tại hoặc không thuộc quyền tài khoản hiện tại."
    />
  );
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<HomeRoute />} />
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/admin/classes"
        element={
          <RequireRoles allowed={['ADMIN']}>
            <AdminClassesPage />
          </RequireRoles>
        }
      />
      <Route
        path="/admin/observability"
        element={
          <RequireRoles allowed={['ADMIN', 'OBSERVER']}>
            <AdminObservabilityPage />
          </RequireRoles>
        }
      />
      <Route
        path="/ta/classes"
        element={
          <RequireRoles allowed={['TA', 'ADMIN']}>
            <TaClassLabsRoute />
          </RequireRoles>
        }
      />
      <Route
        path="/ta/classes/:classId"
        element={
          <RequireRoles allowed={['TA', 'ADMIN']}>
            <TaClassLabsRoute />
          </RequireRoles>
        }
      />
      <Route
        path="/ta/classes/:classId/labs/new"
        element={
          <RequireRoles allowed={['TA', 'ADMIN']}>
            <TaCreateLabRoute />
          </RequireRoles>
        }
      />
      <Route
        path="/ta/labs/:labId/review"
        element={
          <RequireRoles allowed={['TA', 'ADMIN']}>
            <TaReviewQueueRoute />
          </RequireRoles>
        }
      />
      <Route
        path="/student/labs"
        element={
          <RequireRoles allowed={['STUDENT']}>
            <StudentLabsPage />
          </RequireRoles>
        }
      />
      <Route
        path="/student/labs/:labId"
        element={
          <RequireRoles allowed={['STUDENT']}>
            <StudentLabSolveRoute />
          </RequireRoles>
        }
      />
      <Route path="*" element={<NotFoundRoute />} />
    </Routes>
  );
}

function AppLayout() {
  const { session } = useAuth();
  const { pathname } = useLocation();

  // Split-Screen Login owns the full viewport and renders its own compact <AppFooter />
  const isAuthScreen = !session || pathname === '/login';
  if (isAuthScreen) {
    return (
      <main id="main-content" className="min-h-screen">
        <AppRoutes />
      </main>
    );
  }

  // Dedicated SaaS Sidebar shell for ADMIN & OBSERVER routes
  const useAdminSidebar =
    (session.user.role === 'ADMIN' || session.user.role === 'OBSERVER') &&
    pathname.startsWith('/admin/');

  if (useAdminSidebar) {
    return (
      <div className="flex min-h-screen flex-col bg-canvas lg:flex-row">
        <AppSidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          <main id="main-content" className="app-main">
            <AppRoutes />
          </main>
          <AppFooter />
        </div>
      </div>
    );
  }

  // Slim modern Topbar shell for TA & STUDENT workspaces (maximizes horizontal space for code)
  return (
    <div className="app-shell">
      <AppHeader />
      <main id="main-content" className="app-main">
        <AppRoutes />
      </main>
      <AppFooter />
    </div>
  );
}

export interface AppProps {
  apiClient?: LeeTkobApiClient;
  initialPath?: string;
  initialSession?: AuthSession | null;
}

export function App({ apiClient, initialPath, initialSession }: AppProps) {
  return (
    <ThemeProvider>
      <ToastProvider>
        <ApiClientProvider client={apiClient}>
          <AuthProvider initialSession={initialSession}>
            {initialPath !== undefined ? (
              <MemoryRouter initialEntries={[initialPath]}>
                <AppLayout />
              </MemoryRouter>
            ) : (
              <BrowserRouter>
                <AppLayout />
              </BrowserRouter>
            )}
          </AuthProvider>
        </ApiClientProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
