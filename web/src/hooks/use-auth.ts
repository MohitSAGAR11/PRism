import { useEffect, useState } from "react";
import { fetchAuth, type AuthState } from "../auth";

export function useAuth(): [AuthState, (next: AuthState) => void] {
  const [auth, setAuth] = useState<AuthState>({ status: "loading" });
  useEffect(() => {
    const c = new AbortController();
    void fetchAuth(c.signal).then((next) => {
      if (!c.signal.aborted) setAuth(next);
    });
    return () => c.abort();
  }, []);
  return [auth, setAuth];
}
