import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { isEmbedded, startEmbedBridge } from "./embedBridge.ts";
import "./styles.css";
import { startTheme } from "./theme.ts";

startEmbedBridge();
startTheme({ embedded: isEmbedded() });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
