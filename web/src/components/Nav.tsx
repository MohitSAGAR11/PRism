import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LOGIN_URL, type AuthState } from "../auth";
import { InstallLink } from "./InstallLink";
import { GitHubIcon, Wordmark } from "./Wordmark";

const ITEMS = [
  { id: "proof", label: "What it posts" },
  { id: "setup", label: "Set up" },
  { id: "safety", label: "Safety" },
  { id: "try", label: "Try it" },
  { id: "faq", label: "FAQ" },
] as const;

type SectionId = (typeof ITEMS)[number]["id"];

/** Which section owns the middle of the viewport, or null between the linked ones. */
function useActiveSection(): SectionId | null {
  const [active, setActive] = useState<SectionId | null>(null);
  useEffect(() => {
    const visible = new Map<string, number>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) visible.set(e.target.id, e.isIntersecting ? e.intersectionRatio : 0);
        let best: SectionId | null = null;
        let bestRatio = 0;
        for (const item of ITEMS) {
          const r = visible.get(item.id) ?? 0;
          if (r > bestRatio) {
            best = item.id;
            bestRatio = r;
          }
        }
        setActive(best);
      },
      { rootMargin: "-45% 0px -45% 0px", threshold: [0, 0.01, 0.5, 1] },
    );
    for (const item of ITEMS) {
      const el = document.getElementById(item.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, []);
  return active;
}

/** The scrolled state draws the hairline under the bar. */
function useScrolled(): boolean {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = (): void => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return scrolled;
}

function AccountAction({ auth }: { auth: AuthState }) {
  if (auth.status === "signed-in") {
    return (
      <a className="topbar-link" href="/setup">
        Settings
      </a>
    );
  }
  if (auth.status === "signed-out") {
    return (
      <a className="topbar-link" href={LOGIN_URL}>
        Sign in
      </a>
    );
  }
  return null;
}

interface NavProps {
  auth: AuthState;
  installUrl: string | null;
}

export function Nav({ auth, installUrl }: NavProps) {
  const active = useActiveSection();
  const scrolled = useScrolled();
  const listRef = useRef<HTMLUListElement>(null);
  const [rule, setRule] = useState<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const measure = (): void => {
      const link = listRef.current?.querySelector<HTMLElement>(`[data-id="${active}"]`);
      setRule(link ? { x: link.offsetLeft, w: link.offsetWidth } : null);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [active]);

  return (
    <header className="topbar" data-scrolled={scrolled || undefined}>
      <div className="topbar-inner wrap">
        <Wordmark href="#top" label="PRism, back to top" />
        <nav aria-label="Main" className="topnav">
          <ul ref={listRef}>
            {ITEMS.map((item) => (
              <li key={item.id}>
                <a href={`#${item.id}`} data-id={item.id} aria-current={active === item.id ? "true" : undefined}>
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
          {rule && (
            <span
              className="topnav-rule"
              aria-hidden="true"
              style={{ transform: `translateX(${rule.x}px)`, width: `${rule.w}px` }}
            />
          )}
        </nav>
        <div className="topbar-actions">
          <AccountAction auth={auth} />
          <InstallLink installUrl={installUrl} className="btn btn-ghost btn-small" icon={false} />
          <a
            className="icon-link"
            href="https://github.com/MohitSAGAR11/PRism"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="PRism on GitHub"
          >
            <GitHubIcon size={18} />
          </a>
        </div>
      </div>
    </header>
  );
}
