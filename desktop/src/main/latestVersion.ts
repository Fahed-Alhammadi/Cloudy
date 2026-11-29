// Which desktop version is the newest: read from latest.yml of the release GitHub marks as Latest (electron-builder
// writes that file for the Windows build; every desktop release has it). A plain download, so unlike the GitHub API
// it has no hourly request limit. No Electron imports: tested in test/latestVersion.test.ts.

/** The `version:` of a latest.yml, or null when the text is not one. */
export function versionFromLatestYml(text: string): string | null {
  return /^version:[ \t]*['"]?(\d+\.\d+\.\d+)['"]?[ \t]*$/m.exec(text)?.[1] ?? null;
}
