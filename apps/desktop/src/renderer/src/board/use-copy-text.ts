import { useToastOnPress } from '../ui';
import { errorMessage } from '../../../shared/errors';

/** Puts a text on the clipboard, and says in a toast what it was, or why it could not. */
export function useCopyText(): (text: string, what: string) => void {
  const toasts = useToastOnPress();
  return (text, what) =>
    void navigator.clipboard.writeText(text).then(
      () => toasts?.show({ tone: 'info', message: `${what} copied` }),
      (error: unknown) => toasts?.show({ tone: 'error', message: `Could not copy it: ${errorMessage(error)}` }),
    );
}
