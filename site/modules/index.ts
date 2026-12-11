// The modules this site runs (modules/<name>/, see docs/architecture.md), in site order.
import type { ModuleDeclaration } from "@gamesnews/contracts/modules";
import { gameDiscovery } from "@gamesnews/game-discovery/module";

export const MODULES: readonly ModuleDeclaration[] = [gameDiscovery];

/** Select each runtime's contributions in the order configured here. */
export function selectModules<T extends { name: string }>(available: readonly T[]): T[] {
  return MODULES.flatMap(({ name }) => available.filter((module) => module.name === name));
}
