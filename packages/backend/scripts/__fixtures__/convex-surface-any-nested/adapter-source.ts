import { query } from './_generated/server';

export const adapter = {
	api() {
		return {
			bar: query({ handler: async () => null })
		};
	}
};
