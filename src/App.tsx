import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import { apiFetch, getAuthToken, setAuthToken } from './lib/api';
import { auth, signInWithGooglePopup } from './lib/firebase';
import { syncAndRecoverWithCloud, type CloudSyncResult } from './lib/cloudSync';
import { LoginScreen, type PortalChoice } from './components/LoginScreen';
import { AdminFrontend, type AdminRoute } from './portals/AdminFrontend';
import { ContractorFrontend, type ContractorRoute } from './portals/ContractorFrontend';
import { MasterFinanceFrontend } from './portals/MasterFinanceFrontend';
import { QuickLinkModals, type QuickModalType } from './components/QuickLinkModals';
import type { DashboardSummary, Project, UserAccount } from './types/she';

type UnifiedRoute = AdminRoute | ContractorRoute;

export interface CloudSyncProps {
  cloudStatus: 'unlinked' | 'syncing' | 'synced' | 'error';
  cloudEmail: string | null;
  cloudError: string | null;
  lastCloudResult: CloudSyncResult | null;
  onConnectCloud: () => Promise<void>;
  onSyncCloudNow: () => Promise<CloudSyncResult | null>;
}

function routeFromPathname(pathname: string): UnifiedRoute {
  if (pathname.startsWith('/allocate')) return 'admin';
  if (pathname.startsWith('/admin')) return 'admin';
  if (pathname.startsWith('/lagging')) return 'lagging';
  if (pathname.startsWith('/leading')) return 'leading';
  if (pathname.startsWith('/kpis')) return 'kpis';
  if (pathname.startsWith('/she-file')) return 'she-file';
  if (pathname.startsWith('/tasks')) return 'tasks';
  if (pathname.startsWith('/reports')) return 'reports';
  if (pathname.startsWith('/offline-sync')) return 'offline-sync';
  if (pathname.startsWith('/billing')) return 'billing';
  return 'dashboard';
}

export default function App() {
  const [user, setUser] = useState<UserAccount | null>(null);
  const [portalChoice, setPortalChoice] = useState<PortalChoice>('ADMIN');
  const [activeRoute, setActiveRoute] = useState<UnifiedRoute>(() =>
    routeFromPathname(window.location.pathname)
  );

  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [quickModal, setQuickModal] = useState<QuickModalType>(null);
  const [liveStatus, setLiveStatus] = useState<'connected' | 'reconnecting'>('connected');
  const [liveRevision, setLiveRevision] = useState<number>(0);
  const [lastSyncAt, setLastSyncAt] = useState<string>(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );
  const [routeHistory, setRouteHistory] = useState<UnifiedRoute[]>([]);

  // Firebase Auth & Firestore Cloud Sync state
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudStatus, setCloudStatus] = useState<'unlinked' | 'syncing' | 'synced' | 'error'>('unlinked');
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [lastCloudResult, setLastCloudResult] = useState<CloudSyncResult | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialSyncedUidRef = useRef<string | null>(null);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUser(fbUser);
      setAuthReady(true);
      if (!fbUser) {
        setCloudStatus('unlinked');
        initialSyncedUidRef.current = null;
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hasPaymentReturn = Boolean(params.get('payment_ref') || params.get('payment_cancelled'));
    const returnToken = sessionStorage.getItem('thor_billing_return_token');
    if (!hasPaymentReturn || !returnToken) return;

    sessionStorage.removeItem('thor_billing_return_token');
    setAuthToken(returnToken);
    void apiFetch<{ user: UserAccount }>('/api/auth/me')
      .then((res) => {
        setUser(res.user);
        setPortalChoice(res.user.role === 'CONTRACTOR' ? 'CONTRACTOR' : 'ADMIN');
        setActiveRoute('billing');
      })
      .catch(() => {
        setAuthToken(null);
      });
  }, []);

  const loadWorkspaceData = useCallback(
    async (projectScopeId: string) => {
      if (!user) return;
      try {
        const [projRes, dashRes] = await Promise.all([
          apiFetch<{ projects: Project[] }>('/api/projects'),
          apiFetch<DashboardSummary>(
            projectScopeId
              ? `/api/dashboard?projectId=${encodeURIComponent(projectScopeId)}`
              : '/api/dashboard'
          ),
        ]);
        setProjects(projRes.projects);
        setSummary(dashRes);
        setLastSyncAt(
          new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        );
        if (projectScopeId && !projRes.projects.some((p) => p.id === projectScopeId)) {
          setSelectedProjectId('');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/suspended|canceled due to non-payment|Session expired or revoked/i.test(msg)) {
          setAuthToken(null);
          setUser(null);
          setSummary(null);
          setProjects([]);
          setSelectedProjectId('');
        }
      }
    },
    [user]
  );

  const runCloudSync = useCallback(
    async (targetFbUser?: FirebaseUser | null): Promise<CloudSyncResult | null> => {
      const fb = targetFbUser ?? firebaseUser;
      if (!user || !fb || !fb.emailVerified) {
        return null;
      }
      setCloudStatus('syncing');
      setCloudError(null);
      try {
        const result = await syncAndRecoverWithCloud(fb, user);
        setLastCloudResult(result);
        setCloudStatus('synced');
        if (result.restoredCount > 0) {
          await loadWorkspaceData(selectedProjectId);
        }
        return result;
      } catch (err) {
        setCloudStatus('error');
        setCloudError(err instanceof Error ? err.message : 'Cloud sync failed');
        return null;
      }
    },
    [user, firebaseUser, loadWorkspaceData, selectedProjectId]
  );

  // Automatic cloud backup & crash recovery when both app session and Firebase Auth are ready
  useEffect(() => {
    if (!authReady || !user || !firebaseUser) return;
    const syncKey = `${user.id}:${firebaseUser.uid}`;
    if (initialSyncedUidRef.current === syncKey) return;
    initialSyncedUidRef.current = syncKey;
    void runCloudSync(firebaseUser);
  }, [authReady, user, firebaseUser, runCloudSync]);

  // Debounced cloud backup whenever workspace data changes (>= 1.5s debounce)
  const handleDataChangedWithCloud = useCallback(() => {
    void loadWorkspaceData(selectedProjectId);
    if (!firebaseUser) return;
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
    }
    syncTimerRef.current = setTimeout(() => {
      void runCloudSync(firebaseUser);
    }, 1500);
  }, [loadWorkspaceData, selectedProjectId, firebaseUser, runCloudSync]);

  async function handleConnectCloud() {
    setCloudError(null);
    try {
      const { firebaseUser: fb } = await signInWithGooglePopup();
      setFirebaseUser(fb);
      await runCloudSync(fb);
    } catch (err) {
      setCloudStatus('error');
      setCloudError(err instanceof Error ? err.message : 'Google cloud connection failed');
    }
  }

  useEffect(() => {
    if (user) {
      void loadWorkspaceData(selectedProjectId);
    }
  }, [user, selectedProjectId, loadWorkspaceData]);

  // Real-time Server-Sent Events subscription via short-lived single-use ticket + fallback periodic sync
  useEffect(() => {
    if (!user) return;
    const token = getAuthToken();
    if (!token) return;

    let active = true;
    let es: EventSource | null = null;

    void apiFetch<{ ticket: string }>('/api/events/ticket', { method: 'POST' })
      .then(({ ticket }) => {
        if (!active || !ticket) return;
        es = new EventSource(`/api/events/stream?ticket=${encodeURIComponent(ticket)}`);
        es.addEventListener('connected', () => {
          setLiveStatus('connected');
        });
        es.addEventListener('kpi-update', () => {
          setLiveStatus('connected');
          setLiveRevision((n) => n + 1);
          void loadWorkspaceData(selectedProjectId);
        });
        es.onerror = () => {
          setLiveStatus('reconnecting');
        };
      })
      .catch(() => {
        if (active) setLiveStatus('reconnecting');
      });

    const interval = setInterval(() => {
      setLiveRevision((n) => n + 1);
      void loadWorkspaceData(selectedProjectId);
    }, 15000);

    return () => {
      active = false;
      es?.close();
      clearInterval(interval);
    };
  }, [user, selectedProjectId, loadWorkspaceData]);

  useEffect(() => {
    const onPopState = () => {
      setActiveRoute(routeFromPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  function navigateTo(route: UnifiedRoute) {
    if (route !== activeRoute) {
      setRouteHistory((prev) => [...prev.slice(-19), activeRoute]);
    }
    setActiveRoute(route);
    const nextPath = route === 'dashboard' ? '/' : `/${route}`;
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
  }

  function handleGoBack() {
    const previous = routeHistory[routeHistory.length - 1];
    const target: UnifiedRoute = previous && previous !== activeRoute ? previous : 'dashboard';
    setRouteHistory((prev) => (prev.length > 0 ? prev.slice(0, -1) : []));
    setActiveRoute(target);
    const nextPath = target === 'dashboard' ? '/' : `/${target}`;
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
  }

  function handleLogout() {
    const currentToken = getAuthToken();
    if (currentToken) {
      void apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    }
    setAuthToken(null);
    setUser(null);
    setSummary(null);
    setProjects([]);
    setSelectedProjectId('');
    setRouteHistory([]);
    initialSyncedUidRef.current = null;
    navigateTo('dashboard');
  }

  if (!user) {
    return (
      <LoginScreen
        onLoginSuccess={(loggedInUser, portal) => {
          setUser(loggedInUser);
          setPortalChoice(loggedInUser.role === 'CONTRACTOR' ? 'CONTRACTOR' : portal);
          setRouteHistory([]);
          setActiveRoute(routeFromPathname(window.location.pathname));
        }}
      />
    );
  }

  const cloudSync: CloudSyncProps = {
    cloudStatus,
    cloudEmail: firebaseUser?.email || null,
    cloudError,
    lastCloudResult,
    onConnectCloud: handleConnectCloud,
    onSyncCloudNow: () => runCloudSync(firebaseUser),
  };

  if (user.role === 'MASTER') {
    return (
      <MasterFinanceFrontend
        user={user}
        onLogout={handleLogout}
        onUserUpdated={setUser}
        lastSyncAt={lastSyncAt}
        liveRevision={liveRevision}
        cloudSync={cloudSync}
      />
    );
  }

  const isContractorFrontEnd = user.role === 'CONTRACTOR' || portalChoice === 'CONTRACTOR';
  const isIndependentPaidContractor =
    user.role === 'CONTRACTOR' && user.contractorAccessMode === 'INDEPENDENT_PAID';
  const contractorSafeRoute: ContractorRoute =
    activeRoute === 'dashboard' ||
    activeRoute === 'kpis' ||
    activeRoute === 'lagging' ||
    activeRoute === 'leading' ||
    activeRoute === 'she-file' ||
    activeRoute === 'tasks' ||
    (activeRoute === 'billing' && isIndependentPaidContractor) ||
    activeRoute === 'offline-sync' ||
    activeRoute === 'profile' ||
    activeRoute === 'help' ||
    activeRoute === 'admin'
      ? activeRoute
      : 'dashboard';

  return (
    <>
      {isContractorFrontEnd ? (
        <ContractorFrontend
          user={user}
          activeRoute={contractorSafeRoute}
          onNavigate={(r) => navigateTo(r)}
          onBack={handleGoBack}
          summary={summary}
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelectProject={setSelectedProjectId}
          onDataChanged={handleDataChangedWithCloud}
          onOpenQuickModal={(modal) => setQuickModal(modal)}
          onLogout={handleLogout}
          onUserUpdated={setUser}
          liveStatus={liveStatus}
          liveRevision={liveRevision}
          lastSyncAt={lastSyncAt}
          cloudSync={cloudSync}
        />
      ) : (
        <AdminFrontend
          user={user}
          activeRoute={activeRoute as AdminRoute}
          onNavigate={(r) => navigateTo(r)}
          onBack={handleGoBack}
          summary={summary}
          projects={projects}
          selectedProjectId={selectedProjectId}
          onSelectProject={setSelectedProjectId}
          onDataChanged={handleDataChangedWithCloud}
          onOpenQuickModal={(modal) => setQuickModal(modal)}
          onLogout={handleLogout}
          onUserUpdated={setUser}
          liveStatus={liveStatus}
          liveRevision={liveRevision}
          lastSyncAt={lastSyncAt}
          cloudSync={cloudSync}
        />
      )}

      <QuickLinkModals
        modalType={quickModal}
        user={user}
        projects={projects}
        defaultProjectId={selectedProjectId}
        onClose={() => setQuickModal(null)}
        onSaved={handleDataChangedWithCloud}
      />
    </>
  );
}
