import React from "react";
import { createRoot } from "react-dom/client";
import { ApplicationRoot_AW } from "./application/application-root-bootstrap";
import { ApplicationComposition } from "./application/application-composition";
import "./styles/application.css";

const mountContainer = document.getElementById('root');

if (mountContainer === null) {
  throw new Error('The browser application mount container (#root) was not found.');
}

ApplicationRoot_AW.initialize();

const root = createRoot(mountContainer);
root.render(
  <ApplicationRoot_AW composition={{ Application: ApplicationComposition }} />,
);
