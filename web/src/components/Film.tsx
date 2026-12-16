import { useImperativeHandle, useRef, useState, type Ref } from "react";
import filmUrl from "../assets/film.mp4";
import posterUrl from "../assets/film-poster.jpg";

export interface FilmHandle {
  play: () => void;
}

/** The 25-second film. Nothing is downloaded until someone asks to watch. */
export function Film({ ref }: { ref?: Ref<FilmHandle> }) {
  const video = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(false);

  function play(): void {
    setStarted(true);
    video.current?.focus({ preventScroll: true });
    // A browser may refuse to start it; the controls are showing by then.
    video.current?.play().catch(() => undefined);
  }

  useImperativeHandle(ref, () => ({ play }), []);

  return (
    <section className="section film" id="film" aria-labelledby="film-title">
      <div className="wrap">
        <h2 id="film-title" className="section-title serif" data-reveal>
          The argument, in 25 seconds.
        </h2>
        <div className="film-frame" data-reveal>
          <video
            ref={video}
            src={filmUrl}
            poster={posterUrl}
            width={1920}
            height={1080}
            preload="none"
            playsInline
            controls={started}
            tabIndex={started ? 0 : -1}
            aria-label="PRism in 25 seconds: one model makes a claim, a second refutes it, then the settings form, a review comment and the command line. Music only, no speech."
          />
          {!started && (
            <button type="button" className="film-play" onClick={play}>
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <path d="M8 5.2v13.6a.7.7 0 0 0 1.07.6l10.7-6.8a.7.7 0 0 0 0-1.2L9.07 4.6A.7.7 0 0 0 8 5.2Z" fill="currentColor" />
              </svg>
              <span>Play with sound</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
