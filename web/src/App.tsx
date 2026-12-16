import { Dashboard } from "./dashboard/Dashboard";
import { Landing } from "./Landing";

/** Two routes, one bundle. The server answers every path with index.html. */
export function App() {
  const path = window.location.pathname.replace(/\/+$/, "");
  return path === "/setup" ? <Dashboard /> : <Landing />;
}
