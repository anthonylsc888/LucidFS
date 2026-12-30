import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { disableBrowserFeatures } from "./lib/lockdown";
import { applyTheme, getStoredThemeId, subscribeToGlobalTheme } from "./lib/themes";
import "./index.css";

disableBrowserFeatures();
applyTheme(getStoredThemeId());
subscribeToGlobalTheme();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
