/**
 * Declarative CLI parser shared across voice live-run drivers.
 */
export function parseVoiceCliFlags(argv, { flags = {}, options = {} }) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") return { help: true };
    const flagKey = flags[arg];
    if (flagKey !== undefined) {
      result[flagKey] = true;
      continue;
    }
    let matched = false;
    for (const [flagName, spec] of Object.entries(options)) {
      let rawValue;
      if (arg === flagName) {
        index += 1;
        rawValue = argv[index];
        matched = true;
      } else if (arg.startsWith(`${flagName}=`)) {
        rawValue = arg.slice(flagName.length + 1);
        matched = true;
      }
      if (!matched) continue;
      if (rawValue === undefined && spec.missingError !== undefined) {
        return { error: spec.missingError };
      }
      if (spec.validate !== undefined) {
        const validationError = spec.validate(rawValue);
        if (validationError !== null && validationError !== undefined) {
          return { error: validationError };
        }
      }
      result[spec.key] = spec.parse !== undefined ? spec.parse(rawValue) : rawValue;
      break;
    }
    if (!matched) return { error: "unknown_argument" };
  }
  return { ok: true, values: result };
}
