# Budingx Windows engine

Source snapshot [v0.6.11](https://github.com/Yu-tao-Li/dsh-computer-use-win/tree/b734dfe51bead37d732823995e0b64b11aa7925e). See LICENSE and THIRD_PARTY.md for the MIT copyright notices of Yu-tao-Li and cgissing. sources.json records the Git blob IDs of the original source files before local changes.

The desktop MCP dependency graph, UIA and input sources are maintained here. The local server disables the DSH browser, wiki and Python visual parser integrations. The local worker explicitly distinguishes pre-dispatch rejection from uncertain delivery, verifies native edits and tracks whether a close actually completed. The DSH plugin, updater, external extensions, model weights and prebuilt DLLs are excluded. Both Node and PowerShell require the private data directory supplied by the host and never probe external DSH data. The server uses a local version. Local clipboard verification compares focused UIA values or OCR of the last clicked row before and after a single paste. The desktop-only policy blocks cross-window and batch actions, keeps screenshots and budgeted observations in memory, and cancels pending work when the host disconnects. Budingx owns window permissions and tool filtering.

The Mozilla Public Suffix List in mcp/public-suffix-list.mjs is distributed in source form under MPL-2.0. See MPL-2.0.txt and the source header for attribution and data origin.

Use npm run build on Windows to compile native, OCR, clipboard and takeover helpers from source and verify their manifest. Keep build outputs outside this directory. When adding a runtime file update the resource list in scripts/computer-engine-files.mjs at the repository root. No upstream checkout is needed.
