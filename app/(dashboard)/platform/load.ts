import { FEATURE_LABEL, FEATURE_PLAN, accessFor, featureForKind, isFeature, isPlan, type Feature, type Plan } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import type { SchoolFeatureRow, SchoolModuleRow } from "./forms";

type Switch = { module: string; enabled: boolean; starts_on: string | null; ends_on: string | null };
type Catalogue = { key: Feature; name: string; package: Plan; status: "live" | "coming_soon"; module?: string | null };
type ModuleDef = { key: string; name: string; description: string | null; package: Plan; addon_in: string[]; built: boolean };
export type SchoolState = { features: SchoolFeatureRow[]; /** Schools only: an office or a church has no modules. */ modules: SchoolModuleRow[] };

/** What each school has right now, as the database works it out (package, switches, dates and suspension). */
export async function loadSchoolStates(schools: { id: string; kind: string; plan: Plan }[]): Promise<Map<string, SchoolState>> {
  const admin = createAdminClient(); // platform pages only: each one calls requireArea("platform") first
  const ids = schools.map((s) => s.id);
  const [{ data: catalogue }, { data: overrides }, { data: moduleList }, { data: switches }, access] = await Promise.all([
    admin.from("features").select("*").order("sort"),
    admin.from("school_features").select("school_id, feature, enabled").in("school_id", ids),
    admin.from("modules").select("key, name, description, package, addon_in, built").order("sort"),
    admin.from("school_modules").select("school_id, module, enabled, starts_on, ends_on").in("school_id", ids),
    Promise.all(ids.map(async (id) => {
      const { data } = await admin.rpc("school_access", { p_school: id });
      return [id, data as { features?: Record<string, boolean>; modules?: Record<string, boolean> } | null] as const;
    })).then((rows) => new Map(rows)),
  ]);
  const rows = ((catalogue ?? []) as { key: string; package: string }[]).filter((f) => isFeature(f.key) && isPlan(f.package)) as Catalogue[];
  const featurePlan = Object.fromEntries(rows.map((f) => [f.key, f.package])) as Record<Feature, Plan>;

  return new Map(schools.map((s) => {
    const now = access.get(s.id);
    const mine = new Map((overrides ?? []).filter((o) => o.school_id === s.id).map((o) => [o.feature as string, o.enabled as boolean]));
    const fallback = accessFor(s.plan, Object.fromEntries(mine) as Partial<Record<Feature, boolean>>, { ...FEATURE_PLAN, ...featurePlan });
    const all = rows.filter((f) => featureForKind(f.key, s.kind)).map((f) => {
      const row: SchoolFeatureRow = { key: f.key, name: f.name || FEATURE_LABEL[f.key], package: f.package, status: f.status, override: mine.get(f.key) ?? null, on: now?.features?.[f.key] ?? fallback.features[f.key] };
      return { module: f.module ?? null, row };
    });
    const own = (switches ?? []).filter((x) => x.school_id === s.id) as Switch[];
    const modules: SchoolModuleRow[] = s.kind !== "school" ? [] : ((moduleList ?? []) as ModuleDef[]).map((m) => {
      const sw = own.find((x) => x.module === m.key);
      return {
        key: m.key, name: m.name, description: m.description, package: m.package, built: m.built, addon: m.addon_in.includes(s.plan),
        enabled: sw?.enabled ?? null, starts_on: sw?.starts_on ?? null, ends_on: sw?.ends_on ?? null,
        on: now?.modules?.[m.key] === true, features: all.filter((f) => f.module === m.key).map((f) => f.row),
      };
    });
    return [s.id, { features: all.map((f) => f.row), modules }] as const;
  }));
}
