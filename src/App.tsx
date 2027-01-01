import React, { Suspense, lazy, useState } from "react";
import { DockView } from "./components/DockView";

const StudioView = lazy(() => import("./components/StudioView"));

export const App: React.FC = () => {
  const [mode, setMode] = useState<"dock" | "studio">("dock");

  if (mode === "studio") {
    return (
      <Suspense
        fallback={
          <div
            style={{
              height: "100vh",
              width: "100vw",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "#0e1015",
              color: "#94a3b8",
              fontSize: 12,
              fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif",
            }}
          >
            Loading Studio Mode…
          </div>
        }
      >
        <StudioView onReturnDock={() => setMode("dock")} />
      </Suspense>
    );
  }

  return <DockView onEnterStudio={() => setMode("studio")} />;
};

export default App;
