import { DemoPage } from "./pages/Demo";
import { LandingPage } from "./pages/Landing";

export function App() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/demo") return <DemoPage />;
  return <LandingPage />;
}
