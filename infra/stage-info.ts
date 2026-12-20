import { parseArgs } from 'node:util';
import { PRODUCT } from './product.ts';
import { stageHosting } from './stage.ts';

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: { stage: { type: 'string' } },
	strict: true
});
if (!values.stage) throw new Error('--stage is required.');
const { web, backend } = stageHosting(values.stage);
console.log(`web=${web}\nbackend=${backend}\nnetwork=${PRODUCT.name}-${values.stage}`);
