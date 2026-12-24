# Perch credits and distribution notes

## Host application

Perch is a community layout for [Herdr](https://github.com/herdrdev/herdr-app). It is maintained independently.

The layout and the workspace, tabs and agent list code adapt parts of Herdr App 0.1.21. The upstream project is distributed under the [Apache License 2.0](LICENSES/Herdr.txt). The following files have been modified for Perch.

| File | Perch changes |
| --- | --- |
| `layouts/perch.json` | Custom layout tree, controls, sidebar, panels, colors and wallpaper options |
| `mods/perch/workspaces.js` | Static workspace icons, companion placement, display states and local preferences |
| `mods/perch-tabs/main.js` | Tab shape, navigation, placement and compact footer |
| `mods/perch-agents/main.js` | Grouped sessions, child sessions, state indicators, waiting prompts and companion portraits |

Icons in the screenshots include glyphs and marks provided by the host application. See the [Lucide and Feather notices](LICENSES/Lucide.txt) and [LobeHub notice](LICENSES/LobeHub.txt). The app also uses [Simple Icons](https://simpleicons.org/) under CC0. Product and brand names and marks belong to their respective owners. The layout resolves the Claude and Codex icons from Herdr at runtime.

## Perch artwork

The sprout in `mods/perch/workspace-sprout.svg` is an original vector icon drawn for Perch. The twelve pixel companions were drawn and animated programmatically for this distribution. The five landscape illustrations were generated for the project with an AI image tool. Screenshots show the running layout with fictional projects and simulated session states. They contain no user transcripts.

The licenses in `LICENSES/` apply to the identified upstream materials. They do not establish a blanket license for all new artwork or code in this repository.
