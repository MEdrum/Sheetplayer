export function deploymentMinutes(deployedAt: number | null, now: number): number | null {
  if (deployedAt === null || !Number.isFinite(deployedAt) || !Number.isFinite(now)) return null;
  const age = now - deployedAt;
  return age >= 0 && age < 60 * 60 * 1000 ? Math.floor(age / 60000) : null;
}
