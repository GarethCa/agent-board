import { useEffect, useState } from 'react';
import { DEFAULT_INTERFACE_SIZE, INTERFACE_SIZES, type InterfaceSize } from '../../../shared/interface-size';
import { useExtendedShortcuts } from '../keys/extended-shortcuts';
import { binding, isActive, keysText } from '../keys/registry';
import { Fieldset, Hint, Segmented } from '../ui';

const SIZE_OPTIONS = INTERFACE_SIZES.map((size) => ({ id: `${size}` as const, label: `${size}%` }));

/** Settings › General › Appearance › Interface size: how large every window is drawn. Main draws them, at once (main/interface-size.ts). */
export function InterfaceSizeSetting({ onError }: { onError: (action: string) => (error: unknown) => void }) {
  const [size, setSize] = useState<InterfaceSize>();
  useEffect(() => {
    const api = window.agentBoard.interfaceSize;
    api.get().then(setSize, onError('read the interface size'));
    return api.onChanged(setSize);
  }, [onError]);
  const extended = useExtendedShortcuts();
  const [larger, smaller, reset] = keysText('move.interfaceSize');
  return (
    <Fieldset legend="Interface size">
      <Segmented
        aria-label="Interface size"
        options={SIZE_OPTIONS}
        value={`${size ?? DEFAULT_INTERFACE_SIZE}`}
        disabled={size === undefined}
        onChange={(picked) => void window.agentBoard.interfaceSize.set(Number(picked) as InterfaceSize).catch(onError('change the interface size'))}
      />
      <Hint>
        Draws every window larger. The board’s own zoom works on top. Pages in web tabs keep their own size.
        {isActive(binding('move.interfaceSize'), extended) && ` ${larger} and ${smaller} change it and ${reset} puts it back to 100%; in a terminal they size its text instead.`}
      </Hint>
    </Fieldset>
  );
}
