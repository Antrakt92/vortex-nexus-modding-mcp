<h1 align="center">Vortex Nexus Modding MCP</h1>

<p align="center">Connect AI agents to Vortex and Nexus Mods through MCP and the command line.</p>

<p align="center">
  <a href="https://antrakt92.github.io/vortex-nexus-modding-mcp/quickstart/"><strong>Windows quick start</strong></a>
  · <a href="docs/GETTING-STARTED.md">Setup guide</a>
  · <a href="https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/latest"><strong>Source &amp; MCPB</strong></a>
  · <a href="CHANGELOG.md">Changelog</a>
  · <a href="https://github.com/Antrakt92/vortex-nexus-modding-mcp/issues/new/choose">Report a problem</a>
</p>

<p align="center">
  <a href="https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/latest"><img src="https://img.shields.io/github/v/release/Antrakt92/vortex-nexus-modding-mcp?label=release&amp;color=0f766e" alt="Latest release"></a>
  <a href="docs/GETTING-STARTED.md"><img src="https://img.shields.io/badge/platform-Windows-0078D4" alt="Windows"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--only-2563EB" alt="GPL-3.0-only license"></a>
</p>

Vortex Nexus Modding MCP connects a running **Vortex** session to an MCP-compatible
AI client or the command line. You can inspect mods and conflicts, find existing
downloads, enable or disable mods, and deploy them. Separate tools handle Nexus
Mods metadata searches and uploads.

**Build from source on Windows.** Follow the [setup guide](docs/GETTING-STARTED.md)
to install the Vortex extension. Inspection, downloads, enabling mods and deployment
use the running Vortex process. New own-local Cyberpunk ZIPs can also be installed
disabled through MCP on the reviewed official Vortex 2.9.1, 2.10.1, 2.11.0 and 2.12.0 hosts.

**Already running the adapter?** Import the [Windows MCPB](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/latest)
in a compatible desktop client with Node.js 24 and select the existing adapter
workspace. You can also use [stdio configuration](docs/GETTING-STARTED.md#connect-an-mcp-client).
The bundle contains the bridge only. Keep the same Windows account and leave
credentials out of client settings.

Try a read-only request first.

> Run `health` and confirm the Vortex version and active game. Use
> `inspect_session` with `{"diagnostics": true}` to summarize conflicts
> and any incomplete reads. Keep local paths private and make no changes.

[Project site](https://antrakt92.github.io/vortex-nexus-modding-mcp/) ·
[Compare workflows](https://antrakt92.github.io/vortex-nexus-modding-mcp/compare/) ·
[Practical guides](https://antrakt92.github.io/vortex-nexus-modding-mcp/guides/) ·
[MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Antrakt92%2Fvortex-nexus-modding-mcp/versions/latest) ·
[Search the tools](https://antrakt92.github.io/vortex-nexus-modding-mcp/tools/) ·
[Verify the bundle](docs/DISTRIBUTION.md)

## What you can do

| Task | What it does | Guide |
| --- | --- | --- |
| Inspect a mod setup | Read profiles, mods, downloads, dialogs and conflicts in a combined snapshot | [Session inspection](docs/NO-RESTART-WORKFLOW.md) |
| Inspect mod usage | Read all-profile usage, incoming requirements and archive references for exact installed IDs | [Lifecycle preflight](docs/LIFECYCLE-PERFORMANCE.md) |
| Compare installed variants | Assess exact collection requirements and installer choices, with explicit conflicts and unknowns | [Candidate assessment](docs/INSTALLED-CANDIDATES.md) |
| Prepare a collection | Match exact Nexus mod/file IDs to existing tracked downloads | [Download reuse](docs/COLLECTION-DOWNLOADS.md) |
| Install own builds, enable mods and deploy | Check a plan, install new own ZIPs disabled, apply explicit activation and deploy once at the end | [Plan format](docs/NO-RESTART-WORKFLOW.md#run-the-reviewed-plan-through-mcp) |
| Install existing Nexus downloads | Install new Cyberpunk mods disabled from [ZIP](docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-zip) or [RAR5](docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-rar5) on Vortex 2.12.0 | [Review 2–8 archives together](docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads) |
| Install a new own-local ZIP | Verify a reviewed host and archive, import once and install disabled without a temporary plugin | [Local ZIP installation](docs/STOCK-LOCAL-INSTALL.md) |
| Check an interrupted plan | Read its saved intents and reconcile the exact operation receipts without replay | [Plan status](docs/NO-RESTART-WORKFLOW.md#inspect-a-plan-after-a-disconnect) |
| Research Nexus Mods | Search public metadata and requirements through the community CLI | [Nexus CLI](tools/modding/nexus-cli/README.md) |
| Publish your own mod | Check an archive locally and upload an update through the official Nexus uploader | [Publication runner](tools/modding/nexus-publish/README.md) |
| Inspect a Cyberpunk API cache | Check input/tool/output pins and explain failed or incomplete generation without retrying | [Pristine API cache](docs/PRISTINE-API-CACHE.md) |

Collection prompt commands cover source-bound Install Now, Done, Download Update
and current-profile version questions. See [supported flows and live acceptance
limits](docs/BACKGROUND-COLLECTION-WIZARD.md) before using them.

The MCP bridge exposes `inspect_session`, `find_collection_downloads`,
`run_mod_plan`, `preflight_mod_plan`, `inspect_mod_plan` and `run_collection_wizard`. Before changing
mods, the adapter checks the active profile and folder identities. It records
each operation so an interrupted request can be
checked before retrying it.

## Start with a read

First follow the [setup guide](docs/GETTING-STARTED.md). With the adapter installed
and Vortex running, run from the repository root:

```powershell
node tools/modding/vortex-agent/bridge.mjs --health
node tools/modding/vortex-agent/session.mjs inspect
```

Example requests for your connected AI client:

> Inspect my active Vortex profile and report incomplete reads or conflicts.
>
> Find existing downloads for these exact Nexus mod and file IDs.
>
> Validate this enable/deploy plan offline before applying it.

If you use a separate runtime workspace, keep its credentials and receipts and
set the matching `NEXUS_WORKSPACE`; see [configuration](docs/CONFIGURATION.md).

## Compatibility and boundaries

- **Windows.** Git, Python 3.11+ and Node are required. The adapter build uses
  the Node 24 toolchain; the optional community CLI needs .NET 10. See
  [exact prerequisites](docs/GETTING-STARTED.md#requirements).
- **Tested with official Vortex 2.9.1 and 2.10.1 for Cyberpunk 2077.**
  See [the isolated installation and deployment checks](docs/STOCK-LOCAL-INSTALL.md#verify-official-vortex-2101)
  and [earlier live verification](docs/AUDIT-20261029.md#subsequent-live-upgrade-and-acceptance--2026-10-29).
  [Vortex 2.11.0](docs/STOCK-LOCAL-INSTALL.md#verify-official-vortex-2110) and [2.12.0](docs/STOCK-LOCAL-INSTALL.md#verify-official-vortex-2120) have separate host checks.
  The setup guide lists other games with process checks; those games have not
  all been tested through a full install and deploy cycle.
- **Local installation has a narrow scope.** `install_local_archive` handles new,
  noninteractive own Cyberpunk ZIPs with no metadata match or existing owner.
  Nexus updates, replacements and other archive types retain their separately
  reviewed [native helper](docs/NATIVE-HELPER-PREPARATION.md) and
  [tracked Nexus batch](docs/TRACKED-NEXUS-HELPER-REVIEW.md) workflows.
- **Credentials stay local.** No account sessions, Vortex database, mod archives
  or game files are included. There is no generic dispatch, game-launch or
  profile-switching API. Receipts do not replace independent deployed-file checks.

The suite version in [VERSION](VERSION) is separate from the embedded adapter's
1.1.0 label. Source releases do not update an already installed extension.

## Help and development

[Setup and troubleshooting](docs/GETTING-STARTED.md) · [Support](SUPPORT.md) ·
[Contributing](CONTRIBUTING.md) · [Security reporting](.github/SECURITY.md)

See the [documentation index](docs/README.md) for build instructions, configuration
and test reports. Current code lives in `tools/modding/`; build output and local
operation records belong in the ignored `local-state/` directory.

This is an independent community project under **GPL-3.0-only**, based on
[Alan Tse's vortex-mcp](https://github.com/alandtse/vortex-mcp), the
[community Nexus CLI](https://github.com/vadimtrifonov/nexusmods-cli) and the
[official Nexus uploader](https://github.com/Nexus-Mods/upload-action).
It is not an official Nexus Mods or Vortex product. [Licenses and attribution](docs/LICENSES.md).

<details>
<summary>My Cyberpunk 2077 collection and mods</summary>

## My Cyberpunk 2077 projects

[**Past the Night**](https://www.nexusmods.com/games/cyberpunk2077/collections/scqalj)
is a Cyberpunk 2077 collection with additional quests and interactions, visual
mods, fixes and maintained collection patches.

| Mod | What it adds |
| --- | --- |
| [Clean Inventory — Search and Filters](https://www.nexusmods.com/cyberpunk2077/mods/34413) | Search, category filters and separate sorting preferences for inventory, stash and vendors |
| [Nearby Auto Loot — Automatic Pickup](https://www.nexusmods.com/cyberpunk2077/mods/34650) | Configurable automatic pickup of nearby loot |
| [Smart Vendor — Automatic Selling](https://www.nexusmods.com/cyberpunk2077/mods/34656) | Automatic selling of eligible junk, duplicate equipment and surplus supplies |
| [Skip Intro and Auto Continue](https://www.nexusmods.com/cyberpunk2077/mods/34645) | Skip startup intros and automatically confirm Continue after loading a save |
| [FSR Exit Guard — AMD Crash on Exit](https://www.nexusmods.com/cyberpunk2077/mods/35845) | A targeted workaround for an AMD FSR-related crash when quitting the game |
| [Move Your Way](https://www.nexusmods.com/cyberpunk2077/mods/36249) | Movement settings for recovery, climbing, air dashes and extra jumps |
| [Past the Night — Collection Patches](https://www.nexusmods.com/cyberpunk2077/mods/35196) | Fixes for the Past the Night collection |

</details>
