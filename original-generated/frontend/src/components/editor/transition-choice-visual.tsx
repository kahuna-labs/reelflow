import React from "react";

import { VisualTransitionKind } from "../../types/domain";

export function transitionLabel(kind: VisualTransitionKind): string {
  switch (kind) {
    case VisualTransitionKind.CrossDissolve:
      return "Cross dissolve";
    case VisualTransitionKind.Pixelate:
      return "Pixelate";
    case VisualTransitionKind.FadeThroughBlack:
      return "Fade through black";
    case VisualTransitionKind.FadeThroughWhite:
      return "Fade through white";
    case VisualTransitionKind.WipeLeft:
      return "Wipe left";
    case VisualTransitionKind.WipeRight:
      return "Wipe right";
    case VisualTransitionKind.SlideLeft:
      return "Slide left";
    case VisualTransitionKind.SlideRight:
      return "Slide right";
    case VisualTransitionKind.DipToSolidColor:
      return "Dip to solid color";
    default:
      return String(kind);
  }
}

export function TransitionThumbnail(props: {
  kind: VisualTransitionKind;
}): React.ReactElement {
  const base = (
    <>
      <rect x="1" y="2" width="22" height="20" rx="2" fill="#d28e62" />
      <rect x="25" y="2" width="22" height="20" rx="2" fill="#648bc4" />
    </>
  );

  let visual: React.ReactNode;
  switch (props.kind) {
    case VisualTransitionKind.CrossDissolve:
      visual = <rect x="19" y="2" width="10" height="20" fill="#9f8c94" opacity="0.9" />;
      break;
    case VisualTransitionKind.Pixelate:
      visual = (
        <g fill="#8d8290">
          <rect x="18" y="3" width="5" height="5" />
          <rect x="24" y="3" width="5" height="5" />
          <rect x="21" y="9" width="5" height="5" />
          <rect x="18" y="15" width="5" height="5" />
          <rect x="24" y="15" width="5" height="5" />
        </g>
      );
      break;
    case VisualTransitionKind.FadeThroughBlack:
      visual = <rect x="20" y="2" width="8" height="20" fill="#171717" />;
      break;
    case VisualTransitionKind.FadeThroughWhite:
      visual = <rect x="20" y="2" width="8" height="20" fill="#fff" />;
      break;
    case VisualTransitionKind.WipeLeft:
      visual = <path d="M25 2H47V22H25L17 12Z" fill="#648bc4" />;
      break;
    case VisualTransitionKind.WipeRight:
      visual = <path d="M1 2H23L31 12 23 22H1Z" fill="#d28e62" />;
      break;
    case VisualTransitionKind.SlideLeft:
      visual = (
        <g fill="none" stroke="#fff" strokeWidth="2">
          <path d="M31 8 25 12l6 4M26 12h12" />
        </g>
      );
      break;
    case VisualTransitionKind.SlideRight:
      visual = (
        <g fill="none" stroke="#fff" strokeWidth="2">
          <path d="m17 8 6 4-6 4m5-4H10" />
        </g>
      );
      break;
    case VisualTransitionKind.DipToSolidColor:
      visual = <rect x="20" y="2" width="8" height="20" fill="#171717" />;
      break;
    default:
      visual = base;
  }

  return (
    <svg aria-hidden="true" viewBox="0 0 48 24" width="48" height="24" focusable="false">
      {base}
      {visual}
    </svg>
  );
}
