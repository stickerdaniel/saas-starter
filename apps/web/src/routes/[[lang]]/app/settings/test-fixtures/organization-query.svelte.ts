import type { OrganizationDetail } from '../organization-rules';

let detail = $state.raw<OrganizationDetail | undefined>();

export const organizationQuery = {
	get data() {
		return detail;
	},
	set data(next: OrganizationDetail | undefined) {
		detail = next;
	}
};
