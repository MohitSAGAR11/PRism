import { applyOverrides, dedupeRules, renderTeamRules, selectRules } from "./rules.js";
import { installationScope } from "./scopes.js";
import type { ConventionStore, TeamRule } from "./types.js";

/**
 * Every rule that applies to one repository, before filtering: its own custom
 * rules, its own learned rules, and the learned rules of each configured
 * source. Disabled flags are applied, nothing is dropped yet. The settings API
 * shows this view so a maintainer can see (and re-enable) disabled rules.
 */
export interface RuleView {
  custom: TeamRule[];
  own: TeamRule[];
  sources: Array<{ repository: string; visibility: "installation" | "public"; rules: TeamRule[] }>;
}

export async function loadRuleView(
  store: ConventionStore,
  installationId: number,
  repository: string,
): Promise<RuleView> {
  const scope = installationScope(installationId, repository);
  const settings = await store.getSettings(installationId, repository);
  const disabled = settings?.disabledRules ?? [];

  const [custom, own, sources] = await Promise.all([
    store.listCustom(scope),
    store.getLearned(scope),
    Promise.all(
      (settings?.sources ?? []).map(async (source) => ({
        ...source,
        rules: applyOverrides((await store.getLearned(installationScope(installationId, source.repository))).rules, disabled),
      })),
    ),
  ]);

  return { custom, own: applyOverrides(own.rules, disabled), sources };
}

/** Enabled, de-duplicated rules in priority order: custom, own learned, then sources. */
export function effectiveRules(view: RuleView): TeamRule[] {
  const all = [...view.custom, ...view.own, ...view.sources.flatMap((s) => s.rules)];
  return dedupeRules(all.filter((r) => r.enabled));
}

/**
 * The text a review adds to its conventions: at most `max` rules, custom and
 * most severe first. Empty string when the repository has no rules yet, in
 * which case the reviewer falls back to general best practice.
 */
export async function teamRulesForReview(
  store: ConventionStore,
  installationId: number,
  repository: string,
  max: number,
): Promise<string> {
  const rules = selectRules(effectiveRules(await loadRuleView(store, installationId, repository)), max);
  return renderTeamRules(rules);
}
