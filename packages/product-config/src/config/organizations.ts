type OrganizationConfig = {
	readonly selfService: boolean;
	readonly organizationLimit: number;
	readonly membershipLimit: number;
};

export const ORGANIZATION_CONFIG: OrganizationConfig = {
	selfService: true,
	organizationLimit: 10,
	membershipLimit: 100
};
