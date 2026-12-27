<p align="center">
  <a href="https://antrakt92.github.io/vortex-nexus-modding-mcp/"><img src="docs/assets/vortex-mcp.svg" width="100%" alt="Vortex Nexus Modding MCP — a drone delivers a ZIP file to Vortex. Open the project site."></a>
</p>

<p align="center">
  <strong>Ask your AI about your Vortex mods.</strong><br>
  Check conflicts, reuse Nexus downloads and review changes before deploying.
</p>

<p align="center">
  <a href="https://antrakt92.github.io/vortex-nexus-modding-mcp/#examples"><strong>Demo</strong></a>
  · <a href="https://antrakt92.github.io/vortex-nexus-modding-mcp/quickstart/"><strong>Quick&nbsp;start</strong></a>
  · <a href="https://antrakt92.github.io/vortex-nexus-modding-mcp/tools/">Tools</a>
  · <a href="https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/latest">Download</a>
</p>

## What you can do

**Vortex Nexus Modding MCP** connects your AI assistant or terminal to Vortex Mod Manager on Windows. Try the [demo with sample data](https://antrakt92.github.io/vortex-nexus-modding-mcp/#examples) or ask about your active profile once you’ve connected.

| Ask your assistant | What it checks |
| --- | --- |
| [Do these mods overlap?](https://antrakt92.github.io/vortex-nexus-modding-mcp/guides/mod-conflicts/) | Shared files and rules that decide which mod wins. |
| [Which files do I already have?](https://antrakt92.github.io/vortex-nexus-modding-mcp/guides/collection-downloads/) | Nexus IDs, even if you renamed the archives. |
| [Can I use this ZIP?](https://antrakt92.github.io/vortex-nexus-modding-mcp/guides/tracked-zip/) | Whether Vortex can install it from Downloads. |
| [Why is deployment pending?](https://antrakt92.github.io/vortex-nexus-modding-mcp/guides/deployment-pending/) | Saved changes that still need deploying. |
| [It timed out. Did it install?](https://antrakt92.github.io/vortex-nexus-modding-mcp/guides/operation-timeout/) | The original receipt, without repeating the install. |

## First read-only check

1. **Install the Vortex adapter once.** Follow the [Windows setup guide](docs/GETTING-STARTED.md#install-the-adapter) to build it from the release source. You’ll need Vortex, Git, Python 3.11+ and Node.js 24.
2. **Connect your client.** With Vortex running, import the [Windows MCPB](https://github.com/Antrakt92/vortex-nexus-modding-mcp/releases/latest) or [configure stdio](docs/GETTING-STARTED.md#configure-stdio-manually). The MCPB contains the bridge only. Choose your existing adapter workspace under the same Windows account.
3. **Paste this into your assistant.**

> Check my Vortex version and active game with `health`. Run `inspect_session` with `{"diagnostics": true}`. Tell me which mods conflict and flag anything you couldn’t check. Keep local paths private and make no changes.

<details>
<summary><strong>Prefer PowerShell?</strong> Run the same check without an AI client</summary>

After installing the adapter, open PowerShell in the source directory with Vortex
running. If you have a separate runtime workspace, [set `NEXUS_WORKSPACE`](docs/CONFIGURATION.md)
to its existing path first.

```powershell
node tools/modding/vortex-agent/bridge.mjs --health
node tools/modding/vortex-agent/session.mjs inspect --diagnostics
```

A `partial` result means a read failed or reached a limit. Check those gaps before
drawing conclusions about missing files or conflicts. [Troubleshooting](docs/GETTING-STARTED.md#troubleshooting)

</details>

## Install now, enable later

[![A reviewed ZIP in Downloads goes through MCP. Vortex installs the new mod and leaves it disabled.](docs/assets/zip-workflow.svg)](https://antrakt92.github.io/vortex-nexus-modding-mcp/guides/tracked-zip/)

Review the archive and install the new mod **disabled**. Inspect the files,
choose what to enable and deploy once at the end. The adapter checks the
active profile and folders before making changes. If the connection drops,
[check the saved plan](docs/NO-RESTART-WORKFLOW.md#inspect-a-plan-after-a-disconnect) before trying again.

- **Use existing downloads** · On Vortex 2.12.0, review a new Cyberpunk 2077 [ZIP](docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-zip), [RAR5](docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-a-new-tracked-rar5) or [batch of 2–8](docs/TRACKED-NEXUS-HELPER-REVIEW.md#install-several-new-tracked-downloads).
- **Test your own build** · [Install a new local ZIP](docs/STOCK-LOCAL-INSTALL.md) or [review an enable and deploy plan](docs/NO-RESTART-WORKFLOW.md#run-the-reviewed-plan-through-mcp).
- **Maintain a collection** · [Match downloads](docs/COLLECTION-DOWNLOADS.md), [compare installed variants](docs/INSTALLED-CANDIDATES.md) and [check which Vortex prompts are supported](docs/BACKGROUND-COLLECTION-WIZARD.md).

<details>
<summary><strong>Compatibility and limits</strong></summary>

- The own-build installer supports new, noninteractive Cyberpunk ZIPs with no
  metadata match or existing owner. See the [verified Vortex versions](docs/GETTING-STARTED.md#requirements)
  for 2.9.1, 2.10.1, 2.11.0 and 2.12.0. Other games have different coverage.
- Updates, replacements and interactive installers need separate review.
  Check [usage across profiles](docs/LIFECYCLE-PERFORMANCE.md) and the
  [native helper requirements](docs/NATIVE-HELPER-PREPARATION.md) first.
- Keep credentials in the local Windows store and out of client settings.
  The project includes no account sessions, Vortex databases, game files or mod archives.
  There’s no general command dispatch, game launch or profile switching.
- A receipt records an operation. Verify deployed files separately.
  The [suite version](VERSION) differs from the adapter’s internal 1.1.0 label.
  Updating the client alone leaves the installed extension unchanged.

</details>

<details>
<summary><strong>More tools for mod authors</strong></summary>

- [Search public Nexus metadata and requirements](tools/modding/nexus-cli/README.md) with the optional community CLI and .NET 10.
- [Check an archive and publish your own update](tools/modding/nexus-publish/README.md) with the official Nexus uploader.
- [Inspect a Cyberpunk API cache](docs/PRISTINE-API-CACHE.md) and diagnose incomplete generation.

</details>

<details>
<summary><strong>My Cyberpunk 2077 collection and mods</strong></summary>

[**Past the Night**](https://www.nexusmods.com/games/cyberpunk2077/collections/scqalj)
is a Cyberpunk 2077 collection with additional quests and interactions, visual
mods, fixes and maintained collection patches.

| Mod | What it adds |
| --- | --- |
| [Clean Inventory — Search Filters and QoL](https://www.nexusmods.com/cyberpunk2077/mods/34413) | Search, category filters and separate sorting preferences for inventory, stash and vendors |
| [Nearby Auto Loot — Automatic Pickup](https://www.nexusmods.com/cyberpunk2077/mods/34650) | Configurable automatic pickup of nearby loot |
| [Smart Vendor — Automatic Selling](https://www.nexusmods.com/cyberpunk2077/mods/34656) | Automatic selling of eligible junk, duplicate equipment and surplus supplies |
| [Skip Intro and Auto Continue](https://www.nexusmods.com/cyberpunk2077/mods/34645) | Skip startup intros and automatically confirm Continue after loading a save |
| [FSR Exit Guard — AMD Crash on Exit](https://www.nexusmods.com/cyberpunk2077/mods/35845) | A targeted workaround for an AMD FSR-related crash when quitting the game |
| [Move Your Way](https://www.nexusmods.com/cyberpunk2077/mods/36249) | Movement settings for recovery, climbing, air dashes and extra jumps |
| [Past the Night — Collection Patches](https://www.nexusmods.com/cyberpunk2077/mods/35196) | Fixes for the Past the Night collection |

</details>

## Project links

[Documentation](docs/README.md) · [Compare workflows](https://antrakt92.github.io/vortex-nexus-modding-mcp/compare/) ·
[Verify the bundle](docs/DISTRIBUTION.md) · [MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Antrakt92%2Fvortex-nexus-modding-mcp/versions/latest) ·
[Changelog](CHANGELOG.md)

[Support](SUPPORT.md) · [Report a problem](https://github.com/Antrakt92/vortex-nexus-modding-mcp/issues/new/choose) ·
[Contribute](CONTRIBUTING.md) · [Security reporting](.github/SECURITY.md)

Independent community project under [GPL-3.0-only](LICENSE). Based on
[Alan Tse’s vortex-mcp](https://github.com/alandtse/vortex-mcp), the
[community Nexus CLI](https://github.com/vadimtrifonov/nexusmods-cli) and the
[official Nexus uploader](https://github.com/Nexus-Mods/upload-action).
Unaffiliated with Nexus Mods or Vortex. [Licenses and attribution](docs/LICENSES.md).
