import { version } from '$app/env';
import { PUBLIC_CONVEX_SITE_URL, PUBLIC_CONVEX_URL } from '$app/env/public';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { SourceSha } from './auth-proxy';

const decodeSourceSha = Schema.decodeUnknownOption(SourceSha);
const decodeVersionMetadata = Schema.decodeUnknownOption(
	Schema.Struct({ id: Schema.NonEmptyString })
);

export interface CompiledBuild {
	readonly sourceSha: string;
	readonly convexUrl: string;
	readonly convexSiteUrl: string;
}

export interface BuildIdentity {
	readonly sourceSha?: string;
	readonly convexUrl: string;
	readonly convexSiteUrl: string;
	readonly versionId?: string;
}

export function buildIdentity(build: CompiledBuild, versionMetadata: unknown): BuildIdentity {
	return {
		sourceSha: Option.getOrUndefined(decodeSourceSha(build.sourceSha)),
		convexUrl: build.convexUrl,
		convexSiteUrl: build.convexSiteUrl,
		versionId: Option.getOrUndefined(decodeVersionMetadata(versionMetadata))?.id
	};
}

export function servedBuildIdentity(versionMetadata?: unknown): string {
	return JSON.stringify(
		buildIdentity(
			{
				sourceSha: version,
				convexUrl: PUBLIC_CONVEX_URL,
				convexSiteUrl: PUBLIC_CONVEX_SITE_URL
			},
			versionMetadata
		)
	);
}
