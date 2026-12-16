import { PrismGlyph } from "./Wordmark";

export function Footer({ note }: { note: string }) {
  return (
    <footer className="footer">
      <div className="wrap footer-inner">
        <p className="footer-mark">
          <PrismGlyph size={14} />
          <span className="serif">PRism</span>
        </p>
        <p className="footer-note">
          By{" "}
          <a href="https://github.com/MohitSAGAR11" target="_blank" rel="noopener noreferrer">
            MohitSAGAR11
          </a>
          . {note}
        </p>
      </div>
    </footer>
  );
}
