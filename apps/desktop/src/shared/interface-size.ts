// The Interface size setting (Settings › General › Appearance › Interface size): how large every window a person sees is
// drawn, in percent. The board's own zoom works on top of it. Kept by the main process in a file of its own, as the
// dock's is, so it is known before a window paints.

export const INTERFACE_SIZES = [100, 125, 150, 175, 200] as const;
export type InterfaceSize = (typeof INTERFACE_SIZES)[number];

export const DEFAULT_INTERFACE_SIZE: InterfaceSize = 100;

export function isInterfaceSize(value: unknown): value is InterfaceSize {
  return INTERFACE_SIZES.includes(value as InterfaceSize);
}

/** The setting as saved, read back untyped: 100% unless it is one of the sizes. */
export function interfaceSizeFrom(saved: unknown): InterfaceSize {
  return isInterfaceSize(saved) ? saved : DEFAULT_INTERFACE_SIZE;
}
