import { useCallback, useEffect, useRef, useState } from "react";
import { fetchConfig, type DemoConfig } from "./api";
import { Choices } from "./components/Choices";
import { Closing } from "./components/Closing";
import { HowItWorks } from "./components/Explainer";
import { Faq } from "./components/Faq";
import { Film, type FilmHandle } from "./components/Film";
import { Footer } from "./components/Footer";
import { Hero } from "./components/Hero";
import { Nav } from "./components/Nav";
import { OtherWays } from "./components/OtherWays";
import { Proof } from "./components/Proof";
import { Safety } from "./components/Safety";
import { Setup } from "./components/Setup";
import { TryIt } from "./components/TryIt";
import { useAuth } from "./hooks/use-auth";
import { useReveal } from "./hooks/use-reveal";
import { scrollBehavior } from "./motion";

/** The public page: what PRism does, how to install it, and a demo to try first. */
export function Landing() {
  const [auth] = useAuth();
  const [config, setConfig] = useState<DemoConfig | null>(null);
  const film = useRef<FilmHandle>(null);

  useReveal([]);

  const refreshConfig = useCallback(() => {
    // Without it the page still reads and installs; only the demo's counter is missing.
    fetchConfig().then(setConfig, () => undefined);
  }, []);
  useEffect(refreshConfig, [refreshConfig]);

  function watchFilm(): void {
    document.getElementById("film")?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    film.current?.play();
  }

  const installUrl = config?.installUrl ?? null;

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <Nav auth={auth} installUrl={installUrl} />
      <main id="main" tabIndex={-1}>
        <Hero installUrl={installUrl} onWatch={watchFilm} />
        <Proof />
        <Film ref={film} />
        <Setup auth={auth} installUrl={installUrl} />
        <HowItWorks />
        <Choices />
        <Safety />
        <TryIt config={config} onRunFinished={refreshConfig} />
        <OtherWays />
        <Faq />
        <Closing auth={auth} installUrl={installUrl} />
      </main>
      <Footer note="The demo on this page never writes to GitHub." />
    </>
  );
}
