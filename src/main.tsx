import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./css/index.css";
import App from "./App";
import { migrateLegacyLocationKeys } from "./services/storageService";

// Copy localStorage keys from a legacy URL-path prefix before anything reads
// them (e.g. app moved from /<instance>/dist/ to /<instance>/).
migrateLegacyLocationKeys();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
