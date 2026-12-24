import { expect, it } from 'vitest';
import { contrast } from '../../../shared/colour';
import { mermaidConfig } from './config';

it.each(['light', 'dark'] as const)('draws an untrusted source strictly in the %s look, whatever its own settings say', (look) => {
  const config = mermaidConfig(look, 'x');
  expect(config).toMatchObject({ securityLevel: 'strict', htmlLabels: false, startOnLoad: false, maxTextSize: 50_000, maxEdges: 501 });
  for (const kept of ['secure', 'securityLevel', 'htmlLabels', 'maxTextSize', 'maxEdges', 'layout', 'fontFamily', 'altFontFamily', 'themeCSS', 'dompurifyConfig']) expect(config.secure).toContain(kept);
});

it.each(['light', 'dark'] as const)('gives the %s look fills that the names on them can be read on', (look) => {
  const { c4, themeVariables } = mermaidConfig(look, 'x');
  expect(c4).toMatchObject({ external_system_bg_color: '#6b6b6b', external_system_db_bg_color: '#6b6b6b', component_queue_bg_color: '#4a769f' });
  for (const fill of Object.values(c4!)) expect(contrast('#ffffff', fill as string)).toBeGreaterThanOrEqual(4.5);
  const { cScale4, cScale11, git0, gitBranchLabel0 } = themeVariables as Record<string, string>;
  if (look === 'light') for (const fill of [cScale4, cScale11]) expect(contrast('#333333', fill!)).toBeGreaterThanOrEqual(4.5);
  else {
    expect(gitBranchLabel0).toBe('#ddd');
    expect(contrast('#dddddd', git0!)).toBeGreaterThanOrEqual(4.5);
  }
});
