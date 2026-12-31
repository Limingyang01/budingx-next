# DeepSeek Harness Computer Use object API

- Source: [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/computer-use/cua), npm `@deepseek-ai/dsh-cua@0.4.0-rc.1` distribution, `package/lib/api.js` and `package/LICENSE`. The npm release is the source of the bytes. The Git revision is the separately reviewed source reference.
- MIT, Copyright (c) 2026 DeepSeek. See [LICENSE](LICENSE). The unmodified module remains under MIT, not MITNC-1.0.
- Tarball integrity: `sha512-jrl01kKTYlJraYElFM0psk7aMQLyMbeo2tbiYcTobzEnEdL67P92U/NnUIGTCWa1VvBA0UGO5dahqG6vSyIaNQ==`. Module SHA-256: `c95c3c3117464955cccbed8828a8c7e8ccadd3b4fd0cafca6b34dce8d1c68036`.
- Dependencies: Node.js `node:buffer` and `zod@4.6.6` (MIT). The module includes the CUA operation schemas, object facade, observed snapshot ownership and window/element bindings. The local adapter supplies the validated desktop operations, not a Node REPL, remote provider or second permission model.

## Screenshot coordinates

- Source: [packages/computer-use/cua/src/coordinates.ts](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/computer-use/cua/src/coordinates.ts), tag `dsh-v0.4.0-rc.2`, commit `29eacede0b60be1d4943f53ab40854d55a207ffd`. Original file SHA-256: `7de16124d099c7ce48ac9fbe7ae35449884b52f59cf19754e3b08b71c81e1e24`.
- MIT, Copyright (c) 2026 DeepSeek. The adapted `coordinates.ts` and its compiled `coordinates.js` remain under the [original license](LICENSE). The coordinate cache and conversion are copied from the source above. The adapter narrows the input to validated points and drag endpoints, uses local types and error codes, and copies only these flat parameters instead of importing the upstream protocol, JSON and native client modules. The host checks the target and integer bounds, rounds down and adds the capture origin. The existing API file and MIT notice also match the rc.2 distribution byte-for-byte.
- No new dependencies. BudingX ships both modules. It does not download, install or launch a DeepSeek Harness CLI, MCP profile, native provider or private Node runtime. The isolated package smoke test exercises the window API and image conversion without a Harness installation or PATH.
