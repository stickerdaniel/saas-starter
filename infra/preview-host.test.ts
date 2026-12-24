import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { engineObjects, engineTime, lastChange, pruneEngine } from './preview-host.ts';
import { PRODUCT } from './product.ts';

const ENDPOINT = 'host=ssh://deploy@previews.example.test';
const STAGE = `${PRODUCT.name}-selfhost-pr-1`;
const TASK = `${STAGE}-web.1.x0b604azd1x6zn1t5e4as06qr`;

const SERVED = {
	'service ls': `${STAGE}-web`,
	'ps --all': `${TASK}\n${STAGE}-backend\nunrelated`,
	'volume ls': `${STAGE}-backend-data`,
	'image ls': `${STAGE}-web:preview-32d1705c5ed1\nnode:24-alpine`,
	'service inspect': `${STAGE}-web "2026-12-22T08:18:20.398512137Z" ${PRODUCT.name}-slot-2-web`,
	'container inspect': `/${TASK} "2026-12-22T08:18:33.913073299Z"\n/${STAGE}-backend "2026-12-21T06:30:11.483205484Z" ${STAGE}-backend ${PRODUCT.name}-slot-2-backend 1c5fd52e3a90`,
	'volume inspect': `${STAGE}-backend-data "2026-12-21T14:30:10+08:00"`,
	'info --format': '"2026-12-22T22:43:22.427775581+08:00"'
};

describe('the engine of a preview host', () => {
	const { PATH } = process.env;
	let bin: string;

	const serve = (answers: Partial<typeof SERVED>, exit = '') =>
		writeFileSync(
			path.join(bin, 'docker'),
			[
				'#!/bin/sh',
				`printf '%s\\n' "$*" >> '${path.join(bin, 'calls')}'`,
				exit,
				'case "$3 $4" in',
				...Object.entries(answers).map(
					([command, output]) => `'${command}') cat <<'EOF'\n${output}\nEOF\n;;`
				),
				'esac',
				''
			].join('\n'),
			{ mode: 0o755 }
		);
	const calls = () => readFileSync(path.join(bin, 'calls'), 'utf8').trim().split('\n');

	beforeEach(() => {
		bin = mkdtempSync(path.join(tmpdir(), 'preview-host-'));
		process.env.PATH = `${bin}:${PATH}`;
	});
	afterEach(() => {
		process.env.PATH = PATH;
		rmSync(bin, { recursive: true, force: true });
	});

	it('dates a stage from the newest of its service, containers and volume', () => {
		serve(SERVED);
		const objects = engineObjects(ENDPOINT);
		const without = (...kinds: string[]) => objects.filter(({ kind }) => !kinds.includes(kind));
		const changed = (kept: typeof objects) => lastChange(kept, 'selfhost-pr-1');
		expect(objects).toHaveLength(5);
		expect(changed(objects)).toBe(Date.parse('2026-12-22T08:18:33.913Z'));
		expect(changed(without('container'))).toBe(Date.parse('2026-12-22T08:18:20.398Z'));
		expect(changed(without('container', 'service'))).toBe(Date.parse('2026-12-21T06:30:10Z'));
		expect(changed(without('container', 'service', 'volume'))).toBeUndefined();
	});

	it('reads the address of a stage from the network aliases of its service and its backend', () => {
		serve(SERVED);
		expect(
			engineObjects(ENDPOINT).flatMap(({ kind, name, slot }) => (slot ? [[kind, name, slot]] : []))
		).toEqual([
			['service', `${STAGE}-web`, 'slot-2'],
			['container', `${STAGE}-backend`, 'slot-2']
		]);
	});

	it('reads the time from the engine', () => {
		serve(SERVED);
		expect(engineTime(ENDPOINT)).toBe(Date.parse('2026-12-22T14:43:22.427Z'));
	});

	it('fails without a time when the engine does not answer', () => {
		serve({}, `echo '""'; echo 'failed to connect to the docker API' >&2; exit 1`);
		expect(() => engineTime(ENDPOINT)).toThrow('failed to connect');
	});

	it('prunes unused images and build cache older than a day, and nothing else', () => {
		serve({});
		expect(pruneEngine(ENDPOINT)).toBe(0);
		expect(calls()).toEqual([
			'-H ssh://deploy@previews.example.test image prune --all --force --filter until=24h',
			'-H ssh://deploy@previews.example.test builder prune --force --filter until=24h'
		]);
	});

	it('prunes the build cache after a failed image prune, and reports the failure', () => {
		serve({}, '[ "$3" = image ] && exit 1');
		expect(pruneEngine(ENDPOINT)).toBe(1);
		expect(calls()).toHaveLength(2);
	});
});
