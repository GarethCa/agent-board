import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Info, X } from 'lucide-react';
import { Button, CloseButton } from './Button';
import { Kbd } from './Label';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastOptions {
  message: ReactNode;
  tone?: ToastTone;
  /** A toast with the id of one already showing replaces it, so a repeated failure shows once. */
  id?: string;
  /**
   * One action, such as Retry or Open, with an icon before its words if it has one, and the key that does it too, shown
   * beside it. Taking it dismisses the toast.
   */
  /** `keepsOpen`: pressing it doesn't dismiss the toast, for one that puts away only what its action dealt with. */
  action?: { label: string; onClick(): void; shortcut?: string; icon?: ReactNode; keepsOpen?: boolean };
  /** A second, quieter action before it, such as Go there beside Undo. Taking it dismisses the toast. */
  secondary?: { label: string; onClick(): void };
  /** False for a toast with no ×: one that goes by itself, and its action, are enough. */
  dismissible?: boolean;
  /** Stays until dismissed, as an error does, for a toast that says what mode the app is in. */
  persistent?: boolean;
  /** How long it stays up, ms, for one with an action that needs longer than a confirmation's few seconds to reach. */
  lingerMs?: number;
  /** Called when the person dismisses it (its × or its action), not when the code does. */
  onDismissed?(): void;
}

type Toast = ToastOptions & Required<Pick<ToastOptions, 'tone' | 'id'>>;

interface Toasts {
  /** Shows a toast and returns its id. Errors stay until dismissed; the rest go after a few seconds. */
  show(options: ToastOptions): string;
  dismiss(id: string): void;
}

/** How long a confirmation stays up. An error stays until it is dismissed: it may need reading or retrying. */
const LINGER_MS = 6000;

const ToastContext = createContext<Toasts | undefined>(undefined);

/** The app-wide toasts: errors and confirmations, stacked at the bottom of the window. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(0);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: string) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const show = useCallback(
    (options: ToastOptions) => {
      const id = options.id ?? `toast-${next.current++}`;
      const toast: Toast = { tone: 'info', ...options, id };
      setToasts((current) =>
        current.some((each) => each.id === id) ? current.map((each) => (each.id === id ? toast : each)) : [...current, toast],
      );
      clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      if (toast.tone !== 'error' && !toast.persistent) timers.current.set(id, setTimeout(() => dismiss(id), toast.lingerMs ?? LINGER_MS));
      return id;
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => clearTimeout(timer));
  }, []);

  const value = useMemo(() => ({ show, dismiss }), [show, dismiss]);
  return (
    <ToastContext value={value}>
      {children}
      {/*
        Always there and live, so a toast is read out as it lands, and a modal dialog (which hides the rest of the page
        from screen readers) leaves it showing: Radix keeps live regions.
      */}
      <ol className="ui-toasts" aria-label="Notifications" aria-live="polite">
        {toasts.map((toast) => (
          <li key={toast.id}>
            <ToastView
              {...toast}
              onDismiss={() => {
                dismiss(toast.id);
                toast.onDismissed?.();
              }}
            />
          </li>
        ))}
      </ol>
    </ToastContext>
  );
}

/** The app's toasts. */
export function useToast(): Toasts {
  const toasts = useToastOnPress();
  if (toasts === undefined) throw new Error('useToast needs a ToastProvider');
  return toasts;
}

/** The app's toasts, for what is drawn in many places and shows one only once pressed: none where no window holds them. */
export const useToastOnPress = (): Toasts | undefined => use(ToastContext);

const TONE_ICONS: Record<ToastTone, ReactNode> = {
  info: <Info aria-hidden />,
  success: <Check aria-hidden />,
  error: <X aria-hidden />,
};

/** One toast. An error's message is an alert, read out at once; the rest are read out politely by the region. */
export function ToastView({
  message,
  tone = 'info',
  action,
  secondary,
  dismissible = true,
  onDismiss,
  preview,
}: Omit<ToastOptions, 'id'> & {
  onDismiss(): void;
  /** Holds its buttons in a pointer or focus state, for the component gallery. */
  preview?: 'hover' | 'active' | 'focus';
}) {
  return (
    <div className="ui-toast" data-tone={tone}>
      {TONE_ICONS[tone]}
      <span className="ui-toast-message" role={tone === 'error' ? 'alert' : undefined}>
        {message}
      </span>
      <span className="ui-toast-actions">
        {secondary !== undefined && (
          <Button
            size="sm"
            variant="ghost"
            data-preview={preview}
            onClick={() => {
              onDismiss();
              secondary.onClick();
            }}
          >
            {secondary.label}
          </Button>
        )}
        {action !== undefined && (
          <Button
            size="sm"
            icon={action.icon}
            data-preview={preview}
            onClick={() => {
              if (action.keepsOpen !== true) onDismiss();
              action.onClick();
            }}
          >
            {action.label}
          </Button>
        )}
        {action?.shortcut !== undefined && <Kbd>{action.shortcut}</Kbd>}
        {dismissible && <CloseButton aria-label="Dismiss" data-preview={preview} onClick={onDismiss} />}
      </span>
    </div>
  );
}
