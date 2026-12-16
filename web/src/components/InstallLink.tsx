import { GitHubIcon } from "./Wordmark";

/** Where to go when this server runs the demo without a GitHub App. */
const SELF_HOST_URL = "https://github.com/MohitSAGAR11/PRism#install";

interface InstallLinkProps {
  installUrl: string | null;
  className?: string;
  icon?: boolean;
}

/** The page's one main action. The label never changes while the config loads. */
export function InstallLink({ installUrl, className = "btn btn-primary btn-large", icon = true }: InstallLinkProps) {
  return (
    <a className={className} href={installUrl ?? SELF_HOST_URL}>
      {icon && <GitHubIcon />}
      Install on GitHub
    </a>
  );
}
