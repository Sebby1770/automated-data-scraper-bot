import React from "react";
import { createRoot } from "react-dom/client";
import { Workspace } from "./Workspace.js";
import "./styles.css";
import "./workspace.css";

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Workspace />
  </React.StrictMode>
);
