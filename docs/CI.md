# CI and supply-chain policy (WD-008)

CI runs on pull requests and pushes to main. The existing required job name, test, is preserved. No deployment, Site identity, vault content or WebDAV secret is used.

## Controls

- Official actions pinned to full verified commit SHAs, resolved from their upstream v7 tags on 2027-01-02:
  - [actions/checkout](https://github.com/actions/checkout/commit/3d3c42e5aac5ba805825da76410c181273ba90b1)
  - [actions/setup-node](https://github.com/actions/setup-node/commit/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce)
- Read-only GITHUB_TOKEN permissions, checkout credentials not persisted, automatic package-manager caching disabled, ten-minute job timeout. Use pull_request, not pull_request_target for code from PRs.
- Node.js major 24; npm ci uses the committed lockfile and ignores lifecycle scripts. Direct npm versions are exact, all locked package sources must be HTTPS registry.npmjs.org with SHA-512 integrity, and declared licenses must be reviewed.
- Strict no-emit TypeScript checking covers project sources and tests; skipLibCheck avoids third-party declaration incompatibilities, not errors in our own code. TypeScript 5.9.3 and Node 24 declarations are pinned dev dependencies. Runtime still uses Node's built-in type stripping for tests.
- Synthetic Worker build uses an isolated temporary checkout-local directory and fake manifest, not private settings. It checks the resulting ESM artifact, all eight tools, unauthorized access and license notices. No real network/storage request.
- npm audit checks the entire locked dependency graph (runtime and dev). High/critical findings or audit service failures fail CI; lower severity findings require review. A clean report is a point-in-time advisory check, not a security guarantee.
- Dependabot checks npm and GitHub Actions weekly, with limited open version-update PRs. Review every change, especially major releases, licenses, integrity, upstream source, action commit and build/test impacts. Never auto-merge. Enable Dependabot alerts and security updates in repository settings if not already enabled.

## Dependency review (2027-01-02)

| Dependency | Version | Scope | Declared license |
| --- | --- | --- | --- |
| saxes | 6.0.0 | runtime XML parsing | ISC |
| xmlchars | 2.2.0 | transitive runtime | MIT |
| esbuild and platform-specific optional packages | 0.28.2 | dev build | MIT |
| typescript | 5.9.3 | dev type check | Apache-2.0 |
| @types/node | 24.19.5 | dev type definitions | MIT |
| undici-types | 7.24.6 | transitive dev types | MIT |

All lockfile entries declare MIT, ISC or Apache-2.0; compatible permissive licenses for this MIT project, subject to notice obligations. This is a metadata and notice review, not a legal audit or independent source-code security audit. The saxes notice is from its [upstream release](https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE); xmlchars notice is from the installed locked package. The Worker build includes their exact upstream notices in a banner; changing either runtime version requires reviewing and adding its corresponding versioned notice. Review any newly added runtime dependency's attribution and distribution requirements, including transitive packages. Development tools are not intentionally bundled in the Worker. Audit on this date returned zero reported vulnerabilities.

## After merging WD-008 (repository owner)

1. Open [Settings → Actions → General](https://github.com/liveinabus/webdav-mcp/settings/actions).
2. Under Actions permissions, enable the option requiring actions to be pinned to a full-length commit SHA, and save. Keep the existing policy permitting the official GitHub actions in this workflow. If an organization policy overrides this setting, verify with the administrator instead.
3. Keep default token permissions read-only and do not allow Actions to create/approve PRs unless separately needed. Keep the existing main ruleset, required test status check and owner merge approval.
4. In the repository's Code security settings, verify Dependabot alerts and security updates are enabled. Version updates are configured by .github/dependabot.yml on main.
5. Check the CI run on main and the next PR after the settings change. If blocked, investigate the exact failure; do not bypass the rule. No real secrets in public workflows.

Official references: [GitHub Actions repository settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository), [Dependabot configuration](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-version-updates).

## Local reproduction

Run npm ci --ignore-scripts --no-audit --no-fund, npm run check:dependencies, npm run typecheck, npm test, npm run check:build, and npm audit --audit-level=high. The private deployment is not republished by CI. Production vault approval is a separate decision.
