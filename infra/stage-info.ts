import { parseArgs } from 'node:util';
import { PRODUCT } from './product.ts';
import { previewHost, stageHosting, stageProxy } from './stage.ts';

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: { stage: { type: 'string' } },
	strict: true
});
if (!values.stage) throw new Error('--stage is required.');
const { web, backend } = stageHosting(values.stage);
const proxy = stageProxy(values.stage);
const host = proxy === 'shared' ? previewHost() : undefined;
console.log(
	[
		`web=${web}`,
		`backend=${backend}`,
		`proxy=${proxy ?? ''}`,
		`network=${host?.network ?? `${PRODUCT.name}-${values.stage}`}`,
		...(host ? [`product=${PRODUCT.name}`, `proxy-container=${host.proxy}`] : [])
	].join('\n')
);
