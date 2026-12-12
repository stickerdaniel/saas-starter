type OrganizationConfig = {
	readonly collaboration: boolean;
	readonly organizationLimit: number;
	readonly membershipLimit: number;
};

export const ORGANIZATION_CONFIG: OrganizationConfig = {
	collaboration: false,
	organizationLimit: 10,
	membershipLimit: 100
};
