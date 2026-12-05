import type { ComponentType } from "react";

import {
  ApplicationRoot,
  type ApplicationRootProps,
} from "./application-root";

/** Canonical browser entry artifact for initializing and rendering the application root. */
export const ApplicationRoot_AW: ComponentType<ApplicationRootProps> & {
  initialize(): void;
  reassessComposition(): void;
} = ApplicationRoot;
