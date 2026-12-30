import { Suspense, lazy } from "react";
import { LandingPage } from "./pages/Landing";

const DemoPage = lazy(() =>
  import("./pages/Demo").then((mod) => ({ default: mod.DemoPage }))
);

export function App() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/demo") {
    return (
      <Suspense fallback={<div className="container" style={{ padding: "2rem" }}>Loading demo…</div>}>
        <DemoPage />
      </Suspense>
    );
  }
  return <LandingPage />;
}
