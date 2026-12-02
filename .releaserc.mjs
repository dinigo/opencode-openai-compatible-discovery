const parserOpts = {
  headerPattern: /^(\w+)(?:\(([^)]+)\))?!?: (.+)$/,
  breakingHeaderPattern: /^(\w+)(?:\(([^)]+)\))?!: (.+)$/,
}

export default {
  branches: ["main"],
  plugins: [
    [
      "@semantic-release/commit-analyzer",
      {
        parserOpts,
        // Match every commit first so unmatched types never fall back to semantic-release's defaults.
        releaseRules: [{ release: false }, { type: "{feat,fix,perf,revert}", release: "patch" }],
      },
    ],
    ["@semantic-release/release-notes-generator", { parserOpts }],
    "@semantic-release/npm",
    ["@semantic-release/github", { successComment: false, failComment: false, releasedLabels: false }],
  ],
}
