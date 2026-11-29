import { lazy, Suspense, useEffect, useState } from 'react';
import {
  HashRouter,
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import RebootPrompt from './ui/components/RebootPrompt';
import Modal from './ui/components/Modal';
import CapabilityGate from './ui/CapabilityGate';
import DataFolderGate from './ui/DataFolderGate';
import ErrorBoundary from './ui/ErrorBoundary';
import { Toasts } from './ui/Toast';
import FirmwareCompatBanner from './ui/components/FirmwareCompatBanner';
import { useStore } from './store/useStore';
import { NotificationType } from './domain';
import { logger } from './diagnostics/log';

/** Messages that browsers fire as global errors but are benign noise. */
const IGNORED_ERROR_PATTERNS = [/ResizeObserver loop/i];

/** Route uncaught async / event-handler errors (which error boundaries miss)
 *  to a throttled toast + the console, so a frozen promise rejection or a
 *  handler throw is visible instead of silent. */
function useGlobalErrorHandlers(): void {
  useEffect(() => {
    let lastMsg = '';
    let lastAt = 0;
    const report = (label: string, msg: string) => {
      if (IGNORED_ERROR_PATTERNS.some((re) => re.test(msg))) return;
      const now = Date.now();
      if (msg === lastMsg && now - lastAt < 3000) return; // throttle duplicates
      lastMsg = msg;
      lastAt = now;
       
      logger('app').error(label, msg, { route: window.location.hash });
      console.error(`[${label}]`, msg);
      useStore.getState().notify(NotificationType.ERROR, `Unexpected error: ${msg}`);
    };
    const onError = (e: ErrorEvent) => report('error', e.message || String(e.error));
    const onRejection = (e: PromiseRejectionEvent) =>
      report('unhandledrejection', e.reason instanceof Error ? e.reason.message : String(e.reason));
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
}

// Note: the UI does not guard tab-close/reload for the MACHINE's sake. It runs
// tests autonomously from its SD card and is protected by its own hardware
// e-stop + sensors, so losing the UI is a non-event for a test. The one guard is
// for the operator's own unsaved editing (`unsavedWork`), and only while there
// is some.

// Connect is the landing route — keep it eager. The rest (incl. the uPlot-heavy
// Control/Viewer screens) are code-split so the initial bundle stays lean.
import Connect from './ui/screens/Connect';
const Control = lazy(() => import('./ui/screens/Control'));
const Profiles = lazy(() => import('./ui/screens/Profiles'));
const Create = lazy(() => import('./ui/screens/Create'));
const Runs = lazy(() => import('./ui/screens/Runs'));
const TestRunViewer = lazy(() => import('./ui/screens/TestRunViewer'));
const About = lazy(() => import('./ui/screens/About'));
const Firmware = lazy(() => import('./ui/screens/Firmware'));
const Settings = lazy(() => import('./ui/screens/Settings'));

function StatusBar() {
  const connection = useStore((s) => s.connection);
  const responding = useStore((s) => s.responding);
  const portLabel = useStore((s) => s.portLabel);
  const fw = useStore((s) => s.firmwareVersion);
  const canReconnect = useStore((s) => s.canReconnect);
  const reconnect = useStore((s) => s.reconnect);
  const emergencyStop = useStore((s) => s.emergencyStop);
  const updateReady = useStore((s) => s.updateReady);
  const applyUpdate = useStore((s) => s.applyUpdate);
  const label =
    connection === 'connected'
      ? `Connected · ${portLabel ?? 'device'}${fw ? ` · fw ${fw}` : ''}`
      : connection === 'connecting'
        ? 'Connecting…'
        : 'Disconnected';
  return (
    <div className="statusbar">
      <span className={`dot ${connection}`} />
      <span className="muted">{label}</span>
      {connection === 'connected' && (
        <span className={`badge ${responding ? 'downloaded' : 'error'}`} data-testid="responding">
          {responding ? 'Responding' : 'Not responding'}
        </span>
      )}
      {connection === 'disconnected' && canReconnect && (
        <button onClick={() => void reconnect()} data-testid="reconnect">
          Reconnect
        </button>
      )}
      {updateReady && (
        <button
          onClick={applyUpdate}
          title={
            connection === 'disconnected'
              ? 'Apply the downloaded update (reloads the app).'
              : 'Disconnect first — applying an update reloads the app.'
          }
          data-testid="apply-update"
        >
          Update ready
        </button>
      )}
      {connection === 'connected' && (
        <button
          className="estop"
          onClick={() => void emergencyStop()}
          title="Disable all machine motion immediately. Software control stop — not a safety-rated hardware E-stop."
          aria-label="Emergency stop: disable all motion"
          data-testid="estop"
          data-above-dialogs
        >
          ⏹ STOP
        </button>
      )}
    </div>
  );
}

/** Screen-crash reporter shared by both boundaries. */
function logBoundaryCrash(scope: string) {
  return (error: Error, info: { componentStack?: string | null }): void => {
    logger('ui').error('render-crash', error.message, {
      scope,
      route: window.location.hash,
      name: error.name,
      // Whole traces: the JS stack names the failing line, the component stack
      // the screen it was rendering. Both are what a report gets triaged from.
      stack: error.stack ?? '',
      componentStack: info.componentStack ?? '',
    });
  };
}

const onShellCrash = logBoundaryCrash('screen');
const onRootCrash = logBoundaryCrash('root');

/**
 * Ask before leaving a screen with unsaved work: the browser's own prompt for a
 * tab close or reload, and a dialog for the sidebar links. HashRouter has no
 * navigation blocker, so the links are guarded where they are clicked.
 */
function useUnsavedGuard() {
  const unsavedWork = useStore((s) => s.unsavedWork);
  const setUnsavedWork = useStore((s) => s.setUnsavedWork);
  const navigate = useNavigate();
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (!unsavedWork) return undefined;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsavedWork]);

  const guard = (to: string) => (e: React.MouseEvent) => {
    if (!unsavedWork) return;
    e.preventDefault();
    setPending(to);
  };

  const dialog = (
    <Modal open={pending !== null} title="Unsaved changes" onClose={() => setPending(null)} width={440}>
      <p>
        Your {unsavedWork} has changes that are not saved. Leave this page and lose them?
      </p>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="primary" onClick={() => setPending(null)} data-testid="unsaved-stay">
          Stay
        </button>
        <button
          className="danger"
          data-testid="unsaved-leave"
          onClick={() => {
            const to = pending;
            setPending(null);
            setUnsavedWork(null);
            if (to) navigate(to);
          }}
        >
          Leave without saving
        </button>
      </div>
    </Modal>
  );
  return { guard, dialog };
}

const NAV: Array<[string, string]> = [
  ['/connect', 'Connect'],
  ['/control', 'Control'],
  ['/profiles', 'Sample profiles'],
  ['/create', 'Motion profiles'],
  ['/runs', 'Test runs'],
  ['/firmware', 'Firmware'],
  ['/about', 'About'],
  ['/settings', 'Settings'],
];

function Shell() {
  const location = useLocation();
  const { guard, dialog } = useUnsavedGuard();
  // Navigation breadcrumbs: "what was the user doing" is usually answered by
  // the route trail more directly than by anything else in the log.
  useEffect(() => {
    logger('ui').info('route', location.pathname);
  }, [location.pathname]);
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">MaD Control</div>
        <nav className="nav">
          {NAV.map(([to, label]) => (
            <NavLink key={to} to={to} onClick={location.pathname === to ? undefined : guard(to)}>
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-footer">Web Serial · WASM</div>
      </aside>
      <main className="main">
        <StatusBar />
        <FirmwareCompatBanner />
        {/* Screen-level boundary: a crashed screen shows a recoverable panel but
            leaves the sidebar, status bar, and global STOP intact. Keyed by route
            so navigating away clears a stuck error. */}
        <ErrorBoundary
          key={location.pathname}
          title="This screen hit an error"
          onError={onShellCrash}
        >
          <Suspense fallback={<div className="panel muted">Loading…</div>}>
            <Outlet />
          </Suspense>
        </ErrorBoundary>
      </main>
      <Toasts />
      <RebootPrompt />
      {dialog}
    </div>
  );
}

/** Every screen, inside the shell (sidebar, status bar, STOP). */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Navigate to="/connect" replace />} />
        <Route path="/connect" element={<Connect />} />
        <Route path="/control" element={<Control />} />
        {/* Old addresses of moved screens redirect, for deep links and
            bookmarks: Live is now Control, and the machine configuration
            lives within Settings. */}
        <Route path="/live" element={<Navigate to="/control" replace />} />
        <Route path="/config" element={<Navigate to="/settings" replace />} />
        <Route path="/profiles" element={<Profiles />} />
        <Route path="/create" element={<Create />} />
        <Route path="/runs" element={<Runs />} />
        <Route path="/view/:testName" element={<TestRunViewer />} />
        <Route path="/firmware" element={<Firmware />} />
        <Route path="/about" element={<About />} />
        <Route path="/settings" element={<Settings />} />
        {/* A stale or mistyped link lands on Connect, inside the shell, so
            the sidebar and STOP stay on screen. */}
        <Route path="*" element={<Navigate to="/connect" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  const init = useStore((s) => s.init);
  useGlobalErrorHandlers();
  useEffect(() => {
    init();
  }, [init]);

  return (
    <ErrorBoundary full title="MaD Control crashed" onError={onRootCrash}>
      <CapabilityGate>
        <DataFolderGate>
        <HashRouter>
          <AppRoutes />
        </HashRouter>
        </DataFolderGate>
      </CapabilityGate>
    </ErrorBoundary>
  );
}
