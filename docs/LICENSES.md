# Licenses and source provenance

The stock local-ZIP event/callback approach was investigated from
[Doodlebot](https://github.com/doodlum/vortex-doodlebot/tree/3b78fdfba1d1d07858908fffea53b32d46033df1),
by doodlum, based on Alan Tse's vortex-mcp, under GPL-3.0-only. Our scoped
installer does not include its generic dispatcher or automatic UI responders.
See [the local-install guide](STOCK-LOCAL-INSTALL.md).

The combined project and adapted Vortex component are distributed under
**GPL-3.0-only**, with the full license in [LICENSE](../LICENSE). They are not an
MIT-licensed replacement for the upstream Vortex MCP project.

| Component | Upstream | License and retained material |
| --- | --- | --- |
| Vortex MCP source and adapted component | [Alan Tse / vortex-mcp](https://github.com/alandtse/vortex-mcp) | GPL-3.0-only; [upstream license](../dependencies/vortex-mcp/LICENSE.md), source, accepted-file pins and local-change record |
| Prepared Vortex application source patches | [Nexus-Mods/Vortex, v2.9.1](https://github.com/Nexus-Mods/Vortex/tree/v2.9.1) and [v2.11.0](https://github.com/Nexus-Mods/Vortex/tree/9c785f8ae3741def2421d6a1ed66cf52b1035414) | Upstream GPL v3 licenses for [2.9.1](https://github.com/Nexus-Mods/Vortex/blob/v2.9.1/LICENSE.md) and [2.11.0](https://github.com/Nexus-Mods/Vortex/blob/9c785f8ae3741def2421d6a1ed66cf52b1035414/LICENSE.md); exact commit, input, patch and output pins in each patch manifest; no application binary included |
| Vortex 2.12.0 renderer and startup patches | [Nexus-Mods/Vortex at `a1de492`](https://github.com/Nexus-Mods/Vortex/tree/a1de492abd5e1a6a93c3ff53fe042023e1537167) | [Upstream GPL v3](https://github.com/Nexus-Mods/Vortex/blob/a1de492abd5e1a6a93c3ff53fe042023e1537167/LICENSE.md). The [patch manifests](../tools/modding/vortex-agent/native-patches/vortex-2.12.0/) identify the source revision and expected files. This project ships no Vortex binaries. |
| Prepared extractor source patch | [Nexus-Mods/node-7z](https://github.com/Nexus-Mods/node-7z/tree/b75def8d0d7d81a03f4526c52b8ada9a34a06479) | ISC; [copyright and full license](../tools/modding/vortex-agent/native-patches/node-7z-b75def8/LICENSE), exact source/patch pins; no extractor binary included |
| Optional native transaction test input | [Nexus-Mods/duckdb-level-pivot](https://github.com/Nexus-Mods/duckdb-level-pivot/tree/329121d729dc40d303db304f945ca789754a0d06) | [MIT upstream license](https://github.com/Nexus-Mods/duckdb-level-pivot/blob/329121d729dc40d303db304f945ca789754a0d06/LICENSE); fixed provenance/hash manifest only, no extension binary or upstream implementation included |
| Owned extraction and child-observer integration | Own source plus the prepared node-7z factory patches | Own modules retain GPL-3.0-only; the assembly copy map includes [project license terms](../LICENSE), and the modified SDK retains its ISC notice |
| Official Nexus uploader | [Nexus-Mods/upload-action](https://github.com/Nexus-Mods/upload-action) | MIT; complete committed source recovered from the pinned bundle in `source-lock.json`, including its upstream license |
| Community Nexus CLI | [vadimtrifonov/nexusmods-cli](https://github.com/vadimtrifonov/nexusmods-cli) | MIT; exact source commit and executable asset pins retained; source bundle includes its upstream license |
| MCP core/server/Node runtime packages | Model Context Protocol maintainers | Apache-2.0; full terms and attribution retained in runtime notices |
| OpenTelemetry API | OpenTelemetry contributors | Apache-2.0; license retained in runtime notices |
| Hono, Node server adapter and Zod | Their respective maintainers | MIT; copyright and permission notices retained in runtime notices |
| pnpm build tool | pnpm contributors | MIT; bootstrap source, exact integrity and local-only use recorded in `PNPM-BOOTSTRAP.json` |
| Experimental Rust process probe | Own source; Microsoft windows-rs and serde-rs dependencies | Own GPL-3.0-only source; dependency pins/licenses in [the prototype review](../tools/modding/native-process-probe/DEPENDENCIES.md); no binary distributed by this source change |

The adapter's runtime notices are in
[THIRD-PARTY-NOTICES.md](../dependencies/vortex-mcp/THIRD-PARTY-NOTICES.md).
Individual dependencies retain their own terms. Future distributed bundles must
carry the applicable licenses/notices as well as the adapter's GPL source offer;
installing dependencies locally does not relicense them.

`dependencies/vortex-mcp/UPSTREAM-PROVENANCE.json` identifies the original commit,
the accepted current files and deliberate changes. `LOCAL-CHANGES.md` explains
the dependency and implementation updates. The vendor README describes the
upstream project; its unrestricted tools are **not** the guarded adapter's API.

`source-lock.json` pins complete committed upstream recovery bundles. These
exclude local working-tree modifications, account state and credentials. The
root source manifest verifies the public project, while
`recovery/accepted-adapter/provenance.json` describes a historical native-tested
adapter source snapshot. The historical hashes describe the original files.
Starting with 0.32.0, the archived `build.mjs` and `manage-install.py` use
`CODEX_HOME` and `APPDATA` in place of personal paths. Verify the distributed
copies with the root manifest. Use [the current build](RESTORE.md) for installs.

No Nexus/Vortex application binaries, game files, third-party mod archives or
private instruction collection are included in the Git source tree. The project
does not grant rights to those separate products. This community tooling is not
an official Nexus Mods or Vortex release.
