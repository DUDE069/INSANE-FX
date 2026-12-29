import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

/**
 * Lightweight row window for the effect / animation / template card grids
 * (Spec 010 Phase A). Only rows inside the viewport (+overscan) are mounted,
 * so a 194-effect catalogue never mounts 194 canvases or cards at once.
 */
export interface VirtualRow {
  key: string;
  height: number;
  node: React.ReactNode;
}

export interface VirtualWindowProps {
  /** Build the row list for the measured content width. */
  renderRows: (width: number) => VirtualRow[];
  /** Extra vertical pixels rendered above/below the viewport. */
  overscan?: number;
  style?: React.CSSProperties;
  innerStyle?: React.CSSProperties;
  onMouseLeave?: () => void;
}

export const VirtualWindow: React.FC<VirtualWindowProps> = ({
  renderRows,
  overscan = 480,
  style,
  innerStyle,
  onMouseLeave,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const rows = useMemo(() => (size.w > 0 ? renderRows(size.w) : []), [size.w, renderRows]);

  const layout = useMemo(() => {
    const offsets: number[] = new Array(rows.length);
    let acc = 0;
    for (let i = 0; i < rows.length; i++) {
      offsets[i] = acc;
      acc += rows[i].height;
    }
    const top = Math.max(0, scrollTop - overscan);
    const bottom = scrollTop + Math.max(size.h, 1) + overscan;
    let start = 0;
    while (start < rows.length && offsets[start] + rows[start].height < top) start++;
    let end = start;
    while (end < rows.length && offsets[end] < bottom) end++;
    return { start, end, total: acc, offsets };
  }, [rows, scrollTop, size.h, overscan]);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  const visible = rows.slice(layout.start, layout.end);

  return (
    <div
      ref={ref}
      data-virtual-window="true"
      data-virtual-total={rows.length}
      data-virtual-mounted={visible.length}
      onScroll={onScroll}
      onMouseLeave={onMouseLeave}
      style={{ overflowY: "auto", position: "relative", ...style }}
    >
      <div style={{ height: layout.total, position: "relative", width: "100%", ...innerStyle }}>
        {visible.map((row, i) => {
          const index = layout.start + i;
          return (
            <div
              key={row.key}
              data-virtual-index={index}
              style={{
                position: "absolute",
                top: layout.offsets[index],
                left: 0,
                right: 0,
                height: row.height,
                boxSizing: "border-box",
              }}
            >
              {row.node}
            </div>
          );
        })}
      </div>
    </div>
  );
};
