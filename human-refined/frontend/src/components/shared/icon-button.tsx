import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";

type IconButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon;
  visual?: React.ReactNode;
};

export function IconButton({
  icon: Icon,
  visual,
  children,
  className,
  title,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  ...props
}: IconButtonProps): React.ReactElement {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tooltipRef = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [label, setLabel] = useState("");
  const [tooltipRoot, setTooltipRoot] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!visible || buttonRef.current === null) return;
    const text = buttonRef.current.querySelector(".icon-button-label")?.textContent?.trim();
    const accessibleLabel = props["aria-label"];
    const buttonLabel = text && !/^[+−↑↓]+$/.test(text) ? text : accessibleLabel || title || text || "";
    setLabel(props.disabled && title && title !== buttonLabel ? `${buttonLabel} — ${title}` : buttonLabel);
  }, [children, props, title, visible]);

  useLayoutEffect(() => {
    if (!visible || buttonRef.current === null || tooltipRef.current === null) {
      return;
    }
    const positionTooltip = () => {
      const button = buttonRef.current;
      const tooltip = tooltipRef.current;
      if (button === null || tooltip === null) return;
      const rect = button.getBoundingClientRect();
      const tooltipRect = tooltip.getBoundingClientRect();
      const left = Math.max(8, Math.min(
        window.innerWidth - tooltipRect.width - 8,
        rect.left + (rect.width - tooltipRect.width) / 2,
      ));
      const above = rect.top - tooltipRect.height - 8;
      setPosition({ left, top: above >= 8 ? above : rect.bottom + 8 });
    };
    positionTooltip();
    window.addEventListener("resize", positionTooltip);
    window.addEventListener("scroll", positionTooltip, true);
    return () => {
      window.removeEventListener("resize", positionTooltip);
      window.removeEventListener("scroll", positionTooltip, true);
    };
  }, [visible, label]);

  function showTooltip() {
    const text = buttonRef.current?.querySelector(".icon-button-label")?.textContent?.trim();
    const accessibleLabel = props["aria-label"];
    const buttonLabel = text && !/^[+−↑↓]+$/.test(text) ? text : accessibleLabel || title || text || "";
    setLabel(props.disabled && title && title !== buttonLabel ? `${buttonLabel} — ${title}` : buttonLabel);
    setTooltipRoot(buttonRef.current?.closest<HTMLElement>("dialog[open]") ?? document.body);
    setVisible(true);
  }

  return (
    <>
      <button
        {...props}
        ref={buttonRef}
        className={["icon-button", className].filter(Boolean).join(" ")}
        onPointerEnter={(event) => { onPointerEnter?.(event); showTooltip(); }}
        onPointerLeave={(event) => { onPointerLeave?.(event); setVisible(false); }}
        onFocus={(event) => { onFocus?.(event); showTooltip(); }}
        onBlur={(event) => { onBlur?.(event); setVisible(false); }}
      >
        {visual ?? <Icon aria-hidden="true" size={18} strokeWidth={1.8} />}
        <span className="icon-button-label">{children}</span>
      </button>
      {visible && label && tooltipRoot !== null && createPortal(
        <span
          ref={tooltipRef}
          className="icon-button-tooltip"
          role="tooltip"
          style={{ left: position.left, top: position.top }}
        >
          {label}
        </span>,
        tooltipRoot,
      )}
    </>
  );
}
