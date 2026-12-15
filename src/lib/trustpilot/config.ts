export interface TrustpilotConfig {
  homepage: boolean;
  collector: boolean;
  established: boolean;
  invitations: boolean;
}

export function getTrustpilotConfig(): TrustpilotConfig {
  return {
    homepage: (process.env.TRUSTPILOT_HOMEPAGE_ENABLED ?? 'true') === 'true',
    collector: process.env.TRUSTPILOT_COLLECTOR_ENABLED === 'true',
    established: process.env.TRUSTPILOT_ESTABLISHED_PROFILE === 'true',
    invitations: process.env.TRUSTPILOT_INVITATIONS_ENABLED === 'true',
  };
}
