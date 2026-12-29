/**
 * Unified stroke SVG icon set for the Phase B shell.
 * Every icon is 16x16 with `currentColor` strokes, no emoji / icon fonts.
 */
import React from "react";

export type IconName =
  | "effects"
  | "animate"
  | "templates"
  | "looks"
  | "batch"
  | "history"
  | "search"
  | "zoom"
  | "before"
  | "image"
  | "record"
  | "drag"
  | "export"
  | "keyframe"
  | "keyframeOn"
  | "keyframeActive"
  | "chevron"
  | "close"
  | "reset"
  | "more"
  | "add"
  | "trash"
  | "copy"
  | "eye"
  | "loop"
  | "play"
  | "pause"
  | "text"
  | "video"
  | "check"
  | "warning"
  | "folder"
  | "console";

const PATHS: Record<IconName, React.ReactNode> = {
  effects: (
    <>
      <path d="M12 2.5l1.6 4.1 4.1 1.6-4.1 1.6L12 13.9l-1.6-4.1L6.3 8.2l4.1-1.6z" />
      <path d="M4.5 12.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
    </>
  ),
  animate: (
    <>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M6.8 5.4l4 2.6-4 2.6z" />
    </>
  ),
  templates: (
    <>
      <rect x="2.4" y="2.6" width="11.2" height="10.8" rx="1.4" />
      <path d="M2.4 6.2h11.2M6.6 6.2v7.2" />
    </>
  ),
  looks: (
    <>
      <path d="M8 1.8a6.2 6.2 0 100 12.4c1.1 0 1.6-.9 1.1-1.7-.5-.9.2-1.8 1.2-1.8h1.5A2.2 2.2 0 0014 7.5C14 4.3 11.3 1.8 8 1.8z" />
      <circle cx="5.2" cy="8" r=".9" fill="currentColor" stroke="none" />
      <circle cx="7.4" cy="5.2" r=".9" fill="currentColor" stroke="none" />
      <circle cx="10.6" cy="5.6" r=".9" fill="currentColor" stroke="none" />
    </>
  ),
  batch: (
    <>
      <rect x="4.6" y="2.4" width="8.8" height="8.8" rx="1" />
      <path d="M2.6 5.2v7.4a1 1 0 001 1h7.4" opacity=".65" />
      <path d="M7 6.8h4M7 9h2.6" />
    </>
  ),
  history: (
    <>
      <path d="M2.6 8a5.4 5.4 0 115.4 5.4A5.4 5.4 0 012.6 8z" />
      <path d="M8 4.8V8l2.2 1.5" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.4" />
      <path d="M10.3 10.3l3 3" />
    </>
  ),
  zoom: (
    <>
      <circle cx="7" cy="7" r="4.4" />
      <path d="M10.3 10.3l3 3M5 7h4M7 5v4" />
    </>
  ),
  before: (
    <>
      <rect x="2.4" y="3.4" width="11.2" height="9.2" rx="1.2" />
      <path d="M8 3.4v9.2" />
      <path d="M4.4 6.2h2M4.4 8.6h2" opacity=".55" />
    </>
  ),
  image: (
    <>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.2" />
      <circle cx="5.6" cy="6.4" r="1" />
      <path d="M2.6 11l3.2-3 2.4 2 2-1.7 3 2.7" />
    </>
  ),
  record: (
    <>
      <circle cx="8" cy="8" r="5.4" />
      <circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none" />
    </>
  ),
  drag: (
    <>
      <path d="M8 1.8v4M8 10.2v4M1.8 8h4M10.2 8h4" />
      <path d="M6.4 3.4L8 1.8l1.6 1.6M6.4 12.6L8 14.2l1.6-1.6M3.4 6.4L1.8 8l1.6 1.6M12.6 6.4L14.2 8l-1.6 1.6" />
    </>
  ),
  export: (
    <>
      <path d="M8 10.6V2.4M5.2 5.2L8 2.4l2.8 2.8" />
      <path d="M2.8 10.2v2.4a1 1 0 001 1h8.4a1 1 0 001-1v-2.4" />
    </>
  ),
  keyframe: <path d="M8 2.2l3.6 5.8L8 13.8 4.4 8z" />,
  keyframeOn: (
    <>
      <path d="M8 2.2l3.6 5.8L8 13.8 4.4 8z" />
      <path d="M8 5.6v4.8" opacity=".55" />
    </>
  ),
  keyframeActive: (
    <>
      <path d="M8 2.2l3.6 5.8L8 13.8 4.4 8z" fill="currentColor" />
    </>
  ),
  chevron: <path d="M5.4 6.4L8 9l2.6-2.6" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  reset: (
    <>
      <path d="M3 8a5 5 0 108.4-3.6" />
      <path d="M11.6 2.2v3.2H8.4" />
    </>
  ),
  more: (
    <>
      <circle cx="4" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="8" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  add: <path d="M8 3v10M3 8h10" />,
  trash: (
    <>
      <path d="M3.6 4.6h8.8M6.2 4.6V3.2h3.6v1.4M4.8 4.6l.6 8h5.2l.6-8" />
    </>
  ),
  copy: (
    <>
      <rect x="5.4" y="5.4" width="8" height="8" rx="1" />
      <path d="M10.6 5.4V3.4a1 1 0 00-1-1H3.4a1 1 0 00-1 1v6.2a1 1 0 001 1h2" opacity=".7" />
    </>
  ),
  eye: (
    <>
      <path d="M1.8 8S4.2 4.2 8 4.2 14.2 8 14.2 8 11.8 11.8 8 11.8 1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="1.7" />
    </>
  ),
  loop: (
    <>
      <path d="M3 7.2A3 3 0 016 4.2h4.4M13 8.8a3 3 0 01-3 3H5.6" />
      <path d="M8.8 2.8l1.7 1.5-1.7 1.5M7.2 11.2l-1.7 1.5 1.7 1.5" />
    </>
  ),
  play: <path d="M5.4 3.2l7 4.8-7 4.8z" fill="currentColor" stroke="none" />,
  pause: (
    <>
      <rect x="4.4" y="3.4" width="2.4" height="9.2" rx=".6" fill="currentColor" stroke="none" />
      <rect x="9.2" y="3.4" width="2.4" height="9.2" rx=".6" fill="currentColor" stroke="none" />
    </>
  ),
  text: (
    <>
      <path d="M3 3.6h10M8 3.6v9M5.6 12.6h4.8" />
    </>
  ),
  video: (
    <>
      <rect x="2.2" y="4" width="8.4" height="8" rx="1.2" />
      <path d="M10.6 7l3-2v6l-3-2z" />
    </>
  ),
  check: <path d="M3.4 8.4l3 3 6.2-6.6" />,
  warning: (
    <>
      <path d="M8 2.2l6 10.6H2z" />
      <path d="M8 6.2v3M8 10.8v.2" />
    </>
  ),
  folder: (
    <>
      <path d="M2.4 4.4a1 1 0 011-1h3l1.4 1.6h5.8a1 1 0 011 1v6.6a1 1 0 01-1 1H3.4a1 1 0 01-1-1z" />
    </>
  ),
  console: (
    <>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.4" />
      <path d="M4.6 6.2l2.1 1.8-2.1 1.8M8 9.8h3.2" />
    </>
  ),
};

export interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
  active?: boolean;
  title?: string;
}

export const Icon: React.FC<IconProps> = ({
  name,
  size = 16,
  className,
  style,
  active,
  title,
}) => (
  <svg
    className={className}
    aria-label={title}
    aria-hidden={title ? undefined : true}
    viewBox="0 0 16 16"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ display: "block", flexShrink: 0, ...style }}
  >
    {PATHS[name]}
  </svg>
);

/** The 5 effect.app easing families (Lottie-style declarative names). */
export const EASING_MODES = [
  { id: "linear", label: "Linear" },
  { id: "sine", label: "Sine" },
  { id: "ease_in_out", label: "Ease In-Out" },
  { id: "bezier", label: "Cubic Bezier" },
  { id: "elastic", label: "Elastic Bounce" },
] as const;
