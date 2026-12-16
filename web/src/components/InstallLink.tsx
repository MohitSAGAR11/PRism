import { GitHubIcon } from "./Wordmark";

/** Redirects to the same place, for a click before the config has loaded. */
const INSTALL_REDIRECT = "/api/install";

interface InstallLinkProps {
  installUrl: string | null;
  className?: string;
  icon?: boolean;
}

/** The page's one main action. The label never changes while the config loads. */
export function InstallLink({ installUrl, className = "btn btn-primary btn-large", icon = true }: InstallLinkProps) {
  return (
    <a className={className} href={installUrl ?? INSTALL_REDIRECT}>
      {icon && <GitHubIcon />}
      Install on GitHub
    </a>
  );
}
