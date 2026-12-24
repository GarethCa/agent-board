import type { SVGProps } from 'react';

/** The known sign for Markdown, an M and a down mark in a box, drawn as the icons beside it are. */
export const MarkdownIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden {...props}>
    <rect x="1.5" y="5" width="21" height="14" rx="2" />
    <path d="M5.5 15V9.5l2.75 3 2.75-3V15M16.5 9v6M14 12.75l2.5 2.5 2.5-2.5" />
  </svg>
);
