import type { ReactNode } from 'react';
import { Activity as ActivityIcon, FileCheck, LayoutDashboard, Presentation } from 'lucide-react';
import { ACTIVITY_TAB, BOARD_TAB, whiteboardOfTab, type PopUpView } from '../agent-popup';

/** A view's icon, on its tab, its row in the sidebar and its icon on the rail. */
export function viewIcon(key: PopUpView['key']): ReactNode {
  if (whiteboardOfTab(key) !== undefined) return <Presentation />;
  return key === BOARD_TAB ? <LayoutDashboard /> : key === ACTIVITY_TAB ? <ActivityIcon /> : <FileCheck />;
}
