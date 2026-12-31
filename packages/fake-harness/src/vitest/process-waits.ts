// `vi.waitFor` and `vi.waitUntil` give up after 1 s and Vitest has no setting for it, unlike `expect.poll`. In the
// projects that run real processes, where this file is a setup file, they get the same limit as a poll. A call's own
// limit still wins, and a wait still ends as soon as its check passes.
import { vi } from 'vitest';
import { PROCESS_WAIT_MS } from './process-wait-ms.ts';

type WaitOptions = Parameters<typeof vi.waitFor>[1];

const withLimit = (options: WaitOptions): WaitOptions => (typeof options === 'number' ? options : { ...options, timeout: options?.timeout ?? PROCESS_WAIT_MS });

const { waitFor, waitUntil } = vi;
vi.waitFor = (callback, options) => waitFor(callback, withLimit(options));
vi.waitUntil = (callback, options) => waitUntil(callback, withLimit(options));
