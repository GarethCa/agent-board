/**
 * How the mark over a kept thing is drawn, at one size whatever the zoom: all its words above the thing when they fit
 * the width the thing has on screen, else one word across its top edge, so that it covers little but the thing itself.
 */
export function markFit(needs: number, width: number, zoom: number): { short: boolean; transform: string } {
  const short = needs > width * zoom;
  return { short, transform: `scale(${1 / zoom}) translateY(${short ? '-50%' : '-100%'})` };
}
