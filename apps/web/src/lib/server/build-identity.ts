import { version } from '$app/env';
import { PUBLIC_CONVEX_SITE_URL, PUBLIC_CONVEX_URL } from '$app/env/public';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { BuildUuid, SourceSha } from './auth-proxy';

const [buildDocument] = Object.values(
	import.meta.glob('/src/lib/server/_generated/e2e-config.json', {
		eager: true,
		query: '?raw',
		import: 'default'
	})
);

const decodeBuildDocument = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Struct({ buildUuid: Schema.optional(BuildUuid) }))
);
const decodeSourceSha = Schema.decodeUnknownOption(SourceSha);
const decodeVersionMetadata = Schema.decodeUnknownOption(
	Schema.Struct({ id: Schema.NonEmptyString })
);

export interface CompiledBuild {
	readonly sourceSha: string;
	readonly convexUrl: string;
	readonly convexSiteUrl: string;
	readonly document: unknown;
}

export interface BuildIdentity {
	readonly sourceSha?: string;
	readonly convexUrl: string;
	readonly convexSiteUrl: string;
	readonly buildUuid?: string;
	readonly versionId?: string;
}

export function buildIdentity(build: CompiledBuild, versionMetadata: unknown): BuildIdentity {
	return {
		sourceSha: Option.getOrUndefined(decodeSourceSha(build.sourceSha)),
		convexUrl: build.convexUrl,
		convexSiteUrl: build.convexSiteUrl,
		buildUuid: Option.getOrUndefined(decodeBuildDocument(build.document))?.buildUuid,
		versionId: Option.getOrUndefined(decodeVersionMetadata(versionMetadata))?.id
	};
}

export function servedBuildIdentity(versionMetadata?: unknown): string {
	return JSON.stringify(
		buildIdentity(
			{
				sourceSha: version,
				convexUrl: PUBLIC_CONVEX_URL,
				convexSiteUrl: PUBLIC_CONVEX_SITE_URL,
				document: buildDocument
			},
			versionMetadata
		)
	);
}
