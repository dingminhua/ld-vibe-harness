import { useEffect } from 'react';
import { BrowserRouter, MemoryRouter, Navigate, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { I18nProvider } from '@/i18n/context';
import Layout from '@/components/Layout';
import CognitionCenter from '@/pages/CognitionCenter';
import Federation from '@/pages/Federation';
import FederationObjects from '@/pages/FederationObjects';
import ProjectFiles from '@/pages/ProjectFiles';
import Changes from '@/pages/Changes';
import ObjectList from '@/pages/ObjectList';
import GoalDetail from '@/pages/GoalDetail';
import ObjectDetail from '@/pages/ObjectDetail';
import Changelog from '@/pages/Changelog';
import ChangelogDetail from '@/pages/ChangelogDetail';
import Help from '@/pages/Help';
import Diagnostics from '@/pages/Diagnostics';
import Settings from '@/pages/Settings';
import ReviewAskCard from '@/pages/ReviewAskCard';
import { ProjectScopeProvider, useProjectScope } from '@/utils/projectContext';

function AppRoutes() {
  return (
    <Routes>
      <Route path="/review-ask" element={<ReviewAskCard />} />
      <Route
        path="*"
        element={(
          <Layout>
            <Routes>
              <Route path="/" element={<CognitionCenter />} />
              <Route path="/federation" element={<Federation />} />
              <Route path="/federation/objects/:type" element={<FederationObjects />} />
              <Route path="/project-files" element={<ProjectFiles />} />
              <Route path="/changes" element={<Changes />} />
              <Route path="/objects/:type" element={<ObjectList />} />
              { }
              <Route path="/goal" element={<GoalDetail />} />
              <Route path="/objects/:type/:id" element={<ObjectDetail />} />
              <Route path="/changelog" element={<Changelog />} />
              <Route path="/changelog/:hash" element={<ChangelogDetail />} />
              <Route path="/help" element={<Help />} />
              { }
              <Route path="/diagnostics" element={<Diagnostics />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Layout>
        )}
      />
    </Routes>
  );
}

type McpNavigatePayload = { page?: string | null; projectId?: string | null };
type LdvhMcpWindow = Window & {
  __LDVH_MCP_APP__?: boolean;
  __LDVH_INITIAL_ROUTE__?: string;
  __LDVH_PENDING_NAV__?: McpNavigatePayload | null;
};

function McpNavigateBridge() {
  const navigate = useNavigate();
  const { selectProject } = useProjectScope();

  useEffect(() => {
    const w = window as LdvhMcpWindow;
    if (w.__LDVH_MCP_APP__ !== true) return;

    const applyNav = (detail?: McpNavigatePayload | null) => {
      if (!detail || typeof detail !== 'object') return;
      if (typeof detail.projectId === 'string' && detail.projectId.trim()) {
        selectProject(detail.projectId.trim());
      }
      if (typeof detail.page === 'string' && detail.page.trim()) {
        const cleanPage = detail.page.trim().replace(/^\/+/, '');
        if (cleanPage) {
          navigate(`/${cleanPage}`);
        }
      }
    };

    if (w.__LDVH_PENDING_NAV__) {
      const pending = w.__LDVH_PENDING_NAV__;
      w.__LDVH_PENDING_NAV__ = null;
      applyNav(pending);
    }

    const handler = (event: Event) => {
      const customEvent = event as CustomEvent<McpNavigatePayload>;
      applyNav(customEvent.detail);
    };
    window.addEventListener('ldvh:mcp-navigate', handler);
    return () => window.removeEventListener('ldvh:mcp-navigate', handler);
  }, [navigate, selectProject]);

  return null;
}

export default function App() {
  const w = typeof window !== 'undefined' ? (window as LdvhMcpWindow) : undefined;
  const isMcpApp = w?.__LDVH_MCP_APP__ === true;
  const inner = (
    <I18nProvider>
      <ProjectScopeProvider>
        <RouteMemoryReporter />
        <McpNavigateBridge />
        <AppRoutes />
      </ProjectScopeProvider>
    </I18nProvider>
  );

  if (isMcpApp) {
    return (
      <MemoryRouter initialEntries={[w?.__LDVH_INITIAL_ROUTE__ || '/']}>
        {inner}
      </MemoryRouter>
    );
  }

  return (
    <BrowserRouter basename={(import.meta.env?.BASE_URL ?? '/').replace(/\/+$/, '') || '/'}>
      {inner}
    </BrowserRouter>
  );
}

function RouteMemoryReporter() {
  const location = useLocation();
  const { selectedProjectId } = useProjectScope();
  useEffect(() => {
    try {
      const w = window as LdvhMcpWindow;
      if (w.__LDVH_MCP_APP__ === true) return;
      if (window.parent !== window) {
        const base = import.meta.env?.BASE_URL ?? '/';
        window.parent.postMessage({
          type: 'ldvh:navigate',
          pathname: `${base}${location.pathname}`.replace('//', '/'),
          projectId: selectedProjectId || null,
        }, '*');
      }
    } catch {
      void 0;
    }
  }, [location.pathname, selectedProjectId]);
  return null;
}
