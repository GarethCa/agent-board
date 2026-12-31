import { useEffect } from 'react';
import { errorMessage } from '../../../shared/errors';
import { useToast } from '../ui';
import { interfaceSizeKeys } from './interface-size-keys';

/** Answers the interface size keys (⌘+ ⌘- ⌘0) anywhere in its window but a terminal. Draws nothing. */
export function InterfaceSizeKeys() {
  const toasts = useToast();
  useEffect(() => {
    const id = 'change the interface size';
    const onKeyDown = interfaceSizeKeys(window.agentBoard.interfaceSize, (error) => toasts.show({ id, tone: 'error', message: `Could not ${id}: ${errorMessage(error)}` }));
    // Before a field or a dialog that keeps its keys to itself.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [toasts]);
  return null;
}
