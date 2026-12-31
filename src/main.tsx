import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { I18nProvider } from "./lib/i18n";
import { disableBrowserFeatures } from "./lib/lockdown";
import { applyTheme, getStoredThemeId, subscribeToGlobalTheme } from "./lib/themes";
import "./index.css";

disableBrowserFeatures();
applyTheme(getStoredThemeId());
subscribeToGlobalTheme();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>
);
