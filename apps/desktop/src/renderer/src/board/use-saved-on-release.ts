import { useContext } from 'react';
import { useStoreApi } from '@xyflow/react';
import { savedOnRelease } from './zone-resize-min';
import { SaveZoneLayoutContext } from './zone-contexts';

/** The resize-end handler of the zone `id`, which saves the layout it is let go at (`savedOnRelease`). */
export function useSavedOnRelease(id: string) {
  return savedOnRelease(id, useContext(SaveZoneLayoutContext), useStoreApi());
}
