import { useCallback, useEffect, useRef, useState } from "react";

interface TooltipProps {
  /** Label + optional short description shown inside the floating card. */
  content: string;
  /** Preferred placement side (auto-clamped to the viewport). */
  side?: "top" | "right" | "bottom" | "left";
  children: React.ReactNode;
}

/** Lightweight floating hover tooltip (~200ms delay, viewport edge clamped). */
export function Tooltip({
  content,
  side = "right",
  children,
}: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const enter = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setVisible(true), 200);
  }, []);

  const leave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setVisible(false);
  }, []);

  useEffect(() => {
    if (!visible || !anchorRef.current || !tipRef.current) return;
    const anchor = anchorRef.current.getBoundingClientRect();
    const tip = tipRef.current.getBoundingClientRect();
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const pad = 10;

    const placements: Record<string, { x: number; y: number }> = {
      right: {
        x: anchor.right + 8,
        y: anchor.top + (anchor.height - tip.height) / 2,
      },
      left: {
        x: anchor.left - tip.width - 8,
        y: anchor.top + (anchor.height - tip.height) / 2,
      },
      top: {
        x: anchor.left + (anchor.width - tip.width) / 2,
        y: anchor.top - tip.height - 8,
      },
      bottom: {
        x: anchor.left + (anchor.width - tip.width) / 2,
        y: anchor.bottom + 8,
      },
    };

    let chosen = placements[side];

    if (chosen.x < pad) {
      chosen = placements.left;
      if (chosen.x < pad) chosen = placements.right;
    }
    if (chosen.x + tip.width > viewportW - pad) {
      chosen = placements.left;
      if (chosen.x + tip.width > viewportW - pad) {
        chosen.x = pad;
      }
    }
    if (chosen.y < pad) {
      chosen = placements.bottom;
      if (chosen.y < pad) chosen.y = pad;
    }
    if (chosen.y + tip.height > viewportH - pad) {
      chosen = placements.top;
      if (chosen.y + tip.height > viewportH - pad) {
        chosen.y = pad;
      }
    }

    setPos(chosen);
  }, [visible, side]);

  return (
    <span
      ref={anchorRef}
      onMouseEnter={enter}
      onMouseLeave={leave}
      style={{ display: "inline-flex", alignItems: "center" }}
    >
      {children}
      {visible && (
        <div
          ref={tipRef}
          role="tooltip"
          style={{
            position: "fixed",
            left: pos.x,
            top: pos.y,
            zIndex: 10000,
            maxWidth: 220,
          }}
          className="rounded border border-white/20 bg-[#11141b]/95 px-2 py-1.5 text-[11px] leading-relaxed text-zinc-200 shadow-2xl backdrop-blur-sm whitespace-normal"
        >
          <span className="text-zinc-300">{content}</span>
        </div>
      )}
    </span>
  );
}
