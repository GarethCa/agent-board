import { useEffect, useState } from 'react';

/** The daemon's answer, kept: it never changes. */
let known: string | undefined;

/** The home folder, for writing paths with `~`; undefined until the daemon says. */
export function useHomeDir(): string | undefined {
  const [home, setHome] = useState(known);
  useEffect(() => {
    if (known !== undefined) return setHome(known);
    window.agentBoard.daemonHealth().then((health) => setHome((known = health.homeDir)), () => {});
  }, []);
  return home;
}
