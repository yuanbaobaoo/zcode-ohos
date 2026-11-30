export interface RuntimeModuleClosureEntry {
  moduleName: string;
  sourceModulePath: string | null;
  packageJsonPath: string | null;
}

export function collectRuntimeModuleClosureEntries(
  moduleNames: string[],
  moduleLookupRoots: string[],
): RuntimeModuleClosureEntry[];
