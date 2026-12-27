import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import { windowChrome } from '../preload/api';
import { trafficLightsAt, type ChromeFor } from '../shared/traffic-lights';

/**
 * The window options for its chrome (docs/adr/0001-app-shell.md): on macOS no title bar, the traffic lights over the
 * page where `trafficLightsAt` puts them (shared/traffic-lights.ts), the page keeping their safe zone clear and drawing
 * its own drag regions; elsewhere the native frame and its window controls.
 */
export function chromeOptions(platform: NodeJS.Platform, kind: ChromeFor, zoom = 1): BrowserWindowConstructorOptions {
  if (windowChrome(platform) === 'framed') return {};
  return { titleBarStyle: 'hiddenInset', trafficLightPosition: trafficLightsAt(kind, zoom) };
}

/** Moves an open window's traffic lights to where they sit with its page drawn at `zoom`. */
export function placeTrafficLights(window: BrowserWindow, platform: NodeJS.Platform, kind: ChromeFor, zoom: number): void {
  if (windowChrome(platform) !== 'framed') window.setWindowButtonPosition(trafficLightsAt(kind, zoom));
}
