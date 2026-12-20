export function writeFixtureOutcome(out: unknown): Promise<void> {
  return new Promise<void>((resolveWrite) => {
    process.stdout.write(`${JSON.stringify(out)}\n`, () => resolveWrite());
  });
}

export function failFixture(error: unknown): never {
  const detail = error instanceof Error ? String(error.stack ?? error) : String(error);
  process.stderr.write(detail);
  process.exit(1);
}
