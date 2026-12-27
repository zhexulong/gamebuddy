import { fileURLToPath } from "node:url";

const DESIGN_TOKENS = fileURLToPath(new URL("./src/style.css", import.meta.url));

export default {
  plugins: ["stylelint-value-no-unknown-custom-properties"],
  rules: {
    "csstools/value-no-unknown-custom-properties": [
      true,
      {
        importFrom: [DESIGN_TOKENS],
      },
    ],
  },
};
