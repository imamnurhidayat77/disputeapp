import React from "react";
// Minimal stroke icons (24px grid, 1.75 stroke) so glyphs/emoji are never used as icons.
const I = (d: React.ReactNode) => ({ size = 16, filled = false, ...p }: { size?: number; filled?: boolean } & React.SVGProps<SVGSVGElement>) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>{d}</svg>
);
export const Star = I(<path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" />);
export const X = I(<path d="M6 6l12 12M18 6L6 18" />);
export const Plus = I(<path d="M12 5v14M5 12h14" />);
export const External = I(<><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>);
export const Alert = I(<><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.5v.01" /></>);
export const Download = I(<><path d="M12 4v11M7 10l5 5 5-5" /><path d="M5 20h14" /></>);
