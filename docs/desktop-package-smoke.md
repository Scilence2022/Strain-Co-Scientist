# Native desktop package checks

The ordinary Checks workflow runs TypeScript, unit regressions and the
production build. The separate **Native desktop package smoke** workflow runs
on Linux, macOS and Windows when packaging, startup, preload or smoke-harness
files change, or when manually dispatched from GitHub Actions on a selected
branch. It is intentionally not a mandatory full packaging build for every
change: dispatch it explicitly before a candidate release.

Each runner installs the exact dependency lockfile with Node.js 22.16.0 and
`npm ci`, prints Node, npm, Electron, electron-builder, host operating system
and architecture, and builds the native unpacked app with
`electron-builder --dir --publish never`. The runner uses its native
architecture; the matrix does not cover every supported OS version or
architecture. The app package is not published, signed with a developer
certificate, notarized or uploaded as a release. On macOS the workflow uses an
ad-hoc test signing identity so the temporary app can execute locally. On the
ephemeral Linux runner the test explicitly disables the Chromium sandbox
if necessary for the runner's user namespace restrictions; this is not an
application setting or a distribution recommendation.

## What is verified

The smoke harness verifies that the application archive and shipped extra
resource exist, starts the packaged executable with a new disposable Electron
profile, checks that the rendered app shell and preload IPC bridge are present,
and creates a synthetic metadata-only project in a private temporary directory.
It checks that SQLite and the project manifest were created in those temporary
locations, stops the test process, starts the same application again and
verifies the project ID and title survived. It invokes no model, external tool,
simulation or research workflow and does not access existing user projects.
DevTools is bound to local loopback for test control only. Electron chooses the port itself; the harness validates its unique browser endpoint from the disposable profile's DevToolsActivePort handshake. The harness enables native Chromium logging for useful failure diagnostics, including on Windows. The harness stops
the test subprocess and removes its fixture when finished, including on a
reported failure.

This is a startup and persistence smoke test, not a comprehensive UI,
accessibility, live integration, data-migration, package-installer, signing
or graceful-shutdown certification. A successful unpacked smoke check must
not be described as a successful signed installer or production release.
The existing project metadata specifies MIT; this workflow does not assign
copyright or create a license grant.

## Run locally

Use a clean checkout of the commit you want to test, a supported graphical
desktop (or Xvfb on Linux), and the exact dependency lockfile. For example:

```sh
node --version
npm ci
node --test scripts/desktop-smoke.test.mjs
npm run build
npx --no-install electron-builder --dir --publish never --config.directories.output=release/desktop-smoke
node scripts/desktop-smoke.mjs
```

On Linux with Xvfb and a supported Chromium sandbox use
`xvfb-run -a node scripts/desktop-smoke.mjs`. On macOS follow the CI workflow
for test-only ad-hoc signing if an unsigned bundle cannot launch. The harness
fails rather than silently skipping unsupported graphical or socket
environments. It is normal to see a native-platform failure in an environment
that blocks access to Electron's single-instance or display sockets; use an
actual supported desktop or GitHub's native runner to complete that check.
