import { describe, expect, it } from 'vitest';
import { organization } from 'better-auth/plugins/organization';
import { createSchemaGenerationContext } from '../../convex-components/betterAuth/schemaGenerationContext';
import { DISABLED_ORGANIZATION_PATHS } from './httpPaths';
import { organizationOptions } from './options';

describe('better-auth organization plugin HTTP surface', () => {
	it('disables every organization endpoint that has an HTTP path', () => {
		const endpoints = organization(organizationOptions(createSchemaGenerationContext())).endpoints;
		const paths = Object.values(endpoints).flatMap((endpoint) =>
			'path' in endpoint && typeof endpoint.path === 'string' ? [endpoint.path] : []
		);
		const disabled = new Set<string>(DISABLED_ORGANIZATION_PATHS);

		expect(paths.length).toBeGreaterThan(0);
		expect(paths.filter((path) => !disabled.has(path))).toEqual([]);
	});
});
