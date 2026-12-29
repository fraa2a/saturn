# Release Runbook

One workflow, `.github/workflows/saturn-release.yml`, publishes to [github.com/fraa2a/saturn](https://github.com/fraa2a/saturn/releases). Push a `saturn-vX.Y.Z` tag, or run it manually with the version `X.Y.Z`. It needs no signing secrets, and nothing is published to npm.

```powershell
git tag saturn-v2.1.3
```

```powershell
git push origin saturn-v2.1.3
```

A version with a suffix (`X.Y.Z-nightly.YYYYMMDD.N`, `X.Y.Z-preview.YYYYMMDD.N`) becomes a GitHub prerelease. Only a plain version is marked latest.

## What a release must contain

Clients build download URLs from [`cliRelease.ts`](../../packages/shared/src/cliRelease.ts), so tag and asset names are a contract with installed versions.

| Asset                                    | Read by                                                              |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `Saturn-<version>-x64.exe`, `latest.yml` | Desktop app and its updater                                          |
| `saturn-<version>-<platform>.zip/tar.gz` | `saturn update`, server self-update, SSH hosts, installers, launcher |
| `SHA256SUMS`                             | Checksum verification of every download above                        |
| `saturn.tgz`, `saturn-package.json`      | `npx <release URL>/saturn.tgz` and the update check                  |
| `install.sh`, `install.ps1`              | The one-line installers                                              |

The install scripts and the `npx` command read `releases/latest/download/`, so a latest release that lacks an asset breaks them.

## Constraints

- **Node pin:** `engines.node` in the root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds. Never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases. Never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse the assets when they did not change), and, when `--wsl-runtime` passes one, embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (`saturn-release.yml` does not pass it). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## Optional signing for local builds

`saturn-release.yml` builds unsigned. `scripts/build-desktop-artifact.ts` signs when these are set.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.
