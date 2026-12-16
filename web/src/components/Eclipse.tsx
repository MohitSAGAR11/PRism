import prismUrl from "../assets/prism.svg";
import GradientASCII from "../vendor/GradientASCII";
import MetallicPaint from "../vendor/MetallicPaint";

/** Copper light, from the faint outer corona to the bright rim at the disc. */
const CORONA = ["#4a2f1d", "#9a6a47", "#cc9166", "#f3dcc0"];
/** Brace and bracket glyphs: the corona is drawn in code characters. */
const GLYPHS = " .:-=+<>{}#";
const MONO = '"JetBrains Mono Variable", ui-monospace, Menlo, Consolas, monospace';

/**
 * The hero's one focal object: a liquid-metal prism held in the dark disc of
 * an ASCII eclipse. Both layers are WebGL and pause off-screen; without
 * WebGL2 they render nothing and the stage keeps its height.
 */
export function Eclipse() {
  return (
    <div className="eclipse" aria-hidden="true">
      <GradientASCII
        className="eclipse-corona"
        shape="eclipse"
        colors={CORONA}
        characters={GLYPHS}
        fontFamily={MONO}
        cellSize={15}
        density={0.82}
        glyphOpacity={0.95}
        gradientOpacity={0.42}
        glow={0.32}
        flicker={0.18}
        softness={0.62}
        scale={1.38}
        flow={0.45}
        speed={0.7}
        grain={0.05}
        scrambleRadius={0.08}
        clickEffect="wave"
      />
      <div className="eclipse-core">
        <MetallicPaint
          imageSrc={prismUrl}
          color="#efd7b8"
          density={2.2}
          softness={0.14}
          dispersion={0.42}
          distortion={0.06}
          edgeBend={0.72}
          angle={64}
          speed={0.7}
          scale={0.74}
          mouseTilt={0.6}
        />
      </div>
    </div>
  );
}
