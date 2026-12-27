/** The Muted agents row's reading: "None", "1 agent", "2 agents". */
export const mutedAgentsText = (muted: number): string => (muted === 0 ? 'None' : `${muted} agent${muted === 1 ? '' : 's'}`);
