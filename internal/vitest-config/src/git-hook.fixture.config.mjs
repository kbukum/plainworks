// The preset under test, applied to `git-hook.fixture.mjs`.

import { testConfig } from "./index.ts"

export default testConfig({ include: ["git-hook.fixture.mjs"] })
