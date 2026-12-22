export interface BuildInfo {
  version: string;
  commit: string;
  builtAt: string;
}
export function buildInfo(input: { base: string; count: number | null; commit: string; builtAt: string }): BuildInfo;
export function computeVersion(root: string): BuildInfo;
