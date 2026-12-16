import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const MobileDashboard = lazy(() => import('./components/MobileDashboard'));
const isPrivateOrLocalHost = (host: string): boolean => {
  const h = (host || '').toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '[::1]' ||
    h.endsWith('.local') ||
    /^192\.168\.\d+\.\d+$/.test(h) ||
    /^10\.\d+\.\d+\.\d+$/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(h)
  );
};

const isMobileRoute = () => {
  const path = window.location.pathname;
  const host = window.location.hostname;
  const params = new URLSearchParams(window.location.search);
  return path === '/m' || path.startsWith('/m/') || params.get('mode') === 'mobile' || (Boolean(host) && !isPrivateOrLocalHost(host));
};

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Workbench UI Render Error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas text-primary flex items-center justify-center p-6 font-sans">
          <div className="max-w-lg w-full panel p-6 space-y-4">
            <h2 className="text-base font-bold text-danger">工作台渲染遇到数据格式异常</h2>
            <p className="text-xs text-secondary leading-relaxed font-mono bg-surface-subtle p-3 rounded-xl border border-subtle break-all">
              {this.state.error?.message || '未知前端异常'}
            </p>
            <button
              onClick={() => window.location.reload()}
              className="px-4 py-2 btn-primary"
            >
              重新加载工作台
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      {isMobileRoute() ? (
        <Suspense fallback={<div className="min-h-dvh bg-canvas flex items-center justify-center"><div className="w-6 h-6 border-2 border-accent border-t-transparent rounded-full animate-spin" /></div>}>
          <MobileDashboard />
        </Suspense>
      ) : (
        <App />
      )}
    </RootErrorBoundary>
  </React.StrictMode>
);
