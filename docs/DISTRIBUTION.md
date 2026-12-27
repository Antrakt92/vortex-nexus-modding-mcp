# Distributing the Windows MCP bridge

The [current release](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/latest) includes the adapter **source** and a separate client-only desktop bundle. Start with the [Windows setup guide](GETTING-STARTED.md). Vortex, Node.js 24 and the locally built adapter are prerequisites. Nothing in the package starts a game or provisions a remote Vortex instance.

## Verify the release

Download the five named assets into an empty folder. Use the source ZIP with the project name and version, its adjacent checksum, the Windows MCPB, `server.json` and `SHA256SUMS`. GitHub's automatic source archives have different hashes. Use the reviewed distribution scripts on the maintenance branch corresponding to the published package. The original 0.28.0 source tag predates these scripts. From 0.29.0, use a clean, trusted checkout of the exact tag. The builder reconstructs the source archive from its tracked inventory and checks both its bytes and the sidecar checksum. Never run the checker from an unverified download to establish trust in that same download.

```powershell
python -B scripts/verify_mcpb.py local-state/release-download
```

The check uses the standard library. It verifies the original release against a fixed SHA-256, rebuilds the MCPB entirely in memory, then compares the Windows bridge, descriptor and checksums byte for byte. It checks the public descriptor against the repository copy. No installation or network connection is needed.

An optional Windows smoke check expands only the verified client into a new directory. Supply the actual workspace of a running, configured adapter. It initializes a separate stdio process, lists tools, calls `health` and `inspect_session` with diagnostics, and closes the probe. It reports aggregate results only. Review any partial result locally. This check does not exercise a specific desktop application's importer or any write tool.

```powershell
python -B scripts/verify_mcpb.py local-state/release-download --extract-to local-state/client-probe --smoke-workspace C:/NexusWorkspace
```

## Publish a matching client

1. Confirm publication authority, repository identity and the latest stable source tag. Never move a tag or overwrite a published package. Keep original assets and checksums intact.
2. After the source release, review the client imports, notices, supported versions and source digest. Update `scripts/build_mcpb.py` and versioned links in the guides. Package only named files from the verified release. Do not copy a working tree or a local workspace.
3. Put the original source ZIP and adjacent checksum in `local-state/release-download`. Run `python -B scripts/build_mcpb.py local-state/release-download local-state/client-assets`. Review the generated manifest, package inventory and checksums. Copy the generated descriptor to `server.json` for review. Keep the other outputs untracked.
4. Combine the two original files with the three companion assets in a review folder. Run the verifier, the optional probe on an approved local host and the [repository checks](../CONTRIBUTING.md). Check the MCPB, Registry and Glama schemas. Review the [Pages content](../site/) for private data and broken links. Record which checks actually ran.
5. After review and merge, add the three companion files to the corresponding GitHub Release without replacing existing assets. Download all five files again over public HTTPS and run the same verifier. Keep release notes clear about client and adapter requirements.
6. Publish the static guides from main with [Publish Vortex MCP guides](../.github/workflows/publish-pages.yml) and verify the [site](https://antrakt92.github.io/vortex-nexus-modding-mcp/). Pages must use GitHub Actions as its source. Only the static files listed in `scripts/build_site.py` are uploaded. Build a preview with `python -B scripts/build_site.py local-state/guide-preview`. The [tool finder](https://antrakt92.github.io/vortex-nexus-modding-mcp/tools/) renders the reviewed catalog without a Vortex connection. Test the filters and examples with `node --test tests/catalog-search.test.cjs tests/site-examples.test.cjs`.
7. For an authorized publication, dispatch [Publish verified MCPB to the MCP Registry](../.github/workflows/publish-registry.yml) on main with the exact latest release tag. The workflow verifies the public release against the reviewed files, validates the descriptor with the pinned official publisher, then uses GitHub OIDC if the version is absent. It verifies the explicit version and latest. It never writes to the GitHub release or installs anything in Vortex.

After a timeout, run `python -B scripts/registry_check.py` and inspect the [Registry entry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Antrakt92%2Fvortex-nexus-modding-mcp/versions/latest) before considering a retry. If a version exists with different metadata, stop and investigate. A Registry listing does not establish that third-party directories have indexed the project or that users have installed it.

## Windows first installation kit

The [kit builder](../scripts/build_nexus_kit.py) produces a separate Windows
ZIP for **Manual Download**. It leaves the public MCPB, Registry descriptor,
GitHub release and suite version unchanged. The ZIP is a first-install option.
Use [the existing upgrade process](RESTORE.md#4-initialize-local-credentials-and-review-installation)
for an installed adapter. Keep the existing runtime workspace and receipts.

1. Verify the five published assets above. Extract the pinned source ZIP to a
   clean directory. Use its build scripts, dependency pins and frozen lockfile.
2. In a separate PowerShell session, set `NEXUS_WORKSPACE` to an empty absolute
   build directory. Set `$env:NEXUS_RUNTIME_WORKSPACE = 'C:\VortexNexusMCP-Workspace-Template-v1'`.
   This is a compile-time literal. Never create it as a working directory.
   Follow [adapter preparation](RESTORE.md#3-prepare-the-adapter-build)
   through `--package` with that literal, without initializing credentials or
   installing the template. Close that shell.
3. From this maintenance checkout, build with Python 3.11+ in a fresh shell.
   Supply the published assets directory, the resulting `plugin/vortex-agent`
   folder and a new output directory. For example, with the three paths set
   in PowerShell, run `python -B scripts/build_nexus_kit.py $assets $plugin $output`.
4. Repeat in a second output directory and compare the ZIP hashes. Review the
   archive, source links and licenses. Check for local identifiers or paths.
   Extract to a new directory and run `py -3 -I -B Setup.py --check` there.
   This validates the extracted payload. Publish the outer SHA-256 separately
   so users can verify the launcher before executing it.

The builder pins the compiled JS, normalized provenance, metadata and client.
It compares sources and both notices with the exact source release. Python and
Node.js are prerequisites. End users need no build toolchain. The
[instructions](../scripts/nexus_start.txt) cover installation and recovery.
The [setup script](../scripts/nexus_setup.py) binds one JSON string to the
new local workspace and updates the local digest and provenance. Before
accepting new pins, compare that result against a separate release build
for the same workspace and verify the source and credential boundaries.

Run `python -B -m unittest discover -s tests -p test_nexus_kit.py -v` for
isolated first-install checks. They use a synthetic bundle and game directory
and simulate the process check and credential initialization. Separately test
the release ZIP under an isolated Windows profile, then check a configured
Vortex host with the read-only MCPB probe above. A successful probe with an
existing adapter only establishes client compatibility.

Use one file chain on the utility page. Verify the first file, source links,
license, credits, permissions, tags, change history and download instructions
on Nexus before linking to it from the guides. Keep the client-only download
available for users with an installed adapter. Setup has no telemetry,
download counter, external updater or requirement to fetch the ZIP again.

## Maintain the public guides

The builder combines `site/template.html` with the named page fragments. Add a task to `GUIDES` in [the builder](../scripts/build_site.py), write its article under `site/guides/` and link to it from `site/llms.txt`. Titles, descriptions, internal navigation, canonical URLs, breadcrumbs, link previews and the sitemap share this page inventory. [The artwork](../scripts/site_art.py) renders locally with the Python standard library. The template and artwork source stay outside the deployed files.

Review the published file list in [the distribution tests](../tests/test_distribution.py). Run those tests, check the desktop and phone layouts in a preview and confirm each example is still accurate for the named release. Keep all essential content and tool links usable without JavaScript. After deploying, check the public [sitemap](https://antrakt92.github.io/vortex-nexus-modding-mcp/sitemap.xml), page URLs and static assets against the build. Indexing and placement in search results are separate from a successful Pages deployment.
