import React, { createContext, useContext, useState, useCallback } from 'react';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';

export type ToastType = 'success' | 'warning' | 'error' | 'info';

interface ToastItem {
  id: string;
  message: string;
  type: ToastType;
}

interface ToastContextValue {
  showToast: (message: string, type?: ToastType) => void;
}

const ToastContext = createContext<ToastContextValue>({
  showToast: () => {},
});

export const useToast = () => useContext(ToastContext);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback((message: string, type: ToastType = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts(prev => [...prev.slice(-3), { id, message, type }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 3200);
  }, []);

  const dismiss = (id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  };

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div aria-live="polite" className="fixed bottom-5 left-5 ml-auto right-5 z-[999] flex flex-col gap-2 max-w-sm pointer-events-none">
        {toasts.map(t => {
          const Icon =
            t.type === 'success'
              ? CheckCircle2
              : t.type === 'warning' || t.type === 'error'
              ? AlertTriangle
              : Info;
          const iconColor =
            t.type === 'success'
              ? 'text-success'
              : t.type === 'warning'
              ? 'text-warning'
              : t.type === 'error'
              ? 'text-danger'
              : 'text-info';

          return (
            <div
              key={t.id}
              className="pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl border bg-surface-elevated border-strong text-primary shadow-popover text-xs leading-relaxed"
            >
              <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconColor}`} />
              <span className="flex-1 font-medium">{t.message}</span>
              <button
                aria-label="关闭通知" onClick={() => dismiss(t.id)}
                className="text-muted hover:text-primary shrink-0 ml-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};
