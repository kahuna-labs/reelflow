import { useEffect, useRef, useState } from "react";

export function EditorProjectPanelResizeHandle(props: {
  width: number;
  onWidthChange: (width: number) => void;
}): React.ReactElement {
  const handleRef = useRef<HTMLDivElement>(null);
  const [maximumWidth, setMaximumWidth] = useState(props.width);
  const minimumWidth = Math.min(220, maximumWidth);
  const clampWidth = (width: number) => Math.max(minimumWidth, Math.min(maximumWidth, width));

  useEffect(() => {
    const workspace = handleRef.current?.parentElement;
    if (workspace === undefined || workspace === null) return;
    const observer = new ResizeObserver(() => {
      const maximum = Math.floor(workspace.getBoundingClientRect().width / 2);
      if (maximum <= 0) return;
      setMaximumWidth(maximum);
      const width = Math.max(Math.min(220, maximum), Math.min(maximum, props.width));
      if (props.width !== width) props.onWidthChange(width);
    });
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [props.width, props.onWidthChange]);

  return <div
    ref={handleRef}
    className="editor-project-panel-resizer"
    role="separator"
    aria-label="Resize project panel"
    aria-orientation="vertical"
    aria-valuemin={minimumWidth}
    aria-valuemax={maximumWidth}
    aria-valuenow={Math.round(props.width)}
    tabIndex={0}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const workspace = event.currentTarget.parentElement;
      if (workspace !== null) props.onWidthChange(clampWidth(event.clientX - workspace.getBoundingClientRect().left));
    }}
    onPointerUp={(event) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    }}
    onKeyDown={(event) => {
      const width = event.key === "ArrowLeft" ? props.width - 16
        : event.key === "ArrowRight" ? props.width + 16
        : event.key === "Home" ? minimumWidth
        : event.key === "End" ? maximumWidth : null;
      if (width === null) return;
      event.preventDefault();
      props.onWidthChange(clampWidth(width));
    }}
  />;
}
