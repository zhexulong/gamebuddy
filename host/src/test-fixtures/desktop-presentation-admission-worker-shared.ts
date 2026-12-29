export async function attemptPresentationAdmission<TAdmission>(
  observations: Record<string, unknown>,
  constructionFailure: unknown,
  construct: () => Promise<TAdmission>,
): Promise<TAdmission | undefined> {
  try {
    const admission = await construct();
    observations.outcome = "resolved";
    return admission;
  } catch (error) {
    observations.outcome = "rejected";
    observations.propagatedOriginalFailure = error === constructionFailure;
    observations.errorMessage = error instanceof Error ? error.message : String(error);
    return undefined;
  }
}

export async function probePresentationAdmission(
  observations: Record<string, unknown>,
  admission: Readonly<{ launchUrl: string }>,
  bootstrapToken: string,
): Promise<Readonly<{ origin: string; shellStatus: number; shellBody: string }>> {
  const origin = new URL(admission.launchUrl).origin;
  observations.launchUrlMatchesToken =
    admission.launchUrl === `${origin}/#profile=composed-reference-game&boot=${bootstrapToken}`;
  const shell = await fetch(`${origin}/`);
  observations.shellStatus = shell.status;
  const shellBody = await shell.text();
  return Object.freeze({ origin, shellStatus: shell.status, shellBody });
}
