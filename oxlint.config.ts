import { lintConfig } from "@sshkeda/check";

export default lintConfig({
  ".github": { allow: ["isAnUnlistedDirectory"] },
  ".github/workflows/publish.yml": { allow: ["hasAnUnlistedFileType"] },
  "scripts/normalize.ts": { allow: ["readsConfig"] },
});
